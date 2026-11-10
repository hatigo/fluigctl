import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { serverUrl, type Server } from '../config.js';
import { listarWidgets } from '../commands/pull.js';
import { pushWcm, type OpcoesPushWcm, type ResultadoPushWcm } from '../commands/push-wcm.js';
import { lerWcm, type TipoWcm } from '../push/wcm-source.js';
import { ProjectError, type openProject } from './project.js';
import type { serverSettings } from './servers.js';

export interface WcmSelection { context: string; server: string; revision: string }
export interface WcmOptions {
  publish?: (options: OpcoesPushWcm) => Promise<ResultadoPushWcm>;
  /** Códigos das widgets instaladas (padrão: lista pela widget auxiliar do Fluiggers). */
  installed?: (server: Server, password: string) => Promise<string[]>;
  timeoutMs?: number;
  now?: () => number;
}
type Project = ReturnType<typeof openProject>;
type Target = { name: string; url: string; username: string };
type Receipt = { operation: string; type: TipoWcm; id: string; path: string; project: string; server: Target; state: 'executing' | 'verified' | 'failed' | 'uncertain'; message: string };
type Plan = { operation: string; project: Project; selection: WcmSelection; path: string; folder: string; type: TipoWcm; id: string; fingerprint: string; target: Target; expiresAt: number; entries: number; bytes: number; aviso?: string };

const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
function schema(body: unknown, key: string): string {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !Object.hasOwn(body, key) || typeof (body as Record<string, unknown>)[key] !== 'string') return fail(400, 'Campos de publicação inválidos.');
  return (body as Record<string, string>)[key]!;
}
const command = (root: string, path: string, type: TipoWcm, server: string) => `cd ${quote(root)} && fluigctl push ${type} ${quote(path)} --server ${quote(server)}`;
const clean = (root: string, error: unknown) => String(error instanceof Error ? error.message : error).replaceAll(root, '<projeto>');

