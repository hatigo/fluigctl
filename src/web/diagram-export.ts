import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { serverUrl, type Server } from '../config.js';
import { pushDiagram, textoAscii, type OpcoesPushDiagram, type ResultadoPushDiagram } from '../commands/push-diagram.js';
import { workflowEngineClient } from '../fluig/workflow-service.js';
import { lerDiagrama } from '../push/diagram/modelo.js';
import { decodeExport, reviewProcess, type ProcessReview } from './process-review.js';
import { ProjectError, type openProject } from './project.js';
import type { serverSettings } from './servers.js';

export interface DiagramSelection { context: string; server: string; revision: string }
export interface DiagramOptions {
  publish?: (options: OpcoesPushDiagram) => Promise<ResultadoPushDiagram>;
  processIds?: (server: Server, password: string) => Promise<string[]>;
  /** Versão atual do processo no destino, para a revisão (padrão: exportProcess do Fluig). */
  exportProcess?: (server: Server, password: string, processId: string) => Promise<Buffer>;
  timeoutMs?: number;
  now?: () => number;
}
type Project = ReturnType<typeof openProject>;
type Target = { name: string; url: string; username: string };
type Receipt = { operation: string; type: 'diagram'; id: string; path: string; project: string; server: Target; action: 'create' | 'update'; state: 'executing' | 'verified' | 'failed' | 'uncertain'; message: string };
type Plan = { operation: string; project: Project; selection: DiagramSelection; path: string; processId: string; fingerprint: string; action: 'create' | 'update'; liberar: boolean; target: Target; expiresAt: number; avisos: string[]; imagem?: { origem: string; nome: string; bytes: number } };

const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
function schema(body: unknown, key: string): string {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !Object.hasOwn(body, key) || typeof (body as Record<string, unknown>)[key] !== 'string') return fail(400, 'Campos de publicação inválidos.');
  return (body as Record<string, string>)[key]!;
}
function prepareInput(body: unknown): { path: string; liberar?: boolean } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Campos de publicação inválidos.');
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some((key) => !['path', 'liberar'].includes(key)) || typeof input.path !== 'string' || !input.path || (input.liberar !== undefined && typeof input.liberar !== 'boolean')) return fail(400, 'Campos de publicação inválidos.');
  return { path: input.path, ...(input.liberar === undefined ? {} : { liberar: input.liberar }) };
}
const command = (root: string, path: string, server: string) => `cd ${quote(root)} && fluigctl push diagram ${quote(path)} --server ${quote(server)}`;
const clean = (root: string, error: unknown) => String(error instanceof Error ? error.message : error).replaceAll(root, '<projeto>');

