import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pastaBackups } from '../commands/push-dataset.js';
import { ProjectError, type openProject } from './project.js';

type Project = ReturnType<typeof openProject>;

/**
 * A biblioteca da aba Consulta SQL: o histórico do que foi executado (privado, no estado do usuário) e as consultas salvas
 * (arquivos `consultas/[pasta/]nome.sql` no projeto, que entram no git e a equipe compartilha).
 */
export type BaseSql = 'rm' | 'fluig';
export interface SqlHistoryEntry {
  at: string;
  base: BaseSql;
  server: string;
  sql: string;
  /** O texto passou do limite guardado e foi cortado: não dá para reexecutar do histórico. */
  truncated?: boolean;
  ok: boolean;
  rows?: number;
  ms?: number;
  message?: string;
}
export interface SqlHistoryOptions { directory?: string; limit?: number; now?: () => number }

const SQL_GUARDADO = 20_000;
const clean = (value: unknown, limit: number): string => typeof value === 'string' ? value.replace(/[\x00-\x08\x0b\x0e-\x1f\x7f]/g, ' ').slice(0, limit) : '';

/**
 * Histórico das execuções da tela. Fica no diretório de estado do usuário (modo 600, fora do projeto): o SQL executado pode ter
 * valores sensíveis, então não vai para o git. Quem grava é o servidor local depois de executar, não o navegador. É o melhor
 * esforço: nunca muda o resultado da execução.
 */
