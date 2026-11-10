import { createHash, randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { serverUrl, type Server } from '../config.js';
import { pastaBackups } from '../commands/push-dataset.js';
import { datasetClient, type DatasetNoServidor } from '../fluig/dataset-service.js';
import { CATALOG_LIMITS, datasetReader, type DatasetReader } from './catalog.js';
import { datasetIdentifier, PROJECT_LIMITS, ProjectError, type openProject } from './project.js';
import type { serverSettings } from './servers.js';

export interface DatasetPublisher extends DatasetReader {
  /** Finish network setup first. The returned update dispatches immediately, without setup or retries. */
  connect(server: Server, password: string, signal: AbortSignal): Promise<{ update(id: string, description: string, source: string): Promise<void>; create?(id: string, description: string, source: string): Promise<void> }>;
}
export interface ExportOptions {
  datasets?: DatasetPublisher;
  backupDirectory?: string;
  timeoutMs?: number;
  now?: () => number;
}
export interface ExportSelection { context: string; server: string; revision: string }
const publisher: DatasetPublisher = {
  ...datasetReader,
  async connect(server, password, signal) {
    const client = await datasetClient(serverUrl(server), server.companyId, server.username, password, { signal, maxBytes: CATALOG_LIMITS.responseBytes });
    return { update: (id, description, source) => client.update(id, description, source), create: (id, description, source) => client.add(id, description, source) };
  },
};
const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };
const xmlText = (value: string) => Buffer.from(value).toString('utf8') === value && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufffe\uffff]/.test(value);
const digest = (source: string) => createHash('sha256').update(source).digest('hex');
const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
function schema(body: unknown, key: string): string {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !Object.hasOwn(body, key) || typeof (body as Record<string, unknown>)[key] !== 'string') return fail(400, 'Campos de exportação inválidos.');
  return (body as Record<string, string>)[key]!;
}
function prepareInput(body: unknown): { path: string; description?: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Campos de exportação inválidos.');
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some((key) => !['path', 'description'].includes(key)) || typeof input.path !== 'string' || !input.path) return fail(400, 'Campos de exportação inválidos.');
  if (input.description !== undefined && (typeof input.description !== 'string' || input.description.length > 4096 || !xmlText(input.description))) return fail(400, 'Descrição de criação inválida.');
  return { path: input.path, ...(input.description === undefined ? {} : { description: input.description }) };
}
type Project = ReturnType<typeof openProject>;
type Receipt = { operation: string; id: string; path: string; project: string; server: { name: string; url: string; username: string }; action: 'create' | 'update'; state: 'executing' | 'verified' | 'failed' | 'uncertain'; message: string; backup?: string };