/** Process publication: updates an existing process or creates a missing one after explicit review. */
export function diagramExports(settings: ReturnType<typeof serverSettings>, options: DiagramOptions = {}) {
  const publish = options.publish ?? pushDiagram, now = options.now ?? Date.now, closing = new AbortController();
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
    if (uncertain) return fail(503, 'A publicação anterior tem resultado incerto. Confira o processo no Fluig antes de reiniciar esta sessão; não há reenvio automático.');
    busy = true;
    const controller = new AbortController(), signal = AbortSignal.any([closing.signal, controller.signal]);
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 90_000);
    try { return await work(signal); } finally { clearTimeout(timer); controller.abort(); busy = false; }
  }
  function source(project: Project, path: string) {
    if (!/^workflow\/diagrams\/[^/]+\.process$/.test(path)) return fail(400, 'Selecione um arquivo workflow/diagrams/<nome>.process.');
    try { return project.diagramTarget(path); } catch (error) { return fail(409, `O diagrama não está disponível no projeto: ${clean(project.root, error)}`); }
  }
  function fingerprint(project: Project, path: string) {
    const target = source(project, path);
    target.validate();
    const bytes = readFileSync(target.file);
    const base = basename(path, '.process');
    const workflow = join(project.root, 'workflow');
    let scripts: [string, string][] = [];
    try {
      scripts = readdirSync(join(workflow, 'scripts')).filter((name) => name.startsWith(`${base}.`) && name.endsWith('.js')).sort().map((name) => [name, digest(readFileSync(join(workflow, 'scripts', name)))]);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const imagePath = join(workflow, '.resources', `${base}.processimage.svg`);
    let image: string | null = null;
    if (existsSync(imagePath)) {
      const info = lstatSync(imagePath);
      if (!info.isFile() || info.isSymbolicLink()) return fail(409, 'A imagem do Studio não é um arquivo regular.');
      image = digest(readFileSync(imagePath));
    }
    const diagram = lerDiagrama(textoAscii(bytes, target.file));
    const processId = diagram.objetos.find((o) => o.tipo === 'BpmnProcess')?.attrs['id'] ?? '';
    if (!processId) return fail(422, 'O .process não tem o id do processo (BpmnProcess).');
    return { processId, hash: digest(JSON.stringify({ diagram: digest(bytes), scripts, image })) };
  }
  async function exists(server: Server, password: string, processId: string): Promise<boolean> {
    if (options.processIds) return (await options.processIds(server, password)).includes(processId);
    const client = await workflowEngineClient(serverUrl(server), server.companyId, server.username, password, server.userCode);
    return (await client.listProcessIds()).includes(processId);
  }
  /** A revisão é informativa: se a exportação falhar, a publicação segue sem ela e a tela diz por quê. */
  async function review(server: Server, password: string, processId: string, xml: string, signal: AbortSignal): Promise<{ review?: ProcessReview; reviewError?: string }> {
    try {
      const bytes = await request(async () => {
        if (options.exportProcess) return options.exportProcess(server, password, processId);
        const client = await workflowEngineClient(serverUrl(server), server.companyId, server.username, password, server.userCode);
        return client.exportProcess(processId);
      }, signal);
      return { review: reviewProcess(xml, decodeExport(bytes)) };
    } catch {
      return { reviewError: 'Não foi possível exportar a versão atual do processo para comparar. A publicação ainda pode ser feita; revise pelo Studio se precisar.' };
    }
  }
  return {
    prepare(project: Project, selection: DiagramSelection, body: unknown) {
      return run(async (signal) => {
        const input = prepareInput(body), path = input.path, local = fingerprint(project, path); plan = undefined;
        const destination = settings.destination(selection.server, selection.revision);
        const target = { name: selection.server, url: serverUrl(destination.server), username: destination.server.username };
        if (destination.server.prod) {
          const cmd = command(project.root, path, selection.server);
          return { blocked: true as const, type: 'diagram', id: local.processId, path, project: project.root, server: target, dryRunCommand: cmd + ' --dry-run', command: cmd, message: 'Produção: publique pessoalmente pelo terminal. A web não publica neste destino.' };
        }
        const access = settings.access(selection.server, selection.revision);
        const action: 'create' | 'update' = (await request(() => exists(access.server, access.password, local.processId), signal)) ? 'update' : 'create';
        let preview: ResultadoPushDiagram;
        try {
          preview = await request(() => publish({ server: access.server, senha: access.password, arquivo: source(project, path).file, criar: action === 'create', liberar: input.liberar ?? true, dryRun: true, prompt: async () => { throw new Error('produção'); }, nomeServidor: selection.server }), signal);
        } catch (error) {
          if (error instanceof ProjectError) throw error;
          return fail(422, `A preparação do diagrama foi recusada: ${clean(project.root, error)}`);
        }
        const changes = action === 'update' ? await review(access.server, access.password, local.processId, preview.xml, signal) : {};
        access.validate();
        const after = fingerprint(project, path);
        if (after.hash !== local.hash) return fail(409, 'O diagrama ou seus scripts mudaram durante a preparação. Prepare novamente.');
        const operation = randomBytes(16).toString('hex'), expiresAt = now() + 5 * 60_000;
        plan = { operation, project, selection: { ...selection }, path, processId: local.processId, fingerprint: local.hash, action, liberar: input.liberar ?? true, target, expiresAt, avisos: preview.avisos, ...(preview.imagem ? { imagem: preview.imagem } : {}) };
        return { blocked: false as const, operation, type: 'diagram', id: local.processId, path, project: project.root, server: target, action, liberar: input.liberar ?? true, processId: local.processId, avisos: preview.avisos, imagem: preview.imagem, ...changes, expiresAt };
      });
    },
    execute(project: Project, selection: DiagramSelection, body: unknown) {
      return run(async (signal) => {
        const operation = schema(body, 'operation'), snapshot = plan;
        if (!snapshot || operation !== snapshot.operation || snapshot.project !== project || snapshot.selection.context !== selection.context || snapshot.selection.server !== selection.server || snapshot.selection.revision !== selection.revision || snapshot.expiresAt <= now()) return fail(409, 'Preparação ausente, usada, expirada ou de outro contexto. Prepare novamente, sem repetir o envio anterior.');
        plan = undefined;
        receipt = { operation, type: 'diagram', id: snapshot.processId, path: snapshot.path, project: project.root, server: { ...snapshot.target }, action: snapshot.action, state: 'executing', message: 'Revalidando e publicando o processo…' };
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
          const local = fingerprint(project, snapshot.path);
          if (local.hash !== snapshot.fingerprint || local.processId !== snapshot.processId) return fail(409, 'O diagrama ou seus scripts mudaram. Nenhum envio foi realizado.');
          const access = settings.access(selection.server, selection.revision);
          const existsNow = await request(() => exists(access.server, access.password, snapshot.processId), signal);
          if (snapshot.action === 'create' && existsNow) return fail(409, 'O processo passou a existir no destino. Nada foi enviado; prepare novamente.');
          if (snapshot.action === 'update' && !existsNow) return fail(409, 'O processo não existe mais neste destino. Nada foi enviado; prepare novamente.');
          validate();
          dispatched = true;
          const published = await request(() => publish({ server: access.server, senha: access.password, arquivo: source(project, snapshot.path).file, criar: snapshot.action === 'create', liberar: snapshot.liberar, dryRun: false, prompt: async () => { throw new Error('produção'); }, nomeServidor: selection.server }), signal);
          if (!published.publicado || (snapshot.liberar ? !published.liberado : published.liberado !== null)) throw new Error('verification failed');
          result.state = 'verified'; result.message = snapshot.liberar
            ? snapshot.action === 'create' ? 'Processo criado, importado e liberado. Esta publicação não cria backup privado local.' : 'Processo importado e liberado. A versão anterior permanece no histórico do Fluig; esta publicação não cria backup privado local.'
            : 'Processo importado sem liberação: a versão ficou em edição. Nenhum backup privado local foi criado.';
        } catch (error) {
          if (dispatched) {
            uncertain = true; result.state = 'uncertain'; result.message = 'O envio pode ter sido aplicado, mas não foi possível confirmar a importação/liberação. Não reenvie: confira o processo no Fluig antes de reiniciar a sessão. Novas publicações de diagramas estão bloqueadas.';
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
        return { operation, type: 'diagram' as const, id: plan.processId, path: plan.path, project: plan.project.root, server: { ...plan.target }, state: 'prepared' as const, message: 'Preparação existente, sem confirmação de início do envio. Não reenvie automaticamente.' };
      }
      return fail(409, 'Operação não encontrada nesta sessão. Confira o processo no Fluig antes de preparar uma nova publicação.');
    },
    close() { plan = undefined; closing.abort(); },
  };
}
