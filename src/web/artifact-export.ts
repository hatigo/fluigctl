import { createHash, randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pastaBackups } from '../commands/push-dataset.js';
import { serverUrl, type Server } from '../config.js';
import { comEvento, globalEventClient, type GlobalEventClient } from '../fluig/global-event-service.js';
import { mecanismoAtualizado, mechanismClient, type MechanismClient } from '../fluig/mechanism-service.js';
import { PROJECT_LIMITS, ProjectError, type openProject } from './project.js';
import type { serverSettings } from './servers.js';

export type ArtifactType = 'event' | 'mechanism';
export interface ArtifactSelection { context: string; server: string; revision: string }
export interface ArtifactOptions {
  eventClient?: (server: Server, password: string) => Promise<GlobalEventClient>;
  mechanismClient?: (server: Server, password: string) => Promise<MechanismClient>;
  backupDirectory?: string;
  timeoutMs?: number;
  now?: () => number;
}

type Project = ReturnType<typeof openProject>;
type Target = { name: string; url: string; username: string };
type Receipt = { operation: string; type: ArtifactType; id: string; path: string; project: string; server: Target; state: 'executing' | 'verified' | 'failed' | 'uncertain'; message: string; backup?: string };
type Plan = { operation: string; project: Project; selection: ArtifactSelection; type: ArtifactType; id: string; path: string; local: string; revision: string; remote: string | null; action: 'create' | 'update'; target: Target; expiresAt: number };

const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const normal = (value: string) => value.replace(/\r\n/g, '\n');
const text = (value: string) => Buffer.from(value).toString('utf8') === value && !/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(value);
const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";

function kind(path: string): { type: ArtifactType; id: string } | null {
  const event = /^events\/([^/]+)\.js$/.exec(path);
  if (event) return { type: 'event', id: event[1]! };
  const mechanism = /^mechanisms\/([^/]+)\.js$/.exec(path);
  if (mechanism) return { type: 'mechanism', id: mechanism[1]! };
  return null;
}
function schema(body: unknown, key: string): string {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !Object.hasOwn(body, key) || typeof (body as Record<string, unknown>)[key] !== 'string') return fail(400, 'Campos de publicação inválidos.');
  return (body as Record<string, string>)[key]!;
}
function command(root: string, type: ArtifactType, path: string, server: string): string {
  return `cd ${quote(root)} && fluigctl push ${type} ${quote(path)} --server ${quote(server)}`;
}