/** Widget/layout publication. The folder is validated and hashed before and after the review. */
export function wcmExports(settings: ReturnType<typeof serverSettings>, options: WcmOptions = {}) {
  const publish = options.publish ?? pushWcm, now = options.now ?? Date.now, closing = new AbortController();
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
    if (uncertain) return fail(503, 'A publicação anterior tem resultado incerto. Confira a aplicação no Fluig antes de reiniciar esta sessão; não há reenvio automático.');
    busy = true;
    const controller = new AbortController(), signal = AbortSignal.any([closing.signal, controller.signal]);
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 60_000);
    try { return await work(signal); } finally { clearTimeout(timer); controller.abort(); busy = false; }
  }
  /**
   * Criar ou atualizar: o upload é o mesmo, mas a revisão precisa dizer qual dos
   * dois acontece. Só widgets são listáveis (pela auxiliar do Fluiggers); sem
   * ela, ou num layout, a ação fica "não conferida" em vez de um palpite.
   */
  async function action(server: Server, password: string, type: TipoWcm, code: string, signal: AbortSignal): Promise<'create' | 'update' | 'unknown'> {
    if (type !== 'widget') return 'unknown';
    try {
      const codes = await request(async () => options.installed ? options.installed(server, password) : (await listarWidgets({ server, senha: password })).map((w) => w.code), signal);
      return codes.includes(code) ? 'update' : 'create';
    } catch { return 'unknown'; }
  }
  function source(project: Project, path: string) {
    const match = /^wcm\/(widget|layout)\/[^/]+$/.exec(path);
    if (!match) return fail(400, 'Selecione uma pasta wcm/widget/<nome> ou wcm/layout/<nome>.');
    try { project.tree(path); } catch { return fail(409, 'A pasta da aplicação não está disponível no projeto. Atualize a árvore.'); }
    return { folder: join(project.root, path), type: match[1] as TipoWcm };
  }
  async function fingerprint(project: Project, path: string) {
    const { folder, type } = source(project, path);
    try {
      const source = await lerWcm(folder, type);
      const bytes = source.entradas.reduce((total, entry) => total + entry.dados.length, 0);
      if (source.entradas.length > 2000 || bytes > 20 * 1024 * 1024) return fail(413, 'A aplicação tem arquivos demais ou passa de 20 MiB. Nada foi publicado.');
      return { type, code: source.codigo, name: source.nome, hash: digest(JSON.stringify({ type: source.tipo, code: source.codigo, entries: source.entradas.map((entry) => [entry.nome, digest(entry.dados)]) })), entries: source.entradas.length, bytes };
    } catch (error) {
      if (error instanceof ProjectError) throw error;
      return fail(422, `Não foi possível ler a aplicação WCM: ${clean(project.root, error)}`);
    }
  }
  return {
    prepare(project: Project, selection: WcmSelection, body: unknown) {
      return run(async (signal) => {
        const path = schema(body, 'path'), local = await fingerprint(project, path); plan = undefined;
        const destination = settings.destination(selection.server, selection.revision);
        const target = { name: selection.server, url: serverUrl(destination.server), username: destination.server.username };
        if (destination.server.prod) {
          const cmd = command(project.root, path, local.type, selection.server);
          return { blocked: true as const, type: local.type, id: local.code, path, project: project.root, server: target, dryRunCommand: cmd + ' --dry-run', command: cmd, message: 'Produção: publique pessoalmente pelo terminal. A web não publica neste destino.' };
        }
        let preview: ResultadoPushWcm;
        try {
          preview = await request(() => publish({ server: destination.server, senha: '', pasta: join(project.root, path), tipo: local.type, dryRun: true, prompt: async () => { throw new Error('produção'); } }), signal);
        } catch (error) {
          if (error instanceof ProjectError) throw error;
          return fail(422, `A preparação da aplicação WCM foi recusada: ${clean(project.root, error)}`);
        }
        if (preview.codigo !== local.code || preview.tipo !== local.type) return fail(409, 'A aplicação mudou durante a preparação. Prepare novamente.');
        const access = settings.access(selection.server, selection.revision);
        const kind = await action(access.server, access.password, local.type, local.code, signal);
        const after = await fingerprint(project, path);
        if (after.hash !== local.hash) return fail(409, 'A pasta da aplicação mudou durante a preparação. Prepare novamente.');
        const operation = randomBytes(16).toString('hex'), expiresAt = now() + 5 * 60_000;
        plan = { operation, project, selection: { ...selection }, path, folder: join(project.root, path), type: local.type, id: local.code, fingerprint: local.hash, target, expiresAt, entries: preview.entradas, bytes: preview.bytes, ...(preview.aviso ? { aviso: preview.aviso } : {}) };
        return { blocked: false as const, operation, type: local.type, id: local.code, path, project: project.root, server: target, action: kind, codigo: local.code, entradas: preview.entradas, bytes: preview.bytes, aviso: preview.aviso, expiresAt };
      });
    },
    execute(project: Project, selection: WcmSelection, body: unknown) {
      return run(async (signal) => {
        const operation = schema(body, 'operation'), snapshot = plan;
        if (!snapshot || operation !== snapshot.operation || snapshot.project !== project || snapshot.selection.context !== selection.context || snapshot.selection.server !== selection.server || snapshot.selection.revision !== selection.revision || snapshot.expiresAt <= now()) return fail(409, 'Preparação ausente, usada, expirada ou de outro contexto. Prepare novamente, sem repetir o envio anterior.');
        plan = undefined;
        receipt = { operation, type: snapshot.type, id: snapshot.id, path: snapshot.path, project: project.root, server: { ...snapshot.target }, state: 'executing', message: 'Revalidando e enviando a aplicação WCM…' };
        const result = receipt;
        let dispatched = false;
        const validate = () => {
          if (signal.aborted) return fail(504, 'A operação excedeu o prazo antes do envio.');
          if (snapshot.expiresAt <= now()) return fail(409, 'A preparação expirou. Prepare novamente.');
          const destination = settings.destination(selection.server, selection.revision);
          if (destination.server.prod) return fail(403, 'Produção só pode ser publicada pelo terminal.');
          source(project, snapshot.path);
        };
        try {
          validate();
          const local = await fingerprint(project, snapshot.path);
          if (local.hash !== snapshot.fingerprint || local.code !== snapshot.id) return fail(409, 'A pasta da aplicação mudou. Nenhum envio foi realizado.');
          const access = settings.access(selection.server, selection.revision);
          validate();
          dispatched = true;
          const published = await request(() => publish({ server: access.server, senha: access.password, pasta: snapshot.folder, tipo: snapshot.type, dryRun: false, prompt: async () => { throw new Error('produção'); } }), signal);
          if (published.codigo !== snapshot.id || published.tipo !== snapshot.type) throw new Error('verification failed');
          result.state = 'verified'; result.message = 'WAR aceito pelo servidor. A instalação/atualização da aplicação acontece em segundo plano no Fluig; não há backup privado local desta publicação.';
        } catch (error) {
          if (dispatched) {
            uncertain = true; result.state = 'uncertain'; result.message = 'O envio pode ter sido aceito, mas não foi possível confirmar o resultado. Não reenvie: confira a aplicação no Fluig antes de reiniciar a sessão. Novas publicações WCM estão bloqueadas.';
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
      return fail(409, 'Operação não encontrada nesta sessão. Confira a aplicação no Fluig antes de preparar uma nova publicação.');
    },
    close() { plan = undefined; closing.abort(); },
  };
}
