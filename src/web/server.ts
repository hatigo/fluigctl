import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';

import { acoesDeSolicitacao, type AcoesOptions } from './acoes-solicitacao.js';
import { alteracoes } from './alteracoes.js';
import { apiExplorer, apiExplorerRm, type ApiExplorerOptions } from './api-explorer.js';
import type { ArtifactOptions } from './artifact-export.js';
import type { CatalogOptions } from './catalog.js';
import { workspaceContext } from './context.js';
import type { ExportOptions } from './dataset-export.js';
import type { ImportOptions } from './dataset-import.js';
import { datasetsNaTela, type DatasetWebOptions } from './dataset-web.js';
import { dicionarioDaTela } from './db-dictionary.js';
import { diagnostico, type DiagnosticoOptions } from './diagnostico.js';
import type { DiagramOptions } from './diagram-export.js';
import { renderProjectDiagram } from './diagram.js';
import { eventosDaTela } from './events.js';
import { fluigSql, type FluigSqlOptions } from './fluig-sql.js';
import { listFolders } from './folders.js';
import type { FormOptions } from './form-export.js';
import type { FormPreviewOptions } from './form-preview.js';
import { ASSETS, authenticated, jsonBody, queryPath, querySingleParam, reply, requirePost } from './http.js';
import { mudancasDoProjeto, type MudancasOptions } from './mudancas.js';
import type { OperationHistoryOptions } from './operation-history.js';
import { perguntasDaTela } from './perguntas.js';
import { processosDaTela, processosDoProjeto, type ProcessosWebOptions } from './processos.js';
import { PROJECT_LIMITS, ProjectError } from './project.js';
import { propostasDaTela, type PropostasDeps } from './propostas.js';
import { rmSentences, type RmSentenceOptions } from './rm-sentences.js';
import { rmSettings, type RmServerOptions } from './rm-servers.js';
import { rotasCooperacao, rotasCooperacaoGet } from './routes-cooperacao.js';
import { serverSettings, type ServerOptions } from './servers.js';
import { simuladorWeb, type SimuladorWebOptions } from './simulador.js';
import { consultasSalvas, sqlHistory, type BaseSql, type SqlHistoryOptions } from './sql-library.js';
import { tarefasDaTela } from './tarefas.js';
import type { WcmOptions } from './wcm-export.js';

export interface LocalWebApp {
  /** Token is in the fragment, never sent as a URL path/query or Referer. */
  url: string;
  close(): Promise<void>;
}

