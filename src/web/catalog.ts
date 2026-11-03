import { randomBytes } from 'node:crypto';
import { serverUrl, type Server } from '../config.js';
import { datasetClient, loadDataset, type DatasetNoServidor } from '../fluig/dataset-service.js';
import { login } from '../fluig/session.js';
import { normalizar } from '../push/process-events.js';
import { datasetIdentifier, PROJECT_LIMITS, ProjectError, type openProject } from './project.js';
import type { serverSettings } from './servers.js';

export interface DatasetReader {
  list(server: Server, password: string, signal: AbortSignal): Promise<string[]>;
  load(server: Server, password: string, id: string, signal: AbortSignal): Promise<DatasetNoServidor>;
}
export interface CatalogOptions {
  datasets?: DatasetReader;
  /** Backend-only network/clock seams, never supplied by the browser. */
  timeoutMs?: number;
  now?: () => number;
}
export const CATALOG_LIMITS = Object.freeze({ items: 1000, responseBytes: 4 * 1024 * 1024, ttlMs: 10 * 60_000 });
export const datasetReader: DatasetReader = {
  async list(server, password, signal) {
    return (await datasetClient(serverUrl(server), server.companyId, server.username, password, { signal, maxBytes: CATALOG_LIMITS.responseBytes })).listCustom();
  },
  async load(server, password, id, signal) {
    const url = serverUrl(server), cookie = await login(url, server.username, password, signal);
    return loadDataset(url, cookie, id, { signal, maxBytes: CATALOG_LIMITS.responseBytes });
  },
};
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };

/** A read-only catalog snapshot, not an authorization to import. No payload is retained after reply. */
export function datasetCatalog(project: ReturnType<typeof openProject>, settings: ReturnType<typeof serverSettings>, options: CatalogOptions = {}) {
  const remote = options.datasets ?? datasetReader, now = options.now ?? Date.now;
  const closing = new AbortController();
  let busy = false;
  let current: { id: string; server: string; revision: string; ids: Set<string>; expiresAt: number } | undefined;

  async function run<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (closing.signal.aborted) return fail(503, 'A sessão está encerrando.');
    if (busy) return fail(409, 'Há uma consulta de catálogo em andamento. Aguarde.');
    busy = true;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, closing.signal]);
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 20_000);
    try { return await work(signal); }
    finally { clearTimeout(timeout); controller.abort(); busy = false; }
  }
  async function request<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
    let aborted: (() => void) | undefined;
    try {
      const interruption = new Promise<never>((_resolve, reject) => {
        aborted = () => reject(new Error('aborted'));
        signal.addEventListener('abort', aborted, { once: true });
        if (signal.aborted) aborted();
      });
      return await Promise.race([operation(), interruption]);
    } catch {
      // Network exceptions, SOAP envelopes and cookies never cross the HTTP boundary.
      return fail(closing.signal.aborted ? 503 : signal.aborted ? 504 : 502,
        closing.signal.aborted ? 'A sessão está encerrando.' : signal.aborted ? 'A consulta excedeu o prazo e foi cancelada. Nenhuma alteração foi gravada.' : 'Falha ao consultar o Fluig. Confira credenciais, permissões, TLS e conexão. Isso não é um catálogo vazio.');
    } finally { if (aborted) signal.removeEventListener('abort', aborted); }
  }
  function schema(body: unknown, fields: string[]): Record<string, unknown> {
    if (!record(body) || Object.keys(body).length !== fields.length || fields.some((field) => !Object.hasOwn(body, field))) return fail(400, 'Campos de catálogo inválidos.');
    return body;
  }
  function selected(id: unknown) {
    if (!current || id !== current.id || current.expiresAt <= now()) return fail(409, 'Catálogo ausente, substituído ou expirado. Consulte novamente antes de comparar.');
    return current;
  }
  return {
    list(body: unknown) {
      return run(async (signal) => {
        const input = schema(body, ['server', 'revision']);
        const access = settings.access(input.server, input.revision);
        current = undefined;
        const ids = await request(() => remote.list(access.server, access.password, signal), signal);
        access.validate();
        if (!Array.isArray(ids) || ids.length > CATALOG_LIMITS.items) return fail(413, 'Catálogo inválido ou acima do limite de 1.000 datasets. Nenhuma lista parcial foi aceita.');
        if ([...ids].some((id) => typeof id !== 'string' || !id || id.length > 256 || /[\x00-\x1f\x7f]/.test(id)) || new Set(ids).size !== ids.length) return fail(502, 'O catálogo contém identificadores inválidos ou duplicados.');
        const items = [...ids].sort((a, b) => a.localeCompare(b)).map((id) => ({ id, importable: datasetIdentifier(id) }));
        current = { id: randomBytes(16).toString('hex'), server: input.server as string, revision: input.revision as string, ids: new Set(ids), expiresAt: now() + CATALOG_LIMITS.ttlMs };
        return { catalog: current.id, expiresAt: current.expiresAt, items,
          server: { name: current.server, url: serverUrl(access.server), username: access.server.username, prod: !!access.server.prod }, readOnly: true };
      });
    },
    prepare(body: unknown) {
      return run(async (signal) => {
        const input = schema(body, ['catalog', 'id']), snapshot = selected(input.catalog);
        if (typeof input.id !== 'string' || !snapshot.ids.has(input.id)) return fail(400, 'Selecione um identificador desta lista.');
        const id = input.id;
        if (!datasetIdentifier(id)) return fail(422, 'Este identificador não pode ser importado como caminho seguro.');
        const access = settings.access(snapshot.server, snapshot.revision);
        project.datasetFile(id); // Refuse unsafe/ambiguous destinations before contacting Fluig.
        const data = await request(() => remote.load(access.server, access.password, id, signal), signal);
        selected(input.catalog);
        access.validate();
        if (!data || data.tipo !== 'CUSTOM' || typeof data.impl !== 'string') return fail(422, 'O servidor não confirmou código de um dataset CUSTOM. Pode ter sido removido, mudado de tipo ou estar indisponível para este usuário.');
        if (Buffer.byteLength(data.impl) > PROJECT_LIMITS.fileBytes) return fail(413, 'Código remoto acima de 512 KiB. A comparação não foi truncada.');
        if (Buffer.from(data.impl).toString('utf8') !== data.impl || /[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(data.impl)) return fail(422, 'Código remoto não é texto UTF-8 permitido.');
        if (data.description !== undefined && (typeof data.description !== 'string' || data.description.length > 4096)) return fail(502, 'Descrição remota inválida ou acima do limite.');
        const local = project.datasetFile(id);
        const status = local.local === null ? 'new' : normalizar(local.local) === normalizar(data.impl) ? 'equal' : 'different';
        return { catalog: snapshot.id, id, path: local.path, status, exact: local.local === data.impl,
          local: local.local, localRevision: local.revision, remote: data.impl, description: data.description ?? '',
          server: { name: snapshot.server, url: serverUrl(access.server), username: access.server.username, prod: !!access.server.prod },
          readOnly: true, comparedAt: now() };
      });
    },
    close() { current = undefined; closing.abort(); },
  };
}
