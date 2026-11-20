import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { serverUrl, type Server } from '../config.js';
import { pushForm, type OpcoesPushForm, type ResultadoPushForm } from '../commands/push-form.js';
import { readForm } from '../push/form-source.js';
import { ProjectError, type openProject } from './project.js';
import type { serverSettings } from './servers.js';

export interface FormSelection { context: string; server: string; revision: string }
export interface FormOptions {
  publish?: (options: OpcoesPushForm) => Promise<ResultadoPushForm>;
  timeoutMs?: number;
  now?: () => number;
}
type Project = ReturnType<typeof openProject>;
type Target = { name: string; url: string; username: string };
type Criacao = NonNullable<ResultadoPushForm['criacao']>;
type Receipt = { operation: string; type: 'form'; id: string; path: string; project: string; server: Target; action: 'create' | 'update'; state: 'executing' | 'verified' | 'failed' | 'uncertain'; message: string; documentId?: number };
type Plan = { operation: string; project: Project; selection: FormSelection; path: string; folder: string; id: string; fingerprint: string; action: 'create' | 'update'; documentId?: number; version?: '0' | '2'; camposNovos: string[]; avisos: string[]; criacao?: Criacao; target: Target; expiresAt: number; attachments: number; events: number };

const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
function schema(body: unknown, key: string): string {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !Object.hasOwn(body, key) || typeof (body as Record<string, unknown>)[key] !== 'string') return fail(400, 'Campos de publicação inválidos.');
  return (body as Record<string, string>)[key]!;
}
function prepareInput(body: unknown): { path: string; parentId?: number; datasetName?: string; persistenceType?: 'form' | 'list' } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Campos de publicação inválidos.');
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some((key) => !['path', 'parentId', 'datasetName', 'persistenceType'].includes(key)) || typeof input.path !== 'string' || !input.path) return fail(400, 'Campos de publicação inválidos.');
  if (input.parentId !== undefined && (!Number.isSafeInteger(input.parentId) || Number(input.parentId) < 1)) return fail(400, 'Pasta-mãe inválida.');
  if (input.datasetName !== undefined && (typeof input.datasetName !== 'string' || input.datasetName.length === 0 || input.datasetName.length > 128 || /[\x00-\x1f\x7f]/.test(input.datasetName))) return fail(400, 'Nome de dataset inválido.');
  if (input.persistenceType !== undefined && input.persistenceType !== 'form' && input.persistenceType !== 'list') return fail(400, 'Persistência inválida.');
  return { path: input.path, ...(input.parentId === undefined ? {} : { parentId: Number(input.parentId) }), ...(input.datasetName === undefined ? {} : { datasetName: input.datasetName as string }), ...(input.persistenceType === undefined ? {} : { persistenceType: input.persistenceType as 'form' | 'list' }) };
}
function command(root: string, path: string, server: string): string {
  return `cd ${quote(root)} && fluigctl push form ${quote(path)} --server ${quote(server)} --keep-version`;
}
const clean = (root: string, error: unknown) => String(error instanceof Error ? error.message : error).replaceAll(root, '<projeto>');
const REVIEW_LIMIT = 512 * 1024;
/** Text for the review only: UTF-8 when valid, otherwise Latin-1, saying which one was used. */
function decode(bytes: Buffer): { text: string; encoding: 'UTF-8' | 'Latin-1' } {
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'UTF-8' }; }
  catch { return { text: bytes.toString('latin1'), encoding: 'Latin-1' }; }
}
type Review = { file: string; events: string[]; limited: boolean; equal?: boolean; local?: string; remote?: string; localEncoding?: string; remoteEncoding?: string };
/** What an update will change in the main HTML, compared with the published version. Events are listed, not compared. */
function review(local: { main?: { name: string; bytes: Buffer }; events: string[] }, published: ResultadoPushForm['principalPublicado']): Review | undefined {
  if (!local.main || !published) return undefined;
  const base = { file: local.main.name, events: local.events };
  if (local.main.bytes.length > REVIEW_LIMIT || published.conteudo.length > REVIEW_LIMIT) return { ...base, limited: true };
  const a = decode(local.main.bytes), b = decode(published.conteudo);
  return { ...base, limited: false, equal: local.main.bytes.equals(published.conteudo), local: a.text, remote: b.text, localEncoding: a.encoding, remoteEncoding: b.encoding };
}