export function sqlHistory(options: SqlHistoryOptions = {}) {
  const limit = Math.max(1, Math.min(options.limit ?? 200, 1000));
  const directory = resolve(options.directory ?? join(dirname(pastaBackups()), 'sql-history'));
  const file = join(directory, 'history.jsonl');
  const now = options.now ?? Date.now;

  function ensure() {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const info = lstatSync(directory);
    if (!info.isDirectory() || info.isSymbolicLink() || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))) throw new Error('unsafe sql history directory');
  }
  function lines(): string[] {
    try { return readFileSync(file, 'utf8').split('\n').filter(Boolean); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  }
  function trim() {
    const all = lines();
    if (all.length <= limit * 2) return;
    const temp = join(directory, `.history-${process.pid}-${now()}.tmp`);
    const fd = openSync(temp, 'wx', 0o600);
    try { writeFileSync(fd, all.slice(-limit).join('\n') + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temp, file);
  }
  return {
    record(input: { base: BaseSql; server: string; sql: string; ok: boolean; rows?: number; ms?: number; message?: string }) {
      try {
        if ((input.base !== 'rm' && input.base !== 'fluig') || typeof input.sql !== 'string' || input.sql.trim() === '') return;
        ensure();
        const truncated = input.sql.length > SQL_GUARDADO;
        const entry: SqlHistoryEntry = {
          at: new Date(now()).toISOString(), base: input.base, server: clean(input.server, 120), sql: input.sql.slice(0, SQL_GUARDADO), ok: input.ok,
          ...(truncated ? { truncated: true } : {}),
          ...(typeof input.rows === 'number' ? { rows: input.rows } : {}), ...(typeof input.ms === 'number' ? { ms: input.ms } : {}),
          ...(input.message ? { message: clean(input.message, 300) } : {}),
        };
        const fd = openSync(file, 'a', 0o600);
        try { writeFileSync(fd, JSON.stringify(entry) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
        trim();
      } catch { /* O histórico é melhor esforço; nunca muda o resultado da execução. */ }
    },
    /** Do mais novo ao mais antigo. */
    list(): SqlHistoryEntry[] {
      try {
        return lines().map((l) => { try { return JSON.parse(l) as SqlHistoryEntry; } catch { return null; } })
          .filter((e): e is SqlHistoryEntry => !!e && (e.base === 'rm' || e.base === 'fluig') && typeof e.sql === 'string' && typeof e.at === 'string')
          .slice(-limit).reverse();
      } catch { return []; }
    },
    clear() { try { unlinkSync(file); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new ProjectError(500, 'Não foi possível limpar o histórico.'); } },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Consultas salvas

const PASTA_DAS_CONSULTAS = 'consultas';
/** Um nome de arquivo e de pasta: sem barra, sem controle, sem ponto no começo nem espaço nas pontas, até 80 caracteres. */
const NOME_VALIDO = /^(?![. ])[^\\/:*?"<>|\x00-\x1f\x7f]{1,80}(?<![. ])$/;

export function caminhoDaConsulta(nome: unknown, pasta: unknown): string {
  if (typeof nome !== 'string' || !NOME_VALIDO.test(nome)) throw new ProjectError(422, 'Nome inválido: até 80 caracteres, sem / \\ : * ? " < > |, sem ponto no começo nem espaço nas pontas.');
  if (pasta !== undefined && pasta !== null && pasta !== '') {
    if (typeof pasta !== 'string' || !NOME_VALIDO.test(pasta)) throw new ProjectError(422, 'Pasta inválida: um nome só, com as mesmas regras do nome da consulta.');
    return `${PASTA_DAS_CONSULTAS}/${pasta}/${nome}.sql`;
  }
  return `${PASTA_DAS_CONSULTAS}/${nome}.sql`;
}

/** O arquivo da consulta: um cabeçalho `-- base:` (a base em que ela vale) e o SQL. O cabeçalho sai antes de executar. */
export function serializarConsulta(base: BaseSql, sql: string): string {
  return `-- base: ${base}\n\n${sql.replace(/\r\n?/g, '\n').trimEnd()}\n`;
}

export function lerConsulta(texto: string): { base: BaseSql | null; sql: string } {
  const m = /^-- base: (rm|fluig)[ \t]*\r?\n(?:[ \t]*\r?\n)?/.exec(texto);
  return m ? { base: m[1] as BaseSql, sql: texto.slice(m[0].length).trimEnd() } : { base: null, sql: texto.trimEnd() };
}

export interface ConsultaSalva { path: string; name: string; folder: string }

const baseDe = (valor: unknown): BaseSql => (valor === 'rm' || valor === 'fluig' ? valor : (() => { throw new ProjectError(400, 'Base inválida.'); })());
const so = (body: unknown, permitidas: string[]): Record<string, unknown> => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ProjectError(400, 'Campos inválidos.');
  const chaves = Object.keys(body);
  if (chaves.some((c) => !permitidas.includes(c))) throw new ProjectError(400, 'Campos inválidos.');
  return body as Record<string, unknown>;
};
const SQL_MAXIMO = 100_000;

export function consultasSalvas() {
  return {
    list(project: Project): { items: ConsultaSalva[]; truncated: boolean } {
      const itens: ConsultaSalva[] = [];
      let truncated = false;
      let raiz: ReturnType<Project['tree']>;
      try { raiz = project.tree(PASTA_DAS_CONSULTAS); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { items: [], truncated: false }; throw error; }
      truncated = raiz.truncated;
      const arquivos = (entradas: ReturnType<Project['tree']>['entries'], pasta: string) => {
        for (const e of entradas) if (e.kind === 'file' && /\.sql$/i.test(e.name)) itens.push({ path: e.path, name: e.name.replace(/\.sql$/i, ''), folder: pasta });
      };
      arquivos(raiz.entries, '');
      for (const d of raiz.entries.filter((e) => e.kind === 'directory')) {
        const sub = project.tree(d.path);
        truncated ||= sub.truncated;
        arquivos(sub.entries, d.name);
      }
      itens.sort((a, b) => a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name));
      return { items: itens, truncated };
    },
    read(project: Project, body: unknown) {
      const b = so(body, ['path']);
      if (typeof b['path'] !== 'string' || !/^consultas\/(?:[^/]+\/)?[^/]+\.sql$/.test(b['path'])) throw new ProjectError(422, 'Caminho de consulta inválido.');
      const arquivo = project.file(b['path'], true);
      if (arquivo.kind !== 'text') throw new ProjectError(409, 'A consulta não é um texto UTF-8 dentro do limite de 512 KiB.');
      return { path: arquivo.path, revision: arquivo.revision, ...lerConsulta(arquivo.content) };
    },
    /** Sem `path`: cria uma consulta nova (recusa nome repetido). Com `path` e `revision`: grava por cima da que foi aberta, se ela não mudou. */
    save(project: Project, body: unknown) {
      const b = so(body, ['name', 'folder', 'path', 'revision', 'base', 'sql']);
      const base = baseDe(b['base']);
      if (typeof b['sql'] !== 'string' || b['sql'].trim() === '' || b['sql'].length > SQL_MAXIMO) throw new ProjectError(400, 'Escreva a consulta (até 100 mil caracteres) antes de salvar.');
      const conteudo = serializarConsulta(base, b['sql']);
      if (b['path'] !== undefined) {
        if (typeof b['path'] !== 'string' || !/^consultas\/(?:[^/]+\/)?[^/]+\.sql$/.test(b['path']) || typeof b['revision'] !== 'string') throw new ProjectError(400, 'Campos inválidos.');
        const r = project.writeText(b['path'], conteudo, b['revision']);
        return { path: r.path, revision: r.revision, created: false as const };
      }
      const r = project.createQuery(caminhoDaConsulta(b['name'], b['folder']), conteudo);
      return { path: r.path, revision: r.revision, created: true as const };
    },
  };
}