/** One frozen artifact plan and one receipt. Event/mechanism code is compared before writing. */
export function artifactExports(settings: ReturnType<typeof serverSettings>, options: ArtifactOptions = {}) {
  const now = options.now ?? Date.now, closing = new AbortController();
  let busy = false, uncertain = false, plan: Plan | undefined, receipt: Receipt | undefined;

  async function request<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
    let abort!: () => void;
    const interruption = new Promise<never>((_resolve, reject) => { abort = () => reject(new Error('interrupted')); signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort(); });
    try { return await Promise.race([work(), interruption]); }
    catch { return fail(signal.aborted ? 504 : 502, 'Não foi possível concluir a comunicação com o Fluig. Confira conexão, credenciais e permissões.'); }
    finally { signal.removeEventListener('abort', abort); }
  }
  async function run<T>(work: (signal: AbortSignal) => Promise<T>) {
    if (closing.signal.aborted) return fail(503, 'A sessão está encerrando.');
    if (busy) return fail(409, 'Há uma publicação ou preparação em andamento. Consulte o resultado.');
    if (uncertain) return fail(503, 'A publicação anterior tem resultado incerto. Confira o destino antes de reiniciar esta sessão; não há reenvio automático.');
    busy = true;
    const controller = new AbortController(), signal = AbortSignal.any([closing.signal, controller.signal]);
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 30_000);
    try { return await work(signal); } finally { clearTimeout(timer); controller.abort(); busy = false; }
  }
  async function eventClient(access: ReturnType<typeof settings.access>, signal: AbortSignal): Promise<GlobalEventClient> {
    if (options.eventClient) return request(() => options.eventClient!(access.server, access.password), signal);
    return request(() => globalEventClient(serverUrl(access.server), access.server.companyId, access.server.username, access.password), signal);
  }
  async function mechanismClientFor(access: ReturnType<typeof settings.access>, signal: AbortSignal): Promise<MechanismClient> {
    if (options.mechanismClient) return request(() => options.mechanismClient!(access.server, access.password), signal);
    return request(() => mechanismClient(serverUrl(access.server), access.server.companyId, access.server.username, access.password), signal);
  }
  function backup(snapshot: Plan) {
    if (snapshot.remote === null) return undefined;
    const directory = resolve(options.backupDirectory ?? join(pastaBackups(), 'web-artifacts'));
    const directories = (path: string): void => {
      const parent = dirname(path); if (parent !== path) directories(parent);
      try { const info = lstatSync(path); if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; mkdirSync(path, { mode: 0o700 }); }
    };
    try {
      directories(directory);
      const identity = lstatSync(directory);
      if (process.getuid && (identity.uid !== process.getuid() || (identity.mode & 0o077) !== 0)) throw new Error();
      const file = join(directory, `${snapshot.type}.${snapshot.id}.${randomBytes(16).toString('hex')}.json`);
      const fd = openSync(file, 'wx', 0o600);
      try {
        writeFileSync(fd, JSON.stringify({ type: snapshot.type, id: snapshot.id, path: snapshot.path, project: snapshot.project.root, server: snapshot.target, code: snapshot.remote, createdAt: now() }) + '\n');
        fsyncSync(fd);
      } finally { closeSync(fd); }
      return file;
    } catch { return fail(500, 'Não foi possível guardar a cópia privada do artefato remoto. Nenhum envio foi realizado.'); }
  }
  function local(project: Project, path: string) {
    const parsed = kind(path);
    if (!parsed) return fail(400, 'Selecione um evento global em events/<id>.js ou um mecanismo em mechanisms/<id>.js.');
    const file = project.file(path);
    if (file.kind !== 'text' || file.revision === null) return fail(409, 'O artefato local não é texto UTF-8 legível. Nada foi publicado.');
    if (Buffer.byteLength(file.content) > PROJECT_LIMITS.fileBytes) return fail(413, 'Artefato local acima de 512 KiB. Nada foi publicado.');
    if (!text(file.content)) return fail(422, 'O artefato contém caracteres que não podem ser preservados no envio. Nada foi publicado.');
    if (digest(file.content) !== file.revision) return fail(409, 'O artefato mudou durante a leitura. Reabra o arquivo.');
    return { ...parsed, path, source: file.content, revision: file.revision };
  }
  return {
    prepare(project: Project, selection: ArtifactSelection, body: unknown) {
      return run(async (signal) => {
        const path = schema(body, 'path'), file = local(project, path); plan = undefined;
        const destination = settings.destination(selection.server, selection.revision);
        const target = { name: selection.server, url: serverUrl(destination.server), username: destination.server.username };
        if (destination.server.prod) {
          const cmd = command(project.root, file.type, path, selection.server);
          return { blocked: true as const, type: file.type, id: file.id, path, project: project.root, server: target, dryRunCommand: cmd + ' --dry-run', command: cmd, message: 'Produção: publique pessoalmente pelo terminal. A web não publica neste destino.' };
        }
        const access = settings.access(selection.server, selection.revision);
        let current: string | null = null, action: 'create' | 'update' = 'create';
        if (file.type === 'event') {
          const client = await eventClient(access, signal);
          const list = await request(() => client.listar(), signal);
          const found = list.find((item) => item.eventId === file.id);
          current = found?.codigo ?? null;
          action = found ? 'update' : 'create';
        } else {
          const client = await mechanismClientFor(access, signal);
          const list = await request(() => client.listar(), signal);
          const found = list.find((item) => item.mecanismoId === file.id);
          if (!found) return fail(409, 'Este mecanismo não existe no destino. Criação de mecanismo não está disponível pela web; use o terminal com --create.');
          current = found.codigo;
          action = 'update';
        }
        access.validate();
        if (local(project, path).revision !== file.revision) return fail(409, 'O artefato mudou durante a preparação. Prepare novamente.');
        const operation = randomBytes(16).toString('hex'), expiresAt = now() + 5 * 60_000;
        plan = { operation, project, selection: { ...selection }, type: file.type, id: file.id, path, local: file.source, revision: file.revision, remote: current, action, target, expiresAt };
        return { blocked: false as const, operation, type: file.type, id: file.id, path, project: project.root, server: target, action, equal: current !== null && normal(current) === normal(file.source), bytes: Buffer.byteLength(file.source), expiresAt };
      });
    },
    execute(project: Project, selection: ArtifactSelection, body: unknown) {
      return run(async (signal) => {
        const operation = schema(body, 'operation'), snapshot = plan;
        if (!snapshot || operation !== snapshot.operation || snapshot.project !== project || snapshot.selection.context !== selection.context || snapshot.selection.server !== selection.server || snapshot.selection.revision !== selection.revision || snapshot.expiresAt <= now()) return fail(409, 'Preparação ausente, usada, expirada ou de outro contexto. Prepare novamente, sem repetir o envio anterior.');
        plan = undefined;
        receipt = { operation, type: snapshot.type, id: snapshot.id, path: snapshot.path, project: project.root, server: { ...snapshot.target }, state: 'executing', message: 'Revalidando e publicando o artefato…' };
        const result = receipt;
        let dispatched = false;
        const validate = () => {
          if (signal.aborted) return fail(504, 'A operação excedeu o prazo antes do envio.');
          if (snapshot.expiresAt <= now()) return fail(409, 'A preparação expirou. Prepare novamente.');
          const destination = settings.destination(selection.server, selection.revision);
          if (destination.server.prod) return fail(403, 'Produção só pode ser publicada pelo terminal.');
          const current = local(project, snapshot.path);
          if (current.revision !== snapshot.revision || current.source !== snapshot.local) return fail(409, 'O artefato local mudou. Nenhum envio foi realizado.');
        };
        try {
          validate();
          const access = settings.access(selection.server, selection.revision);
          let current: string | null = null;
          if (snapshot.type === 'event') {
            const client = await eventClient(access, signal);
            const list = await request(() => client.listar(), signal);
            current = list.find((item) => item.eventId === snapshot.id)?.codigo ?? null;
            if (current !== snapshot.remote) return fail(409, 'O evento remoto mudou desde a revisão. Nada foi enviado; prepare novamente.');
            if (current !== null && normal(current) === normal(snapshot.local)) {
              result.state = 'verified'; result.message = 'O servidor já contém exatamente o código local. Nenhum envio foi necessário.'; return { ...result };
            }
            const backupPath = backup(snapshot);
            if (backupPath) result.backup = backupPath;
            validate();
            const { lista } = comEvento(list, { eventId: snapshot.id, codigo: snapshot.local });
            dispatched = true;
            await request(() => client.gravar(lista), signal);
            const after = await request(() => client.listar(), signal);
            if (normal(after.find((item) => item.eventId === snapshot.id)?.codigo ?? '') !== normal(snapshot.local)) throw new Error('verification failed');
            result.state = 'verified'; result.message = 'Evento global publicado e conferido pelo código retornado pelo servidor.';
          } else {
            const client = await mechanismClientFor(access, signal);
            const list = await request(() => client.listar(), signal);
            const found = list.find((item) => item.mecanismoId === snapshot.id);
            current = found?.codigo ?? null;
            if (!found || current !== snapshot.remote) return fail(409, 'O mecanismo remoto mudou desde a revisão. Nada foi enviado; prepare novamente.');
            if (normal(found.codigo) === normal(snapshot.local)) {
              result.state = 'verified'; result.message = 'O servidor já contém exatamente o código local. Nenhum envio foi necessário.'; return { ...result };
            }
            const backupPath = backup(snapshot);
            if (backupPath) result.backup = backupPath;
            validate();
            dispatched = true;
            await request(() => client.atualizar(mecanismoAtualizado(found, { codigo: snapshot.local })), signal);
            const after = await request(() => client.listar(), signal);
            if (normal(after.find((item) => item.mecanismoId === snapshot.id)?.codigo ?? '') !== normal(snapshot.local)) throw new Error('verification failed');
            result.state = 'verified'; result.message = 'Mecanismo publicado e conferido pelo código retornado pelo servidor.';
          }
        } catch (error) {
          if (dispatched) {
            uncertain = true; result.state = 'uncertain'; result.message = 'O envio pode ter sido aplicado, mas não foi possível confirmar o resultado. Não reenvie: confira o servidor antes de reiniciar a sessão. Novas publicações de artefatos estão bloqueadas.';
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
      return { discarded: true };
    },
    status(operation: string) {
      if (!/^[a-f0-9]{32}$/.test(operation)) return fail(400, 'Identificador de operação inválido.');
      if (receipt?.operation === operation) return { ...receipt, server: { ...receipt.server } };
      if (plan?.operation === operation) {
        if (plan.expiresAt <= now()) return { operation, state: 'failed' as const, message: 'Preparação expirada sem início do envio. Prepare novamente.' };
        return { operation, type: plan.type, id: plan.id, path: plan.path, project: plan.project.root, server: { ...plan.target }, state: 'prepared' as const, message: 'Preparação existente, sem confirmação de início do envio. Não reenvie automaticamente.' };
      }
      return fail(409, 'Operação não encontrada nesta sessão. Confira o servidor antes de preparar uma nova publicação.');
    },
    close() { plan = undefined; closing.abort(); },
  };
}