/** Create/update publication for a form folder. Creation uses the same defaults as the CLI. */
export function formExports(settings: ReturnType<typeof serverSettings>, options: FormOptions = {}) {
  const publish = options.publish ?? pushForm, now = options.now ?? Date.now, closing = new AbortController();
  let busy = false, uncertain = false, plan: Plan | undefined, receipt: Receipt | undefined;

  async function request<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
    let abort!: () => void;
    const interruption = new Promise<never>((_resolve, reject) => { abort = () => reject(new Error('interrupted')); signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort(); });
    try { return await Promise.race([work(), interruption]); }
    catch { return fail(signal.aborted ? 504 : 502, 'Não foi possível concluir a comunicação com o Fluig. Confira conexão, credenciais e permissões.'); }
    finally { signal.removeEventListener('abort', abort); }
  }
  async function requestRaw<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
    let abort!: () => void;
    const interruption = new Promise<never>((_resolve, reject) => { abort = () => reject(new Error('interrupted')); signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort(); });
    try { return await Promise.race([work(), interruption]); }
    catch (error) {
      if (signal.aborted) return fail(504, 'A operação excedeu o prazo antes do envio.');
      throw error;
    }
    finally { signal.removeEventListener('abort', abort); }
  }
  async function run<T>(work: (signal: AbortSignal) => Promise<T>) {
    if (closing.signal.aborted) return fail(503, 'A sessão está encerrando.');
    if (busy) return fail(409, 'Há uma publicação ou preparação em andamento. Consulte o resultado.');
    if (uncertain) return fail(503, 'A publicação anterior tem resultado incerto. Confira o destino antes de reiniciar esta sessão; não há reenvio automático.');
    busy = true;
    const controller = new AbortController(), signal = AbortSignal.any([closing.signal, controller.signal]);
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 60_000);
    try { return await work(signal); } finally { clearTimeout(timer); controller.abort(); busy = false; }
  }
  async function fingerprint(project: Project, folder: string) {
    try {
      const source = await readForm(folder);
      const main = source.anexos.find((a) => a.principal);
      return { hash: digest(JSON.stringify({ nome: source.nome, documentIdDaPasta: source.documentIdDaPasta, anexos: source.anexos, eventos: source.eventos })), attachments: source.anexos.length, events: source.eventos.length, name: source.nome, main: main ? { name: main.fileName, bytes: Buffer.from(main.filecontent, 'base64') } : undefined, eventNames: source.eventos.map((e) => e.eventId).sort() };
    } catch (error) {
      return fail(422, `Não foi possível ler a pasta do formulário: ${clean(project.root, error)}`);
    }
  }
  function source(project: Project, path: string) {
    if (!/^forms\/[^/]+$/.test(path)) return fail(400, 'Selecione uma pasta de formulário em forms/<nome>.');
    try { project.tree(path); } catch { return fail(409, 'A pasta do formulário não está disponível no projeto. Atualize a árvore.'); }
    return join(project.root, path);
  }
  return {
    prepare(project: Project, selection: FormSelection, body: unknown) {
      return run(async (signal) => {
        const input = prepareInput(body), path = input.path, folder = source(project, path); plan = undefined;
        const local = await fingerprint(project, folder);
        const destination = settings.destination(selection.server, selection.revision);
        const target = { name: selection.server, url: serverUrl(destination.server), username: destination.server.username };
        if (destination.server.prod) {
          const cmd = command(project.root, path, selection.server);
          return { blocked: true as const, type: 'form', id: local.name, path, project: project.root, server: target, dryRunCommand: cmd + ' --dry-run', command: cmd, message: 'Produção: publique pessoalmente pelo terminal. A web não publica neste destino.' };
        }
        const access = settings.access(selection.server, selection.revision);
        let result: ResultadoPushForm, action: 'create' | 'update' = 'update';
        try {
          result = await requestRaw(() => publish({ server: access.server, senha: access.password, pasta: folder, create: false, dryRun: true, prompt: async () => { throw new Error('produção'); } }), signal);
        } catch (error) {
          if (error instanceof ProjectError) throw error;
          if (!/não existe neste servidor/i.test(clean(project.root, error))) return fail(422, `A preparação do formulário foi recusada: ${clean(project.root, error)}`);
          action = 'create';
          try {
            result = await requestRaw(() => publish({ server: access.server, senha: access.password, pasta: folder, create: true, ...(input.parentId === undefined ? {} : { parentId: input.parentId }), ...(input.datasetName === undefined ? {} : { datasetName: input.datasetName }), ...(input.persistenceType === undefined ? {} : { persistenceType: input.persistenceType }), ...(input.persistenceType === 'form' ? { semTabela: true } : {}), dryRun: true, prompt: async () => { throw new Error('produção'); } }), signal);
          } catch (createError) {
            if (createError instanceof ProjectError) throw createError;
            return fail(422, `A criação do formulário foi recusada: ${clean(project.root, createError)}`);
          }
        }
        access.validate();
        if (action === 'update' && (input.parentId !== undefined || input.datasetName !== undefined || input.persistenceType !== undefined)) return fail(400, 'Opções de criação só valem para um formulário novo.');
        if (action === 'update' && (result.acao !== 'update' || result.documentId === undefined || result.camposNovos === undefined)) return fail(409, 'Não foi possível comparar os campos do formulário publicado. Use o terminal com --new-version para revisar o alvo.');
        if (action === 'create' && (result.acao !== 'create' || !result.criacao)) return fail(409, 'A criação do formulário não foi confirmada pelo servidor. Nada foi publicado.');
        const after = await fingerprint(project, folder);
        if (after.hash !== local.hash) return fail(409, 'A pasta do formulário mudou durante a preparação. Prepare novamente.');
        const version: '0' | '2' | undefined = action === 'update' ? (result.camposNovos!.length ? '2' : '0') : undefined;
        const operation = randomBytes(16).toString('hex'), expiresAt = now() + 5 * 60_000;
        plan = { operation, project, selection: { ...selection }, path, folder, id: local.name, fingerprint: local.hash, action, ...(result.documentId === undefined ? {} : { documentId: result.documentId }), ...(version === undefined ? {} : { version }), camposNovos: result.camposNovos ?? [], avisos: result.avisos, ...(result.criacao ? { criacao: result.criacao } : {}), target, expiresAt, attachments: local.attachments, events: local.events };
        const changes = action === 'update' ? review({ ...(local.main ? { main: local.main } : {}), events: local.eventNames }, result.principalPublicado) : undefined;
        return { blocked: false as const, operation, type: 'form', id: local.name, path, project: project.root, server: target, action, ...(result.documentId === undefined ? {} : { documentId: result.documentId }), ...(version === undefined ? {} : { version }), camposNovos: result.camposNovos ?? [], avisos: result.avisos, ...(result.criacao ? { criacao: result.criacao } : {}), attachments: local.attachments, events: local.events, ...(changes ? { review: changes } : {}), expiresAt };
      });
    },
    execute(project: Project, selection: FormSelection, body: unknown) {
      return run(async (signal) => {
        const operation = schema(body, 'operation'), snapshot = plan;
        if (!snapshot || operation !== snapshot.operation || snapshot.project !== project || snapshot.selection.context !== selection.context || snapshot.selection.server !== selection.server || snapshot.selection.revision !== selection.revision || snapshot.expiresAt <= now()) return fail(409, 'Preparação ausente, usada, expirada ou de outro contexto. Prepare novamente, sem repetir o envio anterior.');
        plan = undefined;
        receipt = { operation, type: 'form', id: snapshot.id, path: snapshot.path, project: project.root, server: { ...snapshot.target }, action: snapshot.action, state: 'executing', message: 'Revalidando e publicando o formulário…', ...(snapshot.documentId === undefined ? {} : { documentId: snapshot.documentId }) };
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
          const local = await fingerprint(project, snapshot.folder);
          if (local.hash !== snapshot.fingerprint) return fail(409, 'A pasta do formulário mudou. Nenhum envio foi realizado.');
          const access = settings.access(selection.server, selection.revision);
          if (snapshot.action === 'create') {
            const criacao = snapshot.criacao!;
            let current: ResultadoPushForm;
            try {
              current = await requestRaw(() => publish({ server: access.server, senha: access.password, pasta: snapshot.folder, create: true, parentId: criacao.pasta, datasetName: criacao.dataset, persistenceType: criacao.persistencia, ...(criacao.persistencia === 'form' ? { semTabela: true } : {}), dryRun: true, prompt: async () => { throw new Error('produção'); } }), signal);
            } catch (error) {
              if (error instanceof ProjectError) throw error;
              return fail(409, `A revisão de criação do formulário não pôde ser refeita: ${clean(project.root, error)}`);
            }
            if (current.acao !== 'create' || !current.criacao || current.criacao.pasta !== criacao.pasta || current.criacao.dataset !== criacao.dataset || current.criacao.persistencia !== criacao.persistencia) return fail(409, 'O alvo de criação do formulário mudou desde a revisão. Nada foi enviado; prepare novamente.');
            validate();
            dispatched = true;
            const published = await request(() => publish({ server: access.server, senha: access.password, pasta: snapshot.folder, create: true, parentId: criacao.pasta, datasetName: criacao.dataset, persistenceType: criacao.persistencia, ...(criacao.persistencia === 'form' ? { semTabela: true } : {}), dryRun: false, prompt: async () => { throw new Error('produção'); } }), signal);
            if (published.acao !== 'create' || published.documentId === undefined) throw new Error('verification failed');
            result.documentId = published.documentId;
            result.state = 'verified'; result.message = 'Formulário criado. A versão anterior não existe; esta publicação não cria backup privado local.';
          } else {
            let current: ResultadoPushForm;
            try {
              current = await requestRaw(() => publish({ server: access.server, senha: access.password, pasta: snapshot.folder, create: false, dryRun: true, prompt: async () => { throw new Error('produção'); } }), signal);
            } catch (error) {
              if (error instanceof ProjectError) throw error;
              return fail(409, `A revisão do formulário remoto não pôde ser refeita: ${clean(project.root, error)}`);
            }
            if (current.acao !== 'update' || current.documentId !== snapshot.documentId || (current.camposNovos ?? []).join('|') !== snapshot.camposNovos.join('|')) return fail(409, 'O formulário remoto mudou desde a revisão. Nada foi enviado; prepare novamente.');
            validate();
            dispatched = true;
            const published = await request(() => publish({ server: access.server, senha: access.password, pasta: snapshot.folder, create: false, dryRun: false, versionOption: snapshot.version!, prompt: async () => { throw new Error('produção'); } }), signal);
            if (published.acao !== 'update' || published.documentId !== snapshot.documentId) throw new Error('verification failed');
            result.state = 'verified'; result.message = 'Formulário publicado. A versão anterior permanece no histórico do Fluig; esta publicação não cria backup privado local.';
          }
        } catch (error) {
          if (dispatched) {
            uncertain = true; result.state = 'uncertain'; result.message = 'O envio pode ter sido aplicado, mas não foi possível confirmar o resultado. Não reenvie: confira o formulário no Fluig antes de reiniciar a sessão. Novas publicações de formulários estão bloqueadas.';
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
        return { operation, type: 'form' as const, id: plan.id, path: plan.path, project: plan.project.root, server: { ...plan.target }, state: 'prepared' as const, message: 'Preparação existente, sem confirmação de início do envio. Não reenvie automaticamente.' };
      }
      return fail(409, 'Operação não encontrada nesta sessão. Confira o formulário no Fluig antes de preparar uma nova publicação.');
    },
    close() { plan = undefined; closing.abort(); },
  };
}
