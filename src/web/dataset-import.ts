import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pastaBackups } from '../commands/push-dataset.js';
import { datasetCatalog, type CatalogOptions } from './catalog.js';
import { ProjectError, type openProject } from './project.js';
import type { serverSettings } from './servers.js';

export interface ImportOptions extends CatalogOptions { backupDirectory?: string }
export interface ImportSelection { context: string; server: string; revision: string }
type Project = ReturnType<typeof openProject>;
const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };
function field(body: unknown, key: string) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !Object.hasOwn(body, key) || typeof (body as Record<string, unknown>)[key] !== 'string') return fail(400, 'Campos de importação inválidos.');
  return (body as Record<string, string>)[key]!;
}
const same = (a: ImportSelection, b: ImportSelection) => a.context === b.context && a.server === b.server && a.revision === b.revision;

/** One frozen local-write authorization; independent read catalog and metadata-only receipt. */
export function datasetImports(settings: ReturnType<typeof serverSettings>, options: ImportOptions = {}) {
  const now = options.now ?? Date.now;
  let busy = false, closed = false, uncertain = false;
  let catalog: { service: ReturnType<typeof datasetCatalog>; project: Project; selection: ImportSelection } | undefined;
  type Plan = { operation: string; project: Project; selection: ImportSelection; id: string; path: string; local: string | null; localRevision: string | null; remote: string; expiresAt: number; server: { name: string; url: string; username: string; prod: boolean } };
  type Receipt = { operation: string; id: string; path: string; project: string; server: Plan['server']; state: 'verified' | 'failed' | 'uncertain'; message: string; backup?: string };
  let plan: Plan | undefined, receipt: Receipt | undefined;
  async function run<T>(work: () => Promise<T> | T) {
    if (closed || uncertain) return fail(503, 'Importações bloqueadas. Confira o resultado local antes de reiniciar a sessão.');
    if (busy) return fail(409, 'Aguarde a importação ou preparação em andamento.');
    busy = true;
    try { return await work(); } finally { busy = false; }
  }
  function backup(snapshot: Plan) {
    const directory = resolve(options.backupDirectory ?? join(pastaBackups(), 'web-imports'));
    const directories = (path: string): void => {
      const parent = dirname(path); if (parent !== path) directories(parent);
      try { const info = lstatSync(path); if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; mkdirSync(path, { mode: 0o700 }); }
    };
    try {
      directories(directory);
      const identity = lstatSync(directory);
      if (process.getuid && (identity.uid !== process.getuid() || (identity.mode & 0o077) !== 0)) throw new Error();
      const path = join(directory, `${snapshot.id}.${randomBytes(16).toString('hex')}.json`), fd = openSync(path, 'wx', 0o600);
      try {
        writeFileSync(fd, JSON.stringify({ project: snapshot.project.root, path: snapshot.path, source: snapshot.local, revision: snapshot.localRevision, server: snapshot.server, createdAt: now() }) + '\n');
        fsyncSync(fd);
      } finally { closeSync(fd); }
      directories(directory);
      const after = lstatSync(directory);
      if (after.ino !== identity.ino || after.dev !== identity.dev || (process.getuid && (after.uid !== process.getuid() || (after.mode & 0o077) !== 0))) throw new Error();
      return path;
    } catch { return fail(500, 'Falha ao guardar a cópia privada do arquivo local. Nada foi importado.'); }
  }
  function invalidate() { plan = undefined; catalog?.service.close(); catalog = undefined; }
  return {
    invalidate,
    list(project: Project, selection: ImportSelection, body: unknown) {
      return run(async () => {
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) return fail(400, 'Campos de listagem inválidos.');
        invalidate();
        const snapshot = { service: datasetCatalog(project, settings, options), project, selection: { ...selection } };
        catalog = snapshot;
        const result = await snapshot.service.list({ server: selection.server, revision: selection.revision });
        if (closed || catalog !== snapshot) return fail(409, 'Contexto da importação alterado.');
        return result;
      });
    },
    prepare(project: Project, selection: ImportSelection, body: unknown) {
      return run(async () => {
        const snapshot = catalog;
        if (!snapshot || snapshot.project !== project || !same(snapshot.selection, selection)) return fail(409, 'Liste os datasets novamente neste contexto.');
        plan = undefined;
        const result = await snapshot.service.prepare(body);
        if (closed || catalog !== snapshot) return fail(409, 'Contexto da importação alterado.');
        const operation = randomBytes(16).toString('hex'), expiresAt = now() + 5 * 60_000;
        plan = { ...result, server: { ...result.server }, operation, expiresAt, project, selection: { ...selection } };
        return { ...result, operation, expiresAt, project: project.root, action: result.exact ? 'equal' : result.local === null ? 'create' : 'overwrite', readOnly: true };
      });
    },
    execute(project: Project, selection: ImportSelection, body: unknown) {
      return run(() => {
        const operation = field(body, 'operation'), snapshot = plan;
        if (!snapshot || snapshot.operation !== operation || snapshot.project !== project || !same(snapshot.selection, selection) || snapshot.expiresAt <= now()) return fail(409, 'Preparação ausente, usada, expirada ou de outro contexto.');
        plan = undefined;
        const result: Receipt = { operation, id: snapshot.id, path: snapshot.path, project: project.root, server: { ...snapshot.server }, state: 'failed', message: 'Importação não aplicada.' };
        receipt = result;
        try {
          if (settings.list().revision !== selection.revision) return fail(409, 'O cadastro mudou. Prepare novamente.');
          const current = project.datasetFile(snapshot.id);
          if (current.path !== snapshot.path || current.revision !== snapshot.localRevision) return fail(409, 'O arquivo ou destino local mudou. Prepare novamente.');
          if (current.local !== snapshot.remote) {
            if (snapshot.local !== null) result.backup = backup(snapshot);
            const applied = project.importDataset(snapshot.id, { path: snapshot.path, revision: snapshot.localRevision }, snapshot.remote);
            result.state = applied.state;
          } else result.state = 'verified';
          uncertain = result.state === 'uncertain';
          result.message = uncertain ? 'A gravação local pode ter ocorrido, mas não foi conferida. Confira o arquivo antes de reiniciar; não repita a importação.' : 'Arquivo local conferido com o conteúdo remoto revisado. Nada foi publicado ou executado no Fluig.';
        } catch (error) { result.message = error instanceof ProjectError ? error.message : 'Não foi possível importar. Confira o arquivo local antes de continuar.'; }
        return { ...result, server: { ...result.server } };
      });
    },
    discard(body: unknown) { const operation = field(body, 'operation'); if (plan?.operation === operation) plan = undefined; return { discarded: true }; },
    status(operation: string) {
      if (!/^[a-f0-9]{32}$/.test(operation)) return fail(400, 'Operação inválida.');
      if (receipt?.operation === operation) return { ...receipt, server: { ...receipt.server } };
      if (plan?.operation === operation) return { operation, id: plan.id, path: plan.path, project: plan.project.root, server: { ...plan.server }, state: plan.expiresAt <= now() ? 'failed' : 'prepared', message: plan.expiresAt <= now() ? 'Preparação expirada sem aplicação local.' : 'Preparação sem confirmação de aplicação local. Não repita automaticamente.' };
      return fail(409, 'Recibo indisponível. Confira o arquivo local antes de preparar outra importação.');
    },
    close() { closed = true; invalidate(); },
  };
}