/** One frozen plan and one receipt per process. Uncertain writes poison further exports across project changes. */
export function datasetExports(settings: ReturnType<typeof serverSettings>, options: ExportOptions = {}) {
  const remote = options.datasets ?? publisher, now = options.now ?? Date.now, closing = new AbortController();
  let busy = false, uncertain = false;
  type Plan = { operation: string; project: Project; selection: ExportSelection; id: string; path: string; local: string; revision: string; action: 'create' | 'update'; source: string; description: string; expiresAt: number; target: Receipt['server'] };
  let plan: Plan | undefined, receipt: Receipt | undefined;
  function local(project: Project, path: string) {
    const id = /^datasets\/(?:[^/]+\/)*([A-Za-z_][A-Za-z0-9_.-]{0,127})\.js$/.exec(path)?.[1];
    if (!id || !datasetIdentifier(id)) return fail(400, 'Selecione um arquivo JavaScript de dataset no projeto.');
    const file = project.datasetFile(id);
    if (file.path !== path || file.local === null || file.revision === null || digest(file.local) !== file.revision) return fail(409, 'Arquivo local ausente, movido ou sem representação exata. Reabra o dataset.');
    if (!xmlText(file.local)) return fail(422, 'A fonte contém caracteres que não podem ser preservados no envio SOAP. Nenhum envio foi realizado.');
    return { id, path, source: file.local, revision: file.revision };
  }
  function source(data: DatasetNoServidor) {
    if (!data || data.tipo !== 'CUSTOM' || typeof data.impl !== 'string' || typeof data.description !== 'string' || data.description.length > 4096) return fail(422, 'O servidor não confirmou fonte CUSTOM e descrição completas. Nada será criado ou sobrescrito.');
    if (Buffer.byteLength(data.impl) > PROJECT_LIMITS.fileBytes) return fail(413, 'Fonte remota acima de 512 KiB. Não foi truncada.');
    if (!xmlText(data.impl) || !xmlText(data.description)) return fail(422, 'Fonte ou descrição remotas não podem ser preservadas como texto UTF-8 no SOAP.');
    return { source: data.impl, description: data.description };
  }
  async function request<T>(operation: () => Promise<T>, signal: AbortSignal) {
    let abort!: () => void;
    const interruption = new Promise<never>((_resolve, reject) => { abort = () => reject(new Error('interrupted')); signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort(); });
    try { return await Promise.race([operation(), interruption]); }
    catch { return fail(signal.aborted ? 504 : 502, 'Não foi possível concluir a comunicação com o Fluig. Confira conexão, credenciais e permissões.'); }
    finally { signal.removeEventListener('abort', abort); }
  }
  async function run<T>(work: (signal: AbortSignal) => Promise<T>) {
    if (closing.signal.aborted) return fail(503, 'A sessão está encerrando.');
    if (busy) return fail(409, 'Há uma exportação ou preparação em andamento. Consulte o resultado.');
    if (uncertain) return fail(503, 'A exportação anterior tem resultado incerto. Confira o destino antes de reiniciar esta sessão; não há reenvio automático.');
    busy = true;
    const controller = new AbortController(), signal = AbortSignal.any([closing.signal, controller.signal]);
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 30_000);
    try { return await work(signal); } finally { clearTimeout(timer); controller.abort(); busy = false; }
  }
  async function catalog(access: ReturnType<typeof settings.access>, signal: AbortSignal): Promise<string[]> {
    const ids = await request(() => remote.list(access.server, access.password, signal), signal);
    if (!Array.isArray(ids) || ids.length > CATALOG_LIMITS.items || ids.some((item) => typeof item !== 'string' || !item || item.length > 256 || /[\x00-\x1f\x7f]/.test(item)) || new Set(ids).size !== ids.length) return fail(502, 'Catálogo CUSTOM inválido ou incompleto. Exportação recusada.');
    return ids;
  }
  function backup(snapshot: Plan) {
    const directory = resolve(options.backupDirectory ?? join(pastaBackups(), 'web-datasets'));
    function directories(path: string) {
      const parent = dirname(path); if (parent !== path) directories(parent);
      try { const info = lstatSync(path); if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; mkdirSync(path, { mode: 0o700 }); }
    }
    try {
      directories(directory);
      const identity = lstatSync(directory), path = join(directory, `${snapshot.id}.${randomBytes(16).toString('hex')}.json`);
      if (process.getuid && (identity.uid !== process.getuid() || (identity.mode & 0o077) !== 0)) throw new Error();
      const fd = openSync(path, 'wx', 0o600);
      try {
        directories(directory);
        const after = lstatSync(directory); if (identity.dev !== after.dev || identity.ino !== after.ino) throw new Error();
        writeFileSync(fd, JSON.stringify({ dataset: snapshot.id, server: snapshot.target, source: snapshot.source, description: snapshot.description, localHash: digest(snapshot.local), createdAt: now() }) + '\n');
        fsyncSync(fd);
      } finally { closeSync(fd); }
      directories(directory);
      const after = lstatSync(directory);
      if (identity.dev !== after.dev || identity.ino !== after.ino || (process.getuid && (after.uid !== process.getuid() || (after.mode & 0o077) !== 0))) throw new Error();
      return path;
    } catch { return fail(500, 'Não foi possível guardar a cópia privada do código remoto. Nenhum envio foi realizado.'); }
  }
  return {
    prepare(project: Project, selection: ExportSelection, body: unknown) {
      return run(async (signal) => {
        const input = prepareInput(body), path = input.path; plan = undefined;
        const file = local(project, path), destination = settings.destination(selection.server, selection.revision);
        const target = { name: selection.server, url: serverUrl(destination.server), username: destination.server.username };
        if (destination.server.prod) {
          const command = `cd ${quote(project.root)} && fluigctl push dataset ${quote(path)} --server ${quote(selection.server)}`;
          return { blocked: true as const, message: 'Produção: publique pessoalmente pelo terminal. A web não publica neste destino.', server: target, dryRunCommand: command + ' --dry-run', command };
        }
        const access = settings.access(selection.server, selection.revision);
        const ids = await catalog(access, signal);
        const exists = ids.includes(file.id);
        const before = exists ? source(await request(() => remote.load(access.server, access.password, file.id, signal), signal)) : { source: '', description: input.description?.trim() || file.id };
        access.validate();
        if (local(project, path).revision !== file.revision) return fail(409, 'O arquivo mudou durante a preparação. Prepare novamente.');
        const operation = randomBytes(16).toString('hex'), expiresAt = now() + 5 * 60_000;
        const action: 'create' | 'update' = exists ? 'update' : 'create';
        plan = { operation, project, selection: { ...selection }, id: file.id, path, local: file.source, revision: file.revision, action, ...before, expiresAt, target };
        return { blocked: false as const, operation, id: file.id, path, project: project.root, server: target, action, local: file.source, remote: before.source, description: before.description, equal: exists && file.source === before.source, expiresAt };
      });
    },
    execute(project: Project, selection: ExportSelection, body: unknown) {
      return run(async (signal) => {
        const operation = schema(body, 'operation'), snapshot = plan;
        if (!snapshot || operation !== snapshot.operation || snapshot.project !== project || snapshot.selection.context !== selection.context || snapshot.selection.server !== selection.server || snapshot.selection.revision !== selection.revision || snapshot.expiresAt <= now()) return fail(409, 'Preparação ausente, usada, expirada ou de outro contexto. Prepare novamente, sem repetir o envio anterior.');
        plan = undefined; // Consume before the first await; repeated POSTs cannot dispatch twice.
        receipt = { operation, id: snapshot.id, path: snapshot.path, project: project.root, server: { ...snapshot.target }, action: snapshot.action, state: 'executing', message: 'Revalidando a preparação e exportando para o destino confirmado…' };
        const result = receipt;
        let dispatched = false;
        const validate = () => {
          if (signal.aborted) return fail(504, 'A operação excedeu o prazo antes do envio.');
          if (snapshot.expiresAt <= now()) return fail(409, 'A preparação expirou. Prepare novamente.');
          const destination = settings.destination(selection.server, selection.revision);
          if (destination.server.prod) return fail(403, 'Produção só pode ser publicada pelo terminal.');
          if (local(project, snapshot.path).revision !== snapshot.revision) return fail(409, 'O arquivo local mudou. Nenhum envio foi realizado.');
        };
        try {
          validate();
          const access = settings.access(selection.server, selection.revision);
          // Connect before the last source check: slow WSDL setup must not widen the overwrite window.
          const writer = snapshot.action === 'update' && snapshot.local === snapshot.source ? null : await request(() => remote.connect(access.server, access.password, signal), signal);
          validate();
          const ids = await catalog(access, signal);
          if (snapshot.action === 'create') {
            if (ids.includes(snapshot.id)) return fail(409, 'O dataset passou a existir no servidor. Nada foi enviado; prepare novamente.');
            validate();
            if (!writer?.create) return fail(502, 'Não foi possível preparar a criação do dataset.');
            dispatched = true;
            await request(() => writer.create!(snapshot.id, snapshot.description, snapshot.local), signal);
            const after = source(await request(() => remote.load(access.server, access.password, snapshot.id, signal), signal));
            if (after.source !== snapshot.local || after.description !== snapshot.description) throw new Error('verification failed');
            result.state = 'verified'; result.message = 'Dataset criado e conferido pelo código e descrição retornados pelo servidor. Nenhum dataset foi executado.';
          } else {
            if (!ids.includes(snapshot.id)) return fail(409, 'O dataset não existe mais no servidor. Nada foi enviado; prepare novamente.');
            const current = source(await request(() => remote.load(access.server, access.password, snapshot.id, signal), signal));
            if (current.source !== snapshot.source || current.description !== snapshot.description) return fail(409, 'Fonte ou descrição remotas mudaram. Nada foi enviado; prepare e revise novamente.');
            validate();
            if (snapshot.local === snapshot.source) { result.state = 'verified'; result.message = 'O servidor já contém exatamente o código local. Nenhum envio foi necessário.'; return { ...result }; }
            result.backup = backup(snapshot);
            validate();
            if (!writer) return fail(502, 'Não foi possível preparar o envio.');
            dispatched = true;
            await request(() => writer.update(snapshot.id, snapshot.description, snapshot.local), signal);
            const after = source(await request(() => remote.load(access.server, access.password, snapshot.id, signal), signal));
            if (after.source !== snapshot.local || after.description !== snapshot.description) throw new Error('verification failed');
            result.state = 'verified'; result.message = 'Dataset exportado e conferido pelo código e descrição retornados pelo servidor. Nenhum dataset foi executado.';
          }
        } catch (error) {
          if (dispatched) {
            uncertain = true; result.state = 'uncertain'; result.message = 'O envio pode ter sido aplicado, mas não foi possível confirmar o resultado. Não reenvie: confira o servidor antes de reiniciar a sessão. Novas exportações estão bloqueadas.';
          } else {
            result.state = 'failed';
            const reason = error instanceof ProjectError ? error.message : 'Não foi possível revalidar a preparação.';
            result.message = reason.includes('Nenhum envio') ? reason : `${reason} Nenhum envio foi realizado.`;
          }
        }
        return { ...result };
      });
    },
    discard(body: unknown) {
      const operation = schema(body, 'operation');
      if (!/^[a-f0-9]{32}$/.test(operation)) return fail(400, 'Identificador de operação inválido.');
      if (plan?.operation === operation) plan = undefined;
      return { discarded: true }; // Never cancels or forgets a dispatched operation/receipt.
    },
    status(operation: string) {
      if (!/^[a-f0-9]{32}$/.test(operation)) return fail(400, 'Identificador de operação inválido.');
      if (receipt?.operation === operation) return { ...receipt, server: { ...receipt.server } };
      if (plan?.operation === operation) {
        if (plan.expiresAt <= now()) return { operation, state: 'failed' as const, message: 'Preparação expirada sem início do envio. Prepare novamente.' };
        return { operation, state: 'prepared' as const, message: 'Preparação existente, sem confirmação de início do envio. Não reenvie automaticamente.' };
      }
      return fail(409, 'Operação não encontrada nesta sessão. Confira o servidor antes de preparar um novo envio.');
    },
    close() { plan = undefined; closing.abort(); },
  };
}
