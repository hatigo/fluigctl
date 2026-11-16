import { createHash, randomBytes } from 'node:crypto';
import { constants, closeSync, fchmodSync, fstatSync, lstatSync, openSync, opendirSync, readdirSync, readSync, realpathSync, statSync, mkdirSync, writeFileSync, fsyncSync, renameSync, linkSync, unlinkSync } from 'node:fs';
import type { Dirent } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const PROJECT_LIMITS = Object.freeze({
  fileBytes: 512 * 1024,
  // Studio processes are XML and can be much larger than source files. The
  // limit is still bounded so a malformed or hostile file cannot exhaust memory.
  diagramBytes: 16 * 1024 * 1024,
  diagramObjects: 20_000,
  diagramSvgBytes: 16 * 1024 * 1024,
  entries: 500,
  scannedEntries: 2000,
  snapshotFiles: 5000,
  depth: 32,
});

export class ProjectError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

const excludedDirectories = new Set(['node_modules', 'dist', 'build', 'target', 'vendor']);
const secretName = /^(?:env|servers\.json|credentials(?:\..*)?|passwords?(?:\..*)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?)$/i;
const secretExtension = /\.(?:pem|key|p12|pfx|jks|keystore)$/i;
const textExtensions = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.json', '.html', '.htm', '.css', '.scss', '.less', '.xml', '.process', '.md', '.txt', '.csv', '.sql', '.yaml', '.yml', '.properties', '.java', '.ftl', '.vm', '.svg']);

function allowed(name: string): boolean {
  return !name.startsWith('.') && !secretName.test(name) && !secretExtension.test(name) && !excludedDirectories.has(name.toLowerCase());
}

export function datasetIdentifier(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(name) && allowed(`${name}.js`);
}

