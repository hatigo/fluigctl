import { randomBytes } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { openProject, ProjectError } from './project.js';
import { diagramSessions } from './diagram-session.js';
import { datasetCatalog, type CatalogOptions } from './catalog.js';
import { datasetImports, type ImportOptions } from './dataset-import.js';
import { datasetExports, type ExportOptions } from './dataset-export.js';
import type { serverSettings } from './servers.js';
import type { rmSentences } from './rm-sentences.js';
import { artifactExports, type ArtifactOptions } from './artifact-export.js';
import { formExports, type FormOptions } from './form-export.js';
import { formPreviews, type FormPreviewOptions } from './form-preview.js';
import { diagramExports, type DiagramOptions } from './diagram-export.js';
import { wcmExports, type WcmOptions } from './wcm-export.js';
import { registrar as registrarNoDiario } from '../diario.js';
import { operationHistory, type OperationHistoryEntry, type OperationHistoryOptions } from './operation-history.js';
import { pastaBackups } from '../commands/push-dataset.js';

/** One active project and optional server per process. Recent folders are session-only. */
export function workspaceContext(root: string, settings: ReturnType<typeof serverSettings>, origin: () => string, options: { diagramStateDirectory?: string; sourceBackupDirectory?: string; catalog?: CatalogOptions; exports?: ExportOptions; imports?: ImportOptions; artifacts?: ArtifactOptions; forms?: FormOptions; formPreview?: FormPreviewOptions; diagrams?: DiagramOptions; wcm?: WcmOptions; history?: OperationHistoryOptions } = {}, rm?: ReturnType<typeof rmSentences>) {
  const exports = datasetExports(settings, options.exports);
  const imports = datasetImports(settings, options.imports ?? options.catalog);
  const artifacts = artifactExports(settings, options.artifacts);
  const forms = formExports(settings, options.forms);
  const previews = formPreviews(settings, options.formPreview);
  const diagrams = diagramExports(settings, options.diagrams);
  const wcm = wcmExports(settings, options.wcm);
  const history = operationHistory(options.history);
  function create(path: string) {
    const project = openProject(path, { sourceBackupDirectory: options.sourceBackupDirectory ?? join(pastaBackups(), 'web-source') });
    return { id: randomBytes(16).toString('hex'), project, editors: diagramSessions(project, origin, options.diagramStateDirectory), catalog: datasetCatalog(project, settings, options.catalog) };
  }
  let active = create(root), revision = randomBytes(16).toString('hex');
  let server: string | null = null, serverRevision: string | null = null;
  let switching = false, closed = false, operations = 0, changed = false;
  let recent = [{ name: active.project.name, path: active.project.root }];
  const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };
  /** Cada resultado vai para o histórico durável das operações e também para o diário de execução, onde aparece ao lado do que o terminal fez. */
  function gravarNoHistorico(entry: Partial<OperationHistoryEntry>) {
    history.record(entry);
    if (!entry.domain || !entry.action || !entry.state) return;
    registrarNoDiario({
      ator: 'tela', comando: `${entry.domain} · ${entry.action}`, efeito: /Importação/.test(entry.domain) ? 'arquivos' : 'servidor', simulacao: false,
      ...(entry.target ? { servidor: entry.target } : {}), projeto: entry.project ?? active.project.root, args: [entry.id, entry.path].filter(Boolean).join(' '),
      estado: entry.state === 'failed' || entry.state === 'uncertain' ? 'erro' : 'ok', ...(entry.message ? { mensagem: entry.message } : {}),
    });
  }
  function recordHistory(domain: string, result: unknown) {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return;
    const value = result as Record<string, unknown>;
    if (!['verified', 'failed', 'uncertain'].includes(String(value.state))) return;
    const server = value.server && typeof value.server === 'object' ? value.server as Record<string, unknown> : {};
    const id = typeof value.id === 'string' ? value.id : typeof value.codigo === 'string' ? value.codigo : typeof value.documentId === 'number' ? String(value.documentId) : typeof value.processId === 'string' ? value.processId : undefined;
    gravarNoHistorico({ domain, action: typeof value.action === 'string' ? value.action : 'publish', state: String(value.state), message: typeof value.message === 'string' ? value.message : '', ...(id ? { id } : {}), ...(typeof value.path === 'string' ? { path: value.path } : {}), ...(typeof value.project === 'string' ? { project: value.project } : {}), ...(typeof server.name === 'string' ? { target: `${server.name}${typeof server.url === 'string' ? ` · ${server.url}` : ''}` } : {}) });
  }
  function available() { if (closed) fail(503, 'A sessão está encerrando.'); if (switching) fail(409, 'Aguarde a troca de contexto.'); }
  // A context change also closes the form preview: its datasets were bound to the previous connection and project.
  function renew() { revision = randomBytes(16).toString('hex'); changed = true; rm?.invalidate(); imports.invalidate(); void previews.close(); }
  function check(value: unknown, optional = false) {
    available();
    if (!(optional && value === undefined && !changed) && value !== revision) fail(409, 'O contexto mudou. Atualize o contexto antes de continuar.');
  }
  function list() {
    available();
    let metadata: ReturnType<typeof settings.list> | null = null;
    try { metadata = settings.list(); } catch { /* Invalid settings must not block local project browsing. */ }
    if (server && (!metadata || metadata.revision !== serverRevision || !metadata.servers.some((item) => item.name === server))) {
      server = null; serverRevision = null; renew();
      active.catalog.close(); active.catalog = datasetCatalog(active.project, settings, options.catalog);
    }
    return { revision, project: { id: active.id, name: active.project.name, path: active.project.root }, projects: recent,
      server, serversRevision: metadata?.revision ?? null, servers: metadata?.servers ?? [],
      serversError: metadata ? null : 'Não foi possível carregar o cadastro. Revise a área Servidores.', busy: operations > 0 };
  }
  async function run<T>(value: unknown, work: (session: typeof active) => Promise<T> | T) {
    check(value, true);
    const original = active, originalRevision = revision;
    operations++;
    try {
      const result = await work(original);
      if (closed || active !== original || revision !== originalRevision) return fail(409, 'O contexto da operação foi encerrado ou mudou. Consulte o resultado antes de continuar.');
      return result;
    } finally { operations--; }
  }
  return {
    list,
    run,
    publication(value: unknown, action: 'prepare' | 'execute', body: () => Promise<unknown>) {
      check(value); // Writes never accept legacy/unversioned context access.
      if (operations) return fail(409, 'Aguarde a operação em andamento antes de preparar ou exportar.');
      if (!server || !serverRevision) return fail(409, 'Selecione um servidor ativo antes de exportar.');
      const selection = { context: revision, server, revision: serverRevision };
      return run(value, async ({ project }) => exports[action](project, selection, await body())).then((result) => { if (action === 'execute') recordHistory('Fluig · dataset', result); return result; });
    },
    rmPublication(value: unknown, action: 'prepare' | 'execute', body: () => Promise<unknown>) {
      check(value);
      if (!rm) return fail(503, 'Consultas RM indisponíveis.');
      if (operations) return fail(409, 'Aguarde a operação em andamento antes de preparar ou enviar.');
      return run(value, async ({ project }) => rm[action](project, await body())).then((result) => { if (action === 'execute') recordHistory('RM · sentença', result); return result; });
    },
    importStatus: imports.status,
    discardImport: imports.discard,
    importDataset(value: unknown, action: 'list' | 'prepare' | 'execute', body: () => Promise<unknown>) {
      check(value);
      if (operations) return fail(409, 'Aguarde a operação em andamento antes de importar.');
      if (!server || !serverRevision) return fail(409, 'Selecione o servidor Fluig antes de importar.');
      const selection = { context: revision, server, revision: serverRevision };
      return run(value, async ({ project }) => imports[action](project, selection, await body())).then((result) => { if (action === 'execute') recordHistory('Workspace · importação', result && typeof result === 'object' && !('action' in result) ? { ...result, action: 'import' } : result); return result; });
    },
    exportStatus: exports.status,
    discardExport: exports.discard,
    artifactPrepare(value: unknown, body: unknown) {
      check(value);
      if (operations) return fail(409, 'Aguarde a operação em andamento antes de preparar a publicação.');
      if (!server || !serverRevision) return fail(409, 'Selecione uma Conexão Fluig antes de publicar.');
      const selection = { context: revision, server, revision: serverRevision };
      return run(value, ({ project }) => artifacts.prepare(project, selection, body));
    },
    artifactExecute(value: unknown, body: unknown) {
      check(value);
      if (operations) return fail(409, 'Aguarde a operação em andamento antes de publicar.');
      if (!server || !serverRevision) return fail(409, 'Selecione uma Conexão Fluig antes de publicar.');
      const selection = { context: revision, server, revision: serverRevision };
      return run(value, ({ project }) => artifacts.execute(project, selection, body)).then((result) => { recordHistory('Fluig · artefato', result); return result; });
    },
    artifactStatus: artifacts.status,
    discardArtifact: artifacts.discard,
    formPrepare(value: unknown, body: unknown) {
      check(value);
      if (operations) return fail(409, 'Aguarde a operação em andamento antes de preparar a publicação.');
      if (!server || !serverRevision) return fail(409, 'Selecione uma Conexão Fluig antes de publicar.');
      const selection = { context: revision, server, revision: serverRevision };
      return run(value, ({ project }) => forms.prepare(project, selection, body));
    },
    formExecute(value: unknown, body: unknown) {
      check(value);
      if (operations) return fail(409, 'Aguarde a operação em andamento antes de publicar.');
      if (!server || !serverRevision) return fail(409, 'Selecione uma Conexão Fluig antes de publicar.');
      const selection = { context: revision, server, revision: serverRevision };
      return run(value, ({ project }) => forms.execute(project, selection, body)).then((result) => { recordHistory('Fluig · formulário', result); return result; });
    },
    formStatus: forms.status,
    formPreview(value: unknown, body: unknown) {
      check(value);
      const selection = server && serverRevision ? { server, revision: serverRevision } : null;
      return run(value, ({ project }) => previews.open(project, selection, body, origin()));
    },
    closeFormPreview: () => previews.close(),
    discardForm: forms.discard,
    diagramPrepare(value: unknown, body: unknown) {
      check(value);
      if (operations) return fail(409, 'Aguarde a operação em andamento antes de preparar a publicação.');
      if (!server || !serverRevision) return fail(409, 'Selecione uma Conexão Fluig antes de publicar.');
      const selection = { context: revision, server, revision: serverRevision };
      return run(value, ({ project }) => diagrams.prepare(project, selection, body));
    },
    diagramExecute(value: unknown, body: unknown) {
      check(value);
      if (operations) return fail(409, 'Aguarde a operação em andamento antes de publicar.');
      if (!server || !serverRevision) return fail(409, 'Selecione uma Conexão Fluig antes de publicar.');
      const selection = { context: revision, server, revision: serverRevision };
      return run(value, ({ project }) => diagrams.execute(project, selection, body)).then((result) => { recordHistory('Fluig · processo', result); return result; });
    },
    diagramStatus: diagrams.status,
    discardDiagram: diagrams.discard,
    wcmPrepare(value: unknown, body: unknown) {
      check(value);
      if (operations) return fail(409, 'Aguarde a operação em andamento antes de preparar a publicação.');
      if (!server || !serverRevision) return fail(409, 'Selecione uma Conexão Fluig antes de publicar.');
      const selection = { context: revision, server, revision: serverRevision };
      return run(value, ({ project }) => wcm.prepare(project, selection, body));
    },
    wcmExecute(value: unknown, body: unknown) {
      check(value);
      if (operations) return fail(409, 'Aguarde a operação em andamento antes de publicar.');
      if (!server || !serverRevision) return fail(409, 'Selecione uma Conexão Fluig antes de publicar.');
      const selection = { context: revision, server, revision: serverRevision };
      return run(value, ({ project }) => wcm.execute(project, selection, body)).then((result) => { recordHistory('Fluig · WCM', result); return result; });
    },
    wcmStatus: wcm.status,
    discardWcm: wcm.discard,
    sourceSave(value: unknown, body: unknown) {
      check(value);
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 3) return fail(400, 'Campos de gravação inválidos.');
      const input = body as Record<string, unknown>;
      if (typeof input.path !== 'string' || typeof input.content !== 'string' || typeof input.revision !== 'string') return fail(400, 'Campos de gravação inválidos.');
      return run(value, ({ project }) => project.writeText(input.path as string, input.content as string, input.revision as string));
    },
    async select(body: unknown) {
      if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Contexto inválido.');
      const input = body as Record<string, unknown>;
      const keys = input.kind === 'server' ? ['revision', 'kind', 'value', 'serversRevision'] : ['revision', 'kind', 'value'];
      if (Object.keys(input).length !== keys.length || keys.some((key) => !Object.hasOwn(input, key))) return fail(400, 'Campos de contexto inválidos.');
      check(input.revision);
      if (operations) return fail(409, 'Aguarde a operação em andamento antes de trocar o contexto.');
      if (input.kind === 'server') {
        const metadata = settings.list();
        if (input.serversRevision !== metadata.revision) return fail(409, 'O cadastro mudou. Atualize o contexto e selecione novamente.');
        if (input.value !== null && (typeof input.value !== 'string' || !metadata.servers.some((item) => item.name === input.value))) return fail(400, 'Selecione um servidor cadastrado.');
        server = input.value as string | null;
        serverRevision = server ? metadata.revision : null;
        active.catalog.close(); active.catalog = datasetCatalog(active.project, settings, options.catalog);
        renew();
        return list();
      }
      if (input.kind !== 'project' || typeof input.value !== 'string' || input.value.length > 4096 || /[\x00-\x1f\x7f]/.test(input.value) || !isAbsolute(input.value)) return fail(400, 'Informe o caminho absoluto de uma pasta de projeto.');
      const next = create(input.value); // Validate before revoking the current project.
      switching = true;
      try {
        await active.editors.dispose();
        if (closed) return fail(503, 'A sessão está encerrando.');
        active.catalog.close();
        active = next;
        server = null; serverRevision = null;
        recent = [{ name: active.project.name, path: active.project.root }, ...recent.filter((item) => item.path !== active.project.root)].slice(0, 12);
        renew();
      } catch (error) {
        if (active !== next) { next.catalog.close(); await next.editors.dispose(); }
        throw error;
      } finally { switching = false; }
      return list();
    },
    validateServer(value: unknown, body: unknown) {
      // Legacy read-only catalog clients remain supported in the initial context only.
      if (value === undefined && !changed) return;
      check(value);
      if (!server || !body || typeof body !== 'object' || (body as Record<string, unknown>).server !== server || (body as Record<string, unknown>).revision !== serverRevision) fail(409, 'Selecione o servidor ativo novamente. O destino da operação não foi alterado.');
    },
    historyList() { return { entries: history.list() }; },
    /** Uma linha no histórico durável (melhor esforço: nunca muda o resultado da operação). */
    registrarHistorico(entry: Partial<OperationHistoryEntry>) { gravarNoHistorico(entry); },
    async close() { closed = true; await previews.close(); artifacts.close(); forms.close(); diagrams.close(); wcm.close(); exports.close(); imports.close(); rm?.close(); active.catalog.close(); await active.editors.dispose(); },
  };
}