/** Code stays read-only; diagram editing is delegated to the existing scoped viewer. */
export async function startWebApp(root: string, options: { diagramStateDirectory?: string; sourceBackupDirectory?: string; servers?: ServerOptions; catalog?: CatalogOptions; exports?: ExportOptions; imports?: ImportOptions; artifacts?: ArtifactOptions; forms?: FormOptions; formPreview?: FormPreviewOptions; diagrams?: DiagramOptions; wcm?: WcmOptions; history?: OperationHistoryOptions; sqlHistory?: SqlHistoryOptions; diagnostico?: DiagnosticoOptions; acoes?: AcoesOptions; datasetWeb?: DatasetWebOptions; processos?: ProcessosWebOptions; mudancas?: MudancasOptions; propostas?: PropostasDeps; rm?: { servers?: RmServerOptions; sentences?: RmSentenceOptions }; fluigSql?: FluigSqlOptions; apis?: ApiExplorerOptions; apisRm?: ApiExplorerOptions & Parameters<typeof apiExplorerRm>[1]; sim?: SimuladorWebOptions } = {}): Promise<LocalWebApp> {
  // Fail before listening if the installed package is missing its static assets.
  const assets = new Map(Object.entries(ASSETS).map(([path, [file, type]]) => [path, {
    body: readFileSync(new URL(`./assets/${file}`, import.meta.url)), type,
  }]));
  const token = randomBytes(32).toString('hex');
  let origin = '';
  const settings = serverSettings(options.servers);
  const rmServers = rmSettings(options.rm?.servers ?? (options.servers?.configFile ? { directory: dirname(options.servers.configFile) } : {}));
  const rmSent = rmSentences(rmServers, options.rm?.sentences);
  const dictionary = dicionarioDaTela();
  const fluigSqlArea = fluigSql(settings, options.fluigSql);
  const apisArea = apiExplorer(settings, options.apis);
  const apisRmArea = apiExplorerRm(rmServers, options.apisRm);
  const sqlHist = sqlHistory(options.sqlHistory);
  const acoesSolicitacao = acoesDeSolicitacao(settings, { registrar: (entrada) => context.registrarHistorico(entrada), ...options.acoes });
  const perguntasWeb = perguntasDaTela();
  const tarefasWeb = tarefasDaTela();
  const eventosWeb = eventosDaTela();
  const processosWeb = processosDaTela(settings, options.processos);
  const propostasWeb = propostasDaTela({ executar: (project, body, opcoes) => mudancasWeb.executar(project, body, opcoes) }, { acao: (body) => acoesSolicitacao.acao(body) }, settings, options.propostas);
  const datasetsWeb = datasetsNaTela(settings, options.datasetWeb);
  const mudancasWeb = mudancasDoProjeto(settings, { registrar: (entrada) => context.registrarHistorico(entrada), ...options.mudancas });
  const diag = diagnostico(settings, { ...(options.servers?.configFile ? { prazosFile: join(dirname(options.servers.configFile), 'prazos.json') } : {}), ...options.diagnostico });
  const simArea = simuladorWeb(settings, { embedderOrigin: () => origin, ...options.sim });
  const salvas = consultasSalvas();
  const context = workspaceContext(root, settings, () => origin, options, rmSent);
  const cooperacaoDeps = { root, token, origin: () => origin, context, perguntasWeb, tarefasWeb, propostasWeb, eventosWeb };

  /** Anota no histórico a execução que o servidor local acabou de fazer (o que bloqueou ou pediu instalação não executou). */
  async function registrarSql<T>(base: BaseSql, body: unknown, trabalho: () => Promise<T>): Promise<T> {
    const inicio = Date.now();
    const b = body && typeof body === 'object' ? body as Record<string, unknown> : {};
    const sql = typeof b['sql'] === 'string' ? b['sql'] : '', server = typeof b['server'] === 'string' ? b['server'] : '';
    try {
      const r = await trabalho();
      const x = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
      if (x['blocked'] === true || x['needsInstall'] === true) return r;
      sqlHist.record({ base, server, sql, ok: true, ...(typeof x['total'] === 'number' ? { rows: x['total'] } : {}), ms: typeof x['executionTime'] === 'number' ? x['executionTime'] : Date.now() - inicio });
      return r;
    } catch (erro) {
      sqlHist.record({ base, server, sql, ok: false, ms: Date.now() - inicio, message: erro instanceof Error ? erro.message : String(erro) });
      throw erro;
    }
  }

  const server = createServer({ maxHeaderSize: 8192 }, async (req, res) => {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src blob:; frame-src http://127.0.0.1:*; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    try {
      if (req.headers.host !== new URL(origin).host || (req.headers.origin !== undefined && req.headers.origin !== origin) || (req.headers['sec-fetch-site'] !== undefined && !['same-origin', 'none'].includes(String(req.headers['sec-fetch-site'])))) {
        return reply(res, 403, { error: 'Origem não permitida.' });
      }
      if (!req.url?.startsWith('/') || req.url.startsWith('//') || req.url.length > 8192) return reply(res, 400, { error: 'Requisição inválida.' });
      const url = new URL(req.url, origin);
      if (url.origin !== origin) return reply(res, 400, { error: 'Requisição inválida.' });

      if (await rotasCooperacao(req, res, url, cooperacaoDeps)) return;

      const ctx = req.headers['x-fluigctl-context'];
      if (req.method === 'POST') {
        if (['/api/diagram/open', '/api/diagram/close'].includes(url.pathname)) {
          if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
          if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
          if (req.headers['transfer-encoding'] || (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0')) return reply(res, 400, { error: 'Corpo de requisição não permitido.' });
          if (url.pathname === '/api/diagram/open') return reply(res, 200, await context.run(ctx, ({ editors }) => editors.open(queryPath(url))));
          if ([...url.searchParams.keys()].some((key) => key !== 'session') || url.searchParams.getAll('session').length !== 1 || !/^[a-f0-9]{32}$/.test(url.searchParams.get('session') ?? '')) throw new ProjectError(400, 'Sessão do diagrama inválida.');
          await context.run(ctx, ({ editors }) => editors.close(url.searchParams.get('session')!));
          return reply(res, 200, { ok: true });
        }

        if (['/api/exports/dataset/prepare', '/api/exports/dataset/execute', '/api/exports/dataset/discard'].includes(url.pathname)) {
          if (!requirePost(req, res, url, token, origin)) return;
          if (url.pathname.endsWith('/discard')) return reply(res, 200, context.discardExport(await jsonBody(req)));
          return reply(res, 200, await context.publication(ctx, url.pathname.endsWith('/prepare') ? 'prepare' : 'execute', () => jsonBody(req)));
        }
        if (['/api/imports/dataset/list', '/api/imports/dataset/prepare', '/api/imports/dataset/execute', '/api/imports/dataset/discard'].includes(url.pathname)) {
          if (!requirePost(req, res, url, token, origin)) return;
          if (url.pathname.endsWith('/discard')) return reply(res, 200, context.discardImport(await jsonBody(req)));
          const action = url.pathname.endsWith('/list') ? 'list' : url.pathname.endsWith('/prepare') ? 'prepare' : 'execute';
          return reply(res, 200, await context.importDataset(ctx, action, () => jsonBody(req)));
        }
        if (['/api/wcm/prepare', '/api/wcm/execute', '/api/wcm/discard'].includes(url.pathname)) {
          if (!requirePost(req, res, url, token, origin)) return;
          if (url.pathname.endsWith('/discard')) return reply(res, 200, context.discardWcm(await jsonBody(req)));
          const body = await jsonBody(req);
          return reply(res, 200, await (url.pathname.endsWith('/prepare') ? context.wcmPrepare(ctx, body) : context.wcmExecute(ctx, body)));
        }
        if (['/api/diagrams/prepare', '/api/diagrams/execute', '/api/diagrams/discard'].includes(url.pathname)) {
          if (!requirePost(req, res, url, token, origin)) return;
          if (url.pathname.endsWith('/discard')) return reply(res, 200, context.discardDiagram(await jsonBody(req)));
          const body = await jsonBody(req);
          return reply(res, 200, await (url.pathname.endsWith('/prepare') ? context.diagramPrepare(ctx, body) : context.diagramExecute(ctx, body)));
        }
        if (['/api/forms/preview', '/api/forms/preview/close'].includes(url.pathname)) {
          if (!requirePost(req, res, url, token, origin)) return;
          if (url.pathname.endsWith('/close')) { await context.closeFormPreview(); return reply(res, 200, { closed: true }); }
          return reply(res, 200, await context.formPreview(ctx, await jsonBody(req)));
        }
        if (['/api/forms/prepare', '/api/forms/execute', '/api/forms/discard'].includes(url.pathname)) {
          if (!requirePost(req, res, url, token, origin)) return;
          if (url.pathname.endsWith('/discard')) return reply(res, 200, context.discardForm(await jsonBody(req)));
          const body = await jsonBody(req);
          return reply(res, 200, await (url.pathname.endsWith('/prepare') ? context.formPrepare(ctx, body) : context.formExecute(ctx, body)));
        }
        if (['/api/artifacts/prepare', '/api/artifacts/execute', '/api/artifacts/discard'].includes(url.pathname)) {
          if (!requirePost(req, res, url, token, origin)) return;
          if (url.pathname.endsWith('/discard')) return reply(res, 200, context.discardArtifact(await jsonBody(req)));
          const body = await jsonBody(req);
          return reply(res, 200, await (url.pathname.endsWith('/prepare') ? context.artifactPrepare(ctx, body) : context.artifactExecute(ctx, body)));
        }
        if (url.pathname === '/api/source/save') {
          if (!requirePost(req, res, url, token, origin)) return;
          return reply(res, 200, await context.sourceSave(ctx, await jsonBody(req, 2 * 1024 * 1024)));
        }
        if (url.pathname === '/api/context') {
          if (!requirePost(req, res, url, token, origin)) return;
          return reply(res, 200, await context.select(await jsonBody(req)));
        }
        if (['/api/catalog/datasets/list', '/api/catalog/datasets/prepare'].includes(url.pathname)) {
          if (!requirePost(req, res, url, token, origin)) return;
          return reply(res, 200, await context.run(ctx, async ({ catalog }) => {
            const body = await jsonBody(req);
            if (url.pathname.endsWith('/list')) context.validateServer(ctx, body);
            return url.pathname.endsWith('/list') ? catalog.list(body) : catalog.prepare(body);
          }));
        }
        if (['/api/servers/test', '/api/servers/save'].includes(url.pathname)) {
          if (!requirePost(req, res, url, token, origin)) return;
          const body = await jsonBody(req);
          return reply(res, 200, await (url.pathname.endsWith('/save') ? settings.save(body) : settings.test(body)));
        }
        if (url.pathname === '/api/fluig/sql/run' || url.pathname === '/api/fluig/sql/install') {
          if (!requirePost(req, res, url, token, origin)) return;
          if (url.pathname.endsWith('/run')) {
            const body = await jsonBody(req, 128 * 1024);
            return reply(res, 200, await context.run(ctx, async () => registrarSql('fluig', body, () => fluigSqlArea.run(body))));
          }
          return reply(res, 200, await context.run(ctx, async () => fluigSqlArea.install(await jsonBody(req))));
        }
        if (url.pathname === '/api/rm/apis/chamar' || url.pathname === '/api/apis/chamar') {
          if (!requirePost(req, res, url, token, origin)) return;
          const body = await jsonBody(req, 1536 * 1024);
          return reply(res, 200, await context.run(ctx, async () => (url.pathname.startsWith('/api/rm/') ? apisRmArea : apisArea).chamar(body)));
        }
        if (url.pathname.startsWith('/api/processos/')) {
          if (!requirePost(req, res, url, token, origin)) return;
          const corpo = () => jsonBody(req, 4 * 1024);
          if (url.pathname === '/api/processos/listar') { const b = await corpo(); return reply(res, 200, await context.run(ctx, ({ project }) => processosWeb.listar(project, b))); }
          if (url.pathname === '/api/processos/conferir') { const b = await corpo(); return reply(res, 200, await context.run(ctx, ({ project }) => processosWeb.conferir(project, b))); }
        }
        if (url.pathname.startsWith('/api/diag/')) {
          if (!requirePost(req, res, url, token, origin)) return;
          const corpo = () => jsonBody(req, 16 * 1024);
          if (url.pathname === '/api/diag/regras') { await corpo(); return reply(res, 200, diag.regras()); }
          if (url.pathname === '/api/diag/lint') return reply(res, 200, await context.run(ctx, async ({ project }) => diag.lint(project, await corpo())));
          if (url.pathname === '/api/diag/lint-arquivo') return reply(res, 200, await context.run(ctx, async ({ project }) => diag.lintArquivo(project, await corpo())));
          if (url.pathname === '/api/diag/usos') return reply(res, 200, await context.run(ctx, async ({ project }) => diag.usos(project, await corpo())));
          if (url.pathname === '/api/diag/comparar') return reply(res, 200, await context.run(ctx, async () => diag.comparar(await corpo())));
          if (url.pathname === '/api/diag/diferenca') return reply(res, 200, await context.run(ctx, async () => diag.diferenca(await corpo())));
          if (url.pathname === '/api/diag/log') return reply(res, 200, await context.run(ctx, async () => diag.log(await corpo())));
          if (url.pathname === '/api/diag/fila') return reply(res, 200, await context.run(ctx, async () => diag.fila(await corpo())));
          if (url.pathname === '/api/diag/saude') return reply(res, 200, await context.run(ctx, async () => diag.saude(await corpo())));
          if (url.pathname === '/api/diag/resumo-log') return reply(res, 200, await context.run(ctx, async () => diag.resumoDoLog(await corpo())));
          if (url.pathname === '/api/diag/etapas') return reply(res, 200, await context.run(ctx, async () => acoesSolicitacao.etapas(await corpo())));
          if (url.pathname === '/api/diag/acao') return reply(res, 200, await context.run(ctx, async () => acoesSolicitacao.acao(await corpo())));
          if (url.pathname === '/api/diag/datasets') return reply(res, 200, await context.run(ctx, async () => datasetsWeb.lista(await corpo())));
          if (url.pathname === '/api/diag/dataset') return reply(res, 200, await context.run(ctx, async () => datasetsWeb.rodar(await corpo())));
          if (url.pathname === '/api/diag/mudancas') return reply(res, 200, await context.run(ctx, async ({ project }) => mudancasWeb.listar(project, await corpo())));
          if (url.pathname === '/api/diag/pastas') return reply(res, 200, await context.run(ctx, async () => mudancasWeb.pastas(await corpo())));
          if (url.pathname === '/api/diag/publicar') return reply(res, 200, await context.run(ctx, async ({ project }) => mudancasWeb.executar(project, await corpo())));
          if (url.pathname === '/api/diag/busca') return reply(res, 200, await context.run(ctx, async () => diag.busca(await corpo())));
          if (url.pathname === '/api/diag/solicitacao') return reply(res, 200, await context.run(ctx, async ({ project }) => diag.solicitacao(project, await corpo())));
          return reply(res, 404, { error: 'Recurso não disponível.' });
        }
        if (url.pathname.startsWith('/api/sim/')) {
          if (!requirePost(req, res, url, token, origin)) return;
          const corpo = () => jsonBody(req, 512 * 1024);
          if (url.pathname === '/api/sim/state') { await corpo(); return reply(res, 200, await context.run(ctx, ({ project }) => simArea.state(project.root))); }
          if (url.pathname === '/api/sim/process') return reply(res, 200, await context.run(ctx, async ({ project }) => simArea.processInfo(project.root, await corpo())));
          if (url.pathname === '/api/sim/request/start') return reply(res, 200, await context.run(ctx, async ({ project }) => simArea.startRequest(project.root, await corpo())));
          if (url.pathname === '/api/sim/request/get') return reply(res, 200, await context.run(ctx, async ({ project }) => simArea.getRequest(project.root, await corpo())));
          if (url.pathname === '/api/sim/request/form') return reply(res, 200, await context.run(ctx, async ({ project }) => simArea.setForm(project.root, await corpo())));
          if (url.pathname === '/api/sim/request/move') return reply(res, 200, await context.run(ctx, async ({ project }) => simArea.moveRequest(project.root, await corpo())));
          if (url.pathname === '/api/sim/request/trigger') return reply(res, 200, await context.run(ctx, async ({ project }) => simArea.triggerEvent(project.root, await corpo())));
          if (url.pathname === '/api/sim/request/jump') return reply(res, 200, await context.run(ctx, async ({ project }) => simArea.jumpToState(project.root, await corpo())));
          if (url.pathname === '/api/sim/request/assume') return reply(res, 200, await context.run(ctx, async ({ project }) => simArea.assumeTask(project.root, await corpo())));
          if (url.pathname === '/api/sim/request/cancel') return reply(res, 200, await context.run(ctx, async ({ project }) => simArea.cancelRequest(project.root, await corpo())));
          if (url.pathname === '/api/sim/request/fields') return reply(res, 200, await context.run(ctx, async ({ project }) => simArea.setFields(project.root, await corpo())));
          if (url.pathname === '/api/sim/request/attachment/add') return reply(res, 200, await context.run(ctx, async ({ project }) => simArea.addAttachment(project.root, await corpo())));
          if (url.pathname === '/api/sim/request/attachment/remove') return reply(res, 200, await context.run(ctx, async ({ project }) => simArea.removeAttachment(project.root, await corpo())));
          if (url.pathname === '/api/sim/dataset/run') return reply(res, 200, await context.run(ctx, async ({ project }) => simArea.runDataset(project.root, await corpo())));
          if (url.pathname === '/api/sim/mock/set') return reply(res, 200, await context.run(ctx, async ({ project }) => simArea.setMock(project.root, await corpo())));
          if (url.pathname === '/api/sim/mock/remove') return reply(res, 200, await context.run(ctx, async ({ project }) => simArea.removeMock(project.root, await corpo())));
          if (url.pathname === '/api/sim/user/add') return reply(res, 200, await context.run(ctx, async ({ project }) => simArea.addUser(project.root, await corpo())));
          if (url.pathname === '/api/sim/remote') return reply(res, 200, await context.run(ctx, async ({ project }) => simArea.setRemote(project.root, await corpo())));
          if (url.pathname === '/api/sim/reset') { await corpo(); return reply(res, 200, await context.run(ctx, ({ project }) => simArea.reset(project.root))); }
          return reply(res, 404, { error: 'Recurso não disponível.' });
        }
        if (url.pathname.startsWith('/api/sql/')) {
          if (!requirePost(req, res, url, token, origin)) return;
          if (url.pathname === '/api/sql/history') { await jsonBody(req, 1024); return reply(res, 200, { entries: sqlHist.list() }); }
          if (url.pathname === '/api/sql/history/clear') { await jsonBody(req, 1024); sqlHist.clear(); return reply(res, 200, { entries: [] }); }
          if (url.pathname === '/api/sql/saved/list') { await jsonBody(req, 1024); return reply(res, 200, await context.run(ctx, async ({ project }) => salvas.list(project))); }
          if (url.pathname === '/api/sql/saved/read') return reply(res, 200, await context.run(ctx, async ({ project }) => salvas.read(project, await jsonBody(req, 4096))));
          if (url.pathname === '/api/sql/saved/save') return reply(res, 200, await context.run(ctx, async ({ project }) => salvas.save(project, await jsonBody(req, 256 * 1024))));
          return reply(res, 404, { error: 'Recurso não disponível.' });
        }
        if (url.pathname.startsWith('/api/rm/')) {
          if (!requirePost(req, res, url, token, origin)) return;
          if (url.pathname === '/api/rm/servers/test' || url.pathname === '/api/rm/servers/save') {
            const body = await jsonBody(req);
            return reply(res, 200, await (url.pathname.endsWith('/save') ? rmServers.save(body) : rmServers.test(body)));
          }
          if (url.pathname === '/api/rm/sentences/list') return reply(res, 200, await context.run(ctx, async () => rmSent.list(await jsonBody(req))));
          if (url.pathname === '/api/rm/sentences/read') return reply(res, 200, await context.run(ctx, async ({ project }) => rmSent.read(project, await jsonBody(req))));
          if (url.pathname === '/api/rm/sentences/run') return reply(res, 200, await context.run(ctx, async () => rmSent.run(await jsonBody(req))));
          if (url.pathname === '/api/rm/sql/run') {
            const body = await jsonBody(req, 128 * 1024);
            return reply(res, 200, await context.run(ctx, async () => registrarSql('rm', body, () => rmSent.runSql(body))));
          }
          if (url.pathname === '/api/rm/sentences/local') return reply(res, 200, await context.run(ctx, async ({ project }) => rmSent.local(project, await jsonBody(req))));
          if (url.pathname === '/api/rm/sentences/prepare' || url.pathname === '/api/rm/sentences/execute') {
            return reply(res, 200, await context.rmPublication(ctx, url.pathname.endsWith('/prepare') ? 'prepare' : 'execute', () => jsonBody(req)));
          }
          if (url.pathname === '/api/rm/sentences/discard') return reply(res, 200, rmSent.discard(await jsonBody(req)));
          return reply(res, 404, { error: 'Recurso não disponível.' });
        }
      }

      if (req.method !== 'GET') {
        res.setHeader('allow', 'GET');
        return reply(res, 405, { error: 'Método não permitido. O código permanece somente leitura.' });
      }
      if (req.headers['transfer-encoding'] || (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0')) return reply(res, 400, { error: 'Corpo de requisição não permitido.' });
      const asset = assets.get(url.pathname);
      if (asset) {
        if (url.search) return reply(res, 400, { error: 'Parâmetros inválidos.' });
        res.writeHead(200, { 'content-type': asset.type });
        return res.end(asset.body);
      }
      if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida. Abra o endereço fornecido pelo terminal.' });

      if (rotasCooperacaoGet(req, res, url, eventosWeb)) return;

      if (url.pathname === '/api/apis/catalogo') return reply(res, 200, apisArea.catalogo());
      if (url.pathname === '/api/rm/apis/catalogo') return reply(res, 200, apisRmArea.catalogo());
      if (url.pathname === '/api/imports/dataset/status') return reply(res, 200, context.importStatus(querySingleParam(url, 'operation')));
      if (url.pathname === '/api/wcm/status') return reply(res, 200, context.wcmStatus(querySingleParam(url, 'operation')));
      if (url.pathname === '/api/diagrams/status') return reply(res, 200, context.diagramStatus(querySingleParam(url, 'operation')));
      if (url.pathname === '/api/forms/status') return reply(res, 200, context.formStatus(querySingleParam(url, 'operation')));
      if (url.pathname === '/api/artifacts/status') return reply(res, 200, context.artifactStatus(querySingleParam(url, 'operation')));
      if (url.pathname === '/api/exports/dataset/status') return reply(res, 200, context.exportStatus(querySingleParam(url, 'operation')));
      if (url.pathname === '/api/rm/sentences/status') return reply(res, 200, rmSent.status(querySingleParam(url, 'operation')));
      if (url.pathname === '/api/db/rm/table') {
        if ([...url.searchParams.keys()].some((key) => key !== 'name') || url.searchParams.getAll('name').length > 1) throw new ProjectError(400, 'Parâmetros inválidos.');
        return reply(res, 200, await dictionary.rmTable(url.searchParams.get('name')));
      }
      if (url.pathname === '/api/folders') return reply(res, 200, listFolders(queryPath(url)));
      if (url.pathname === '/api/tree') return reply(res, 200, await context.run(ctx, ({ project }) => project.tree(queryPath(url))));
      if (url.pathname === '/api/file') return reply(res, 200, await context.run(ctx, ({ project }) => project.file(queryPath(url))));
      if (url.pathname === '/api/diagram') return reply(res, 200, await context.run(ctx, ({ project }) => renderProjectDiagram(project.diagramFile(queryPath(url)))));

      if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
      if (url.pathname === '/api/context') return reply(res, 200, context.list());
      if (url.pathname === '/api/operations/history') return reply(res, 200, context.historyList());
      if (url.pathname === '/api/project') return reply(res, 200, await context.run(ctx, ({ project }) => ({ name: project.name, readOnly: false, codeReadOnly: true, diagramEditing: true, limits: PROJECT_LIMITS })));
      if (url.pathname === '/api/db/fluig') return reply(res, 200, dictionary.fluig());
      if (url.pathname === '/api/db/rm/tables') return reply(res, 200, await dictionary.rmTables());
      if (url.pathname === '/api/rm/servers') return reply(res, 200, rmServers.list());
      if (url.pathname === '/api/servers') return reply(res, 200, settings.list());
      if (url.pathname === '/api/alteracoes') return reply(res, 200, await context.run(ctx, ({ project }) => alteracoes(project)));
      if (url.pathname === '/api/processos') return reply(res, 200, await context.run(ctx, ({ project }) => processosDoProjeto(project)));
      return reply(res, 404, { error: 'Recurso não disponível.' });
    } catch (error) {
      if (error instanceof ProjectError) return reply(res, error.status, { error: error.message });
      const code = (error as NodeJS.ErrnoException).code;
      const status = code === 'ENOENT' || code === 'ENOTDIR' ? 404 : code === 'EACCES' || code === 'EPERM' || code === 'ELOOP' ? 403 : 500;
      return reply(res, status, { error: status === 404 ? 'Arquivo ou pasta não encontrado. Atualize a árvore.' : status === 403 ? 'Acesso não permitido.' : 'Não foi possível ler o projeto.' });
    }
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 1000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Não foi possível abrir a interface local.');
  origin = `http://127.0.0.1:${address.port}`;
  let closing: Promise<void> | undefined;
  return {
    url: `${origin}/#${token}`,
    close() {
      closing ??= (async () => {
        const disposing = context.close();
        const closingSim = simArea.close();
        eventosWeb.close();
        settings.close();
        rmServers.close();
        fluigSqlArea.close();
        apisArea.close();
        apisRmArea.close();
        await new Promise<void>((resolve, reject) => {
          server.close((error) => error ? reject(error) : resolve());
          server.closeAllConnections();
        });
        await disposing;
        await closingSim;
      })();
      return closing;
    },
  };
}