function parts(path: string): string[] {
  if (path.length > 4096 || /[\\\x00-\x1f\x7f]/.test(path) || isAbsolute(path) || /^[A-Za-z]:/.test(path)) {
    throw new ProjectError(403, 'Caminho não permitido.');
  }
  if (path === '') return [];
  const result = path.split('/');
  if (result.length > PROJECT_LIMITS.depth || result.some((p) => !p || p === '.' || p === '..' || !allowed(p))) {
    throw new ProjectError(403, 'Caminho não permitido.');
  }
  return result;
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

export interface ProjectOptions { sourceBackupDirectory?: string }
export interface ProjectEntry { name: string; path: string; kind: 'directory' | 'file' }
export type ProjectFile = { path: string; size: number } & (
  | { kind: 'text'; content: string; revision: string }
  | { kind: 'binary' | 'too-large' | 'unsupported' }
);

/** A single immutable root. No project code is imported, rendered or executed. */
export function openProject(input: string, options: ProjectOptions = {}) {
  let root: string;
  try {
    root = realpathSync(resolve(input));
    if (!statSync(root).isDirectory()) throw new Error();
  } catch { throw new ProjectError(400, 'Escolha uma pasta de projeto existente.'); }
  const identity = statSync(root);

  function checked(path: string): string {
    const now = lstatSync(root);
    if (!now.isDirectory() || now.dev !== identity.dev || now.ino !== identity.ino) {
      throw new ProjectError(409, 'A pasta do projeto mudou. Reinicie a interface.');
    }
    let current = root;
    for (const part of parts(path)) {
      current = join(current, part);
      if (lstatSync(current).isSymbolicLink()) throw new ProjectError(403, 'Links simbólicos não são abertos nesta etapa.');
    }
    const canonical = realpathSync(current);
    if (!inside(root, canonical)) throw new ProjectError(403, 'Caminho fora do projeto.');
    return canonical;
  }

  /**
   * Code stays at 512 KiB. Diagrams get a larger but still bounded limit so
   * real Studio processes can be opened and edited without unbounded reads.
   */
  function readFile(path: string, exclusive: boolean, limitBytes: number): ProjectFile {
    if (!path) throw new ProjectError(400, 'Selecione um arquivo.');
    const canonical = checked(path);
    const before = lstatSync(canonical);
    if (!before.isFile()) throw new ProjectError(400, 'O caminho não é um arquivo regular.');
    const fd = openSync(canonical, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK);
    try {
      const opened = fstatSync(fd);
      if (exclusive && opened.nlink !== 1) throw new ProjectError(403, 'O dataset não é um arquivo regular exclusivo.');
      if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || checked(path) !== canonical) {
        throw new ProjectError(409, 'O arquivo mudou. Abra novamente.');
      }
      // On Linux, verify the descriptor itself, not just the requested path.
      if (process.platform === 'linux' && !inside(root, realpathSync(`/proc/self/fd/${fd}`))) {
        throw new ProjectError(403, 'Caminho fora do projeto.');
      }
      const base = { path, size: opened.size };
      if (opened.size > limitBytes) return { ...base, kind: 'too-large' };
      if (!textExtensions.has(extname(path).toLowerCase()) && !/^(?:Dockerfile|Makefile|LICENSE)$/i.test(basename(path))) return { ...base, kind: 'unsupported' };
      // Allocate for the actual size, plus one byte to detect growth past the cap.
      const bytes = Buffer.alloc(Math.min(opened.size, limitBytes) + 1);
      let length = 0;
      while (length < bytes.length) {
        const read = readSync(fd, bytes, length, bytes.length - length, null);
        if (!read) break;
        length += read;
      }
      if (length > limitBytes) return { ...base, kind: 'too-large' };
      const after = fstatSync(fd);
      if (after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || checked(path) !== canonical) {
        throw new ProjectError(409, 'O arquivo mudou durante a leitura. Abra novamente.');
      }
      const data = bytes.subarray(0, length);
      let content: string;
      try { content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data); }
      catch { return { ...base, kind: 'binary' }; }
      if (/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(content)) return { ...base, kind: 'binary' };
      return { ...base, kind: 'text', content, revision: createHash('sha256').update(data).digest('hex') };
    } finally { closeSync(fd); }
  }

  /** Private backup of the previous source before a replace; never inside the project by default. */
  function sourceBackup(data: { path: string; revision: string; content: string }): string {
    const directory = options.sourceBackupDirectory;
    if (!directory) throw new ProjectError(500, 'Pasta de backup de código não configurada.');
    const directories = (path: string): void => {
      const parent = dirname(path);
      if (parent !== path) directories(parent);
      try {
        const info = lstatSync(path);
        if (!info.isDirectory() || info.isSymbolicLink()) throw new Error();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        mkdirSync(path, { mode: 0o700 });
      }
    };
    try {
      directories(directory);
      const identity = lstatSync(directory);
      if (process.getuid && (identity.uid !== process.getuid() || (identity.mode & 0o077) !== 0)) throw new Error();
      const file = join(directory, `${randomBytes(16).toString('hex')}.json`);
      const fd = openSync(file, 'wx', 0o600);
      try {
        writeFileSync(fd, JSON.stringify({ project: root, path: data.path, revision: data.revision, content: data.content, createdAt: new Date().toISOString() }) + '\n');
        fsyncSync(fd);
      } finally { closeSync(fd); }
      return file;
    } catch {
      throw new ProjectError(500, 'Falha ao guardar a cópia privada do arquivo. Nada foi gravado.');
    }
  }

  return {
    root,
    name: basename(root) || root,
    diagramTarget(path: string) {
      if (!path.toLowerCase().endsWith('.process')) throw new ProjectError(400, 'Selecione um diagrama .process.');
      const file = checked(path);
      const optionalDirectory = (directory: string, scripts = false) => {
        if (!inside(root, directory)) throw new ProjectError(403, 'Abra a raiz do projeto para editar diagramas e seus scripts.');
        let current = root;
        for (const part of parts(relative(root, directory).split(sep).join('/'))) {
          current = join(current, part);
          try {
            const info = lstatSync(current);
            if (!info.isDirectory() || info.isSymbolicLink()) throw new ProjectError(403, 'Pasta auxiliar do diagrama não permitida.');
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
            throw error;
          }
        }
        if (scripts) {
          const dir = opendirSync(directory);
          let scanned = 0;
          try {
            for (;;) {
              const entry = dir.readSync();
              if (!entry) break;
              if (++scanned > PROJECT_LIMITS.scannedEntries || entry.isSymbolicLink()) throw new ProjectError(403, 'A pasta de scripts contém links ou excede o limite de inspeção.');
              if (entry.name.endsWith('.js')) {
                const info = lstatSync(join(directory, entry.name));
                if (!allowed(entry.name) || !info.isFile() || info.size > PROJECT_LIMITS.fileBytes) throw new ProjectError(403, 'Script auxiliar não permitido ou acima do limite de leitura.');
              }
            }
          } finally { dir.closeSync(); }
        }
      };
      const validate = (extras: readonly string[] = []) => {
        if (checked(path) !== file || !lstatSync(file).isFile()) throw new ProjectError(403, 'O caminho do diagrama mudou.');
        if (lstatSync(file).size > PROJECT_LIMITS.diagramBytes) throw new ProjectError(403, `Diagrama acima do limite de ${PROJECT_LIMITS.diagramBytes / (1024 * 1024)} MiB.`);
        const folder = dirname(file);
        const scripts = basename(folder) === 'diagrams' && basename(dirname(folder)) === 'workflow' ? join(dirname(folder), 'scripts') : undefined;
        if (scripts) optionalDirectory(scripts, true);
        for (const extra of extras) {
          if (!scripts || dirname(extra) !== scripts || !inside(root, extra)) throw new ProjectError(403, 'Destino de script fora do projeto.');
          parts(relative(root, extra).split(sep).join('/')); // Also reject forbidden names before creating them.
        }
        // The existing viewer discovers mechanism names up the workspace tree.
        for (let dir = folder, depth = 0; inside(root, dir) && depth < 5; dir = dirname(dir), depth++) {
          optionalDirectory(join(dir, 'mechanisms'));
          if (dir === root) break;
        }
      };
      validate();
      return { file, root, validate };
    },
    datasetFile(name: string): { path: string; local: string | null; revision: string | null } {
      if (!datasetIdentifier(name)) throw new ProjectError(422, 'Identificador de dataset não pode virar um arquivo seguro.');
      const fallback = `datasets/${name}.js`;
      parts(fallback);
      checked('');
      const matches: string[] = [];
      let scanned = 0;
      const visit = (path: string) => {
        const directory = checked(path);
        if (!lstatSync(directory).isDirectory()) throw new ProjectError(409, 'A pasta datasets não é uma pasta regular.');
        const handle = opendirSync(directory);
        try {
          for (;;) {
            const entry = handle.readSync();
            if (!entry) break;
            if (++scanned > PROJECT_LIMITS.scannedEntries) throw new ProjectError(409, 'A busca local de datasets excedeu 2.000 entradas. Nenhum destino foi escolhido.');
            const child = `${path}/${entry.name}`, info = lstatSync(join(directory, entry.name));
            if (info.isSymbolicLink()) throw new ProjectError(403, 'A pasta datasets contém links. Não é possível escolher um destino seguro.');
            if (info.isDirectory()) {
              if (!allowed(entry.name)) throw new ProjectError(409, 'A pasta datasets contém uma subpasta protegida. Confira pelo terminal.');
              visit(child);
            } else if (entry.name === `${name}.js`) {
              if (!info.isFile() || info.nlink !== 1) throw new ProjectError(403, 'Destino de dataset não é um arquivo regular exclusivo.');
              parts(child);
              matches.push(child);
            }
          }
        } finally { handle.closeSync(); }
        checked(path);
      };
      let exists = true;
      try { checked('datasets'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') exists = false; else throw error; }
      if (exists) visit('datasets');
      checked('');
      if (matches.length > 1) throw new ProjectError(409, 'Mais de um arquivo local corresponde ao dataset. Resolva a ambiguidade pelo terminal.');
      if (!matches.length) {
        let occupied = true;
        try { checked(fallback); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') occupied = false; else throw error; }
        if (occupied) throw new ProjectError(409, 'O destino proposto já existe e não pôde ser comparado como arquivo. Confira pelo terminal.');
        checked('');
        return { path: fallback, local: null, revision: null };
      }
      const path = matches[0]!, file = this.file(path, true);
      if (file.kind !== 'text') throw new ProjectError(409, 'O arquivo local não é texto UTF-8 dentro do limite de 512 KiB. Não foi comparado.');
      return { path, local: file.content, revision: file.revision };
    },
    /** Narrow local import capability. No caller-selected destination or arbitrary write. */
    importDataset(id: string, expected: { path: string; revision: string | null }, source: string) {
      if (typeof source !== 'string' || Buffer.byteLength(source) > PROJECT_LIMITS.fileBytes || Buffer.from(source).toString('utf8') !== source || /[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(source)) throw new ProjectError(422, 'Fonte de importação inválida.');
      const validate = () => {
        const current = this.datasetFile(id);
        if (current.path !== expected.path || current.revision !== expected.revision) throw new ProjectError(409, 'Destino local mudou após a revisão. Prepare novamente.');
      };
      validate();
      try { checked('datasets'); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        checked(''); mkdirSync(join(root, 'datasets'), { mode: 0o700 });
      }
      const parentPath = dirname(expected.path), directory = checked(parentPath);
      const dir = openSync(directory, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK);
      const identity = fstatSync(dir);
      const pinned = process.platform === 'linux' ? `/proc/self/fd/${dir}` : directory;
      const stage = join(pinned, `.fluigctl-import-${randomBytes(16).toString('hex')}`), destination = join(pinned, basename(expected.path));
      let committed = false, staged = false;
      const parent = () => {
        const current = lstatSync(checked(parentPath));
        if (!identity.isDirectory() || current.dev !== identity.dev || current.ino !== identity.ino || (process.platform === 'linux' && !inside(root, realpathSync(pinned)))) throw new ProjectError(409, 'A pasta de destino mudou.');
      };
      try {
        parent();
        const fd = openSync(stage, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
        staged = true;
        try { writeFileSync(fd, source, 'utf8'); fsyncSync(fd); } finally { closeSync(fd); }
        parent(); validate(); parent();
        if (expected.revision === null) {
          // link is an atomic create-if-absent, unlike rename which could clobber a new file.
          linkSync(stage, destination); committed = true; unlinkSync(stage); staged = false;
        } else { renameSync(stage, destination); committed = true; staged = false; }
        fsyncSync(dir); parent();
        const after = this.datasetFile(id);
        if (after.path !== expected.path || after.local !== source) throw new ProjectError(409, 'Conferência local divergente.');
        return { state: 'verified' as const };
      } catch (error) {
        if (committed) return { state: 'uncertain' as const };
        if (error instanceof ProjectError) throw error;
        throw new ProjectError(409, 'Não foi possível aplicar a importação. Confira permissões e conflitos locais; prepare novamente.');
      } finally {
        try { if (staged) unlinkSync(stage); } catch { /* A private hidden staging file may remain; never remove the destination. */ }
        try { closeSync(dir); } catch { /* Commit outcome was already determined above. */ }
      }
    },
    tree(path = ''): { entries: ProjectEntry[]; truncated: boolean } {
      const dir = checked(path);
      if (!statSync(dir).isDirectory()) throw new ProjectError(400, 'O caminho não é uma pasta.');
      const entries: ProjectEntry[] = [];
      const handle = opendirSync(dir);
      let scanned = 0;
      let truncated = false;
      try {
        for (;;) {
          const entry = handle.readSync();
          if (!entry) break;
          if (++scanned > PROJECT_LIMITS.scannedEntries) { truncated = true; break; }
          if (!allowed(entry.name) || (!entry.isDirectory() && !entry.isFile())) continue;
          if (entries.length === PROJECT_LIMITS.entries) { truncated = true; break; }
          entries.push({ name: entry.name, path: path ? `${path}/${entry.name}` : entry.name, kind: entry.isDirectory() ? 'directory' : 'file' });
        }
      } finally { handle.closeSync(); }
      // Recheck before returning even metadata if a directory was replaced.
      if (checked(path) !== dir) throw new ProjectError(409, 'A pasta mudou. Atualize a árvore.');
      entries.sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : 1);
      return { entries, truncated };
    },
    /** Arquivo -> `mtime-tamanho` de tudo o que a árvore mostraria, sem ler conteúdo e sem seguir links. Limitado; `truncated` avisa. */
    snapshot(): { files: Map<string, string>; truncated: boolean } {
      const files = new Map<string, string>();
      let truncated = false;
      const walk = (path: string, depth: number): void => {
        if (truncated || depth > PROJECT_LIMITS.depth) return;
        let dir: string;
        try { dir = checked(path); } catch { return; }
        let names: Dirent[];
        try { names = readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const entry of names) {
          if (!allowed(entry.name)) continue;
          const child = path ? `${path}/${entry.name}` : entry.name;
          if (entry.isDirectory()) walk(child, depth + 1);
          else if (entry.isFile()) {
            if (files.size >= PROJECT_LIMITS.snapshotFiles) { truncated = true; return; }
            try { const info = lstatSync(join(dir, entry.name)); files.set(child, `${Math.round(info.mtimeMs)}-${info.size}`); } catch { /* sumiu no meio */ }
          }
        }
      };
      walk('', 0);
      return { files, truncated };
    },
    sentenceFile(codigo: string): { path: string; local: string | null; revision: string | null } {
      if (!/^[A-Za-z0-9._-]{1,16}$/.test(codigo) || !allowed(`${codigo}.sql`)) throw new ProjectError(422, 'Código de sentença não pode virar um arquivo seguro.');
      const path = `sentencas/${codigo}.sql`;
      parts(path);
      checked('');
      try { checked(path); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { path, local: null, revision: null };
        throw error;
      }
      const file = this.file(path, true);
      if (file.kind !== 'text') throw new ProjectError(409, 'O arquivo local da sentença não é texto UTF-8 dentro do limite de 512 KiB.');
      return { path, local: file.content, revision: file.revision };
    },
    file(path: string, exclusive = false): ProjectFile {
      return readFile(path, exclusive, PROJECT_LIMITS.fileBytes);
    },
    /** Diagram reads use the larger Studio-process limit. */
    diagramFile(path: string): ProjectFile {
      return readFile(path, false, PROJECT_LIMITS.diagramBytes);
    },
    /**
     * Create one new `consultas/[pasta/]nome.sql` (saved SQL queries). It never overwrites: the file is linked into place, which is
     * an atomic create-if-absent, so an existing query (or one that appeared meanwhile) is refused. Same hardening as
     * `importDataset`: no symlinks, the parent directory is pinned and rechecked, content is bounded UTF-8 text.
     */
    createQuery(path: string, content: string): { path: string; size: number; revision: string } {
      if (!/^consultas\/(?:[^/]+\/)?[^/]+\.sql$/.test(path)) throw new ProjectError(422, 'Consulta salva só vai em consultas/<pasta>/<nome>.sql.');
      parts(path);
      if (typeof content !== 'string' || Buffer.byteLength(content) > PROJECT_LIMITS.fileBytes || Buffer.from(content).toString('utf8') !== content || /[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(content)) {
        throw new ProjectError(422, 'Conteúdo inválido ou acima de 512 KiB. Nada foi gravado.');
      }
      const dirs = dirname(path).split('/');
      checked('');
      for (let i = 1; i <= dirs.length; i++) {
        const sub = dirs.slice(0, i).join('/');
        try { checked(sub); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          mkdirSync(join(root, sub), { mode: 0o700 });
        }
      }
      try { checked(path); throw new ProjectError(409, 'Já existe uma consulta com esse nome. Escolha outro nome ou abra a existente e salve por cima.'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      const parentPath = dirname(path), directory = checked(parentPath);
      const dir = openSync(directory, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK);
      const identity = fstatSync(dir);
      const pinned = process.platform === 'linux' ? `/proc/self/fd/${dir}` : directory;
      const stage = join(pinned, `.fluigctl-query-${randomBytes(16).toString('hex')}`), destination = join(pinned, basename(path));
      let staged = false;
      const parent = () => {
        const current = lstatSync(checked(parentPath));
        if (!identity.isDirectory() || current.dev !== identity.dev || current.ino !== identity.ino || (process.platform === 'linux' && !inside(root, realpathSync(pinned)))) throw new ProjectError(409, 'A pasta da consulta mudou. Nada foi gravado.');
      };
      try {
        parent();
        const fd = openSync(stage, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
        staged = true;
        try { writeFileSync(fd, content, 'utf8'); fsyncSync(fd); } finally { closeSync(fd); }
        parent();
        // link is an atomic create-if-absent, unlike rename which could clobber a file that appeared meanwhile.
        try { linkSync(stage, destination); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new ProjectError(409, 'Já existe uma consulta com esse nome. Escolha outro nome ou abra a existente e salve por cima.'); throw error; }
        unlinkSync(stage); staged = false;
        fsyncSync(dir); parent();
        const saved = this.file(path, true);
        if (saved.kind !== 'text' || saved.content !== content) throw new ProjectError(409, 'Conferência local divergente. Confira a consulta salva.');
        return { path, size: saved.size, revision: saved.revision };
      } catch (error) {
        if (error instanceof ProjectError) throw error;
        throw new ProjectError(409, 'Não foi possível salvar a consulta. Confira permissões e conflitos locais.');
      } finally {
        try { if (staged) unlinkSync(stage); } catch { /* A private hidden staging file may remain; never remove the destination. */ }
        try { closeSync(dir); } catch { /* The outcome was already decided above. */ }
      }
    },
    /** Replace one existing UTF-8 text file after checking its exact revision. */
    writeText(path: string, content: string, baseRevision: string): { path: string; size: number; revision: string } {
      if (path.toLowerCase().endsWith('.process')) throw new ProjectError(400, 'Use o editor de diagramas para alterar arquivos .process.');
      if (typeof baseRevision !== 'string' || !/^[a-f0-9]{64}$/.test(baseRevision)) throw new ProjectError(400, 'Revisão do arquivo inválida.');
      if (typeof content !== 'string' || Buffer.byteLength(content) > PROJECT_LIMITS.fileBytes || Buffer.from(content).toString('utf8') !== content || /[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(content)) {
        throw new ProjectError(422, 'Conteúdo inválido ou acima de 512 KiB. Nada foi gravado.');
      }
      const current = readFile(path, true, PROJECT_LIMITS.fileBytes);
      if (current.kind !== 'text') throw new ProjectError(409, 'Somente arquivos de texto UTF-8 podem ser editados.');
      if (current.revision !== baseRevision) throw new ProjectError(409, 'O arquivo mudou desde a abertura. Nada foi gravado.');
      const canonical = checked(path);
      const parentPath = dirname(path), directory = checked(parentPath);
      const dir = openSync(directory, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK);
      const identity = fstatSync(dir);
      const pinned = process.platform === 'linux' ? `/proc/self/fd/${dir}` : directory;
      const stage = join(pinned, `.fluigctl-source-${randomBytes(16).toString('hex')}`);
      const destination = join(pinned, basename(path));
      const mode = lstatSync(canonical).mode & 0o777;
      let committed = false, staged = false;
      const parent = () => {
        const now = lstatSync(checked(parentPath));
        if (!identity.isDirectory() || now.dev !== identity.dev || now.ino !== identity.ino || (process.platform === 'linux' && !inside(root, realpathSync(pinned)))) {
          throw new ProjectError(409, 'A pasta do arquivo mudou. Nada foi gravado.');
        }
      };
      try {
        parent();
        sourceBackup({ path, revision: current.revision, content: current.content });
        const fd = openSync(stage, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), mode);
        staged = true;
        try {
          writeFileSync(fd, content, 'utf8');
          fsyncSync(fd);
          fchmodSync(fd, mode);
        } finally { closeSync(fd); }
        parent();
        const after = readFile(path, true, PROJECT_LIMITS.fileBytes);
        if (after.kind !== 'text' || after.revision !== baseRevision) throw new ProjectError(409, 'O arquivo mudou durante a gravação. Nada foi sobrescrito.');
        parent();
        renameSync(stage, destination);
        committed = true; staged = false;
        fsyncSync(dir);
        parent();
        const bytes = Buffer.from(content, 'utf8');
        return { path, size: bytes.length, revision: createHash('sha256').update(bytes).digest('hex') };
      } catch (error) {
        if (committed) throw new ProjectError(500, 'A gravação foi aplicada, mas a confirmação no disco falhou. Confira o arquivo antes de tentar novamente.');
        if (error instanceof ProjectError) throw error;
        throw new ProjectError(409, 'Não foi possível gravar o arquivo. Confira permissões e conflitos locais.');
      } finally {
        try { if (staged) unlinkSync(stage); } catch { /* A private hidden staging file may remain; never remove the destination. */ }
        try { closeSync(dir); } catch { /* Commit outcome was already determined above. */ }
      }
    },
  };
}
