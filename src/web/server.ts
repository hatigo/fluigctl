import { alteracoes } from './alteracoes.js';
import { eventosDaTela } from './events.js';
import { processosDaTela, processosDoProjeto, type ProcessosWebOptions } from './processos.js';
import { tarefasDaTela } from './tarefas.js';
import { perguntasDaTela } from './perguntas.js';
import { propostasDaTela, type PropostasDeps } from './propostas.js';
import { lerDiario, registrar as registrarNoDiario } from '../diario.js';
import { arquivoDaPolitica, gravarPolitica, lerPolitica, type Aprovacao } from '../politica.js';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { PROJECT_LIMITS, ProjectError } from './project.js';
import { listFolders } from './folders.js';
import { renderProjectDiagram } from './diagram.js';
import { serverSettings, type ServerOptions } from './servers.js';
import { type CatalogOptions } from './catalog.js';
import type { ImportOptions } from './dataset-import.js';
import type { ExportOptions } from './dataset-export.js';
import type { ArtifactOptions } from './artifact-export.js';
import type { FormOptions } from './form-export.js';
import type { DiagramOptions } from './diagram-export.js';
import type { WcmOptions } from './wcm-export.js';
import type { OperationHistoryOptions } from './operation-history.js';
import { acoesDeSolicitacao, type AcoesOptions } from './acoes-solicitacao.js';
import { datasetsNaTela, type DatasetWebOptions } from './dataset-web.js';
import { mudancasDoProjeto, type MudancasOptions } from './mudancas.js';
import { diagnostico, type DiagnosticoOptions } from './diagnostico.js';
import { consultasSalvas, sqlHistory, type BaseSql, type SqlHistoryOptions } from './sql-library.js';
import type { FormPreviewOptions } from './form-preview.js';
import { workspaceContext } from './context.js';
import { rmSettings, type RmServerOptions } from './rm-servers.js';
import { rmSentences, type RmSentenceOptions } from './rm-sentences.js';
import { dicionarioDaTela } from './db-dictionary.js';
import { apiExplorer, apiExplorerRm, type ApiExplorerOptions } from './api-explorer.js';
import { fluigSql, type FluigSqlOptions } from './fluig-sql.js';

const ASSETS = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/rm.js': ['rm.js', 'text/javascript; charset=utf-8'],
  '/import.js': ['import.js', 'text/javascript; charset=utf-8'],
  '/workbench.js': ['workbench.js', 'text/javascript; charset=utf-8'],
  '/operations.js': ['operations.js', 'text/javascript; charset=utf-8'],
  '/folders.js': ['folders.js', 'text/javascript; charset=utf-8'],
  '/source.js': ['source.js', 'text/javascript; charset=utf-8'],
  '/artifacts.js': ['artifacts.js', 'text/javascript; charset=utf-8'],
  '/diff.js': ['../diff.js', 'text/javascript; charset=utf-8'],
  '/sql.js': ['sql.js', 'text/javascript; charset=utf-8'],
  '/diag.js': ['diag.js', 'text/javascript; charset=utf-8'],
  '/atividade.js': ['atividade.js', 'text/javascript; charset=utf-8'],
  '/alteracoes.js': ['alteracoes.js', 'text/javascript; charset=utf-8'],
  '/processos.js': ['processos.js', 'text/javascript; charset=utf-8'],
  '/pendentes.js': ['pendentes.js', 'text/javascript; charset=utf-8'],
  '/apis.js': ['apis.js', 'text/javascript; charset=utf-8'],
  '/para-agente.js': ['para-agente.js', 'text/javascript; charset=utf-8'],
  '/sql-complete.js': ['../sql-complete.js', 'text/javascript; charset=utf-8'],
  '/tabela.js': ['../../rm/tabela.js', 'text/javascript; charset=utf-8'],
  '/xlsx.js': ['../../rm/xlsx.js', 'text/javascript; charset=utf-8'],
} as const;

function authenticated(req: IncomingMessage, token: string): boolean {
  const value = Buffer.from(req.headers.authorization ?? '');
  const expected = Buffer.from(`Bearer ${token}`);
  return value.length === expected.length && timingSafeEqual(value, expected);
}

function reply(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function queryPath(url: URL): string {
  if ([...url.searchParams.keys()].some((key) => key !== 'path') || url.searchParams.getAll('path').length > 1) {
    throw new ProjectError(400, 'Parâmetros inválidos.');
  }
  return url.searchParams.get('path') ?? '';
}

async function jsonBody(req: IncomingMessage, maxBytes = 16 * 1024): Promise<unknown> {
  if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) throw new ProjectError(415, 'Use application/json.');
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const finish = (error?: Error) => {
      clearTimeout(timer);
      req.removeListener('data', data);
      req.removeListener('end', end);
      req.removeListener('error', broken);
      req.removeListener('aborted', broken);
      if (error) { req.resume(); reject(error); }
    };
    const broken = () => finish(new ProjectError(400, 'Corpo interrompido.'));
    const data = (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) finish(new ProjectError(413, `Corpo acima de ${Math.floor(maxBytes / 1024)} KiB.`));
      else chunks.push(chunk);
    };
    const end = () => {
      finish();
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new ProjectError(400, 'JSON inválido.')); }
    };
    const timer = setTimeout(() => finish(new ProjectError(408, 'Tempo esgotado ao receber o corpo.')), 5000);
    req.on('data', data).once('end', end).once('error', broken).once('aborted', broken);
  });
}

export interface LocalWebApp {
  /** Token is in the fragment, never sent as a URL path/query or Referer. */
  url: string;
  close(): Promise<void>;
}

/** Code stays read-only; diagram editing is delegated to the existing scoped viewer. */
export async function startWebApp(root: string, options: { diagramStateDirectory?: string; sourceBackupDirectory?: string; servers?: ServerOptions; catalog?: CatalogOptions; exports?: ExportOptions; imports?: ImportOptions; artifacts?: ArtifactOptions; forms?: FormOptions; formPreview?: FormPreviewOptions; diagrams?: DiagramOptions; wcm?: WcmOptions; history?: OperationHistoryOptions; sqlHistory?: SqlHistoryOptions; diagnostico?: DiagnosticoOptions; acoes?: AcoesOptions; datasetWeb?: DatasetWebOptions; processos?: ProcessosWebOptions; mudancas?: MudancasOptions; propostas?: PropostasDeps; rm?: { servers?: RmServerOptions; sentences?: RmSentenceOptions }; fluigSql?: FluigSqlOptions; apis?: ApiExplorerOptions; apisRm?: ApiExplorerOptions & Parameters<typeof apiExplorerRm>[1] } = {}): Promise<LocalWebApp> {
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
  const salvas = consultasSalvas();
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
  const context = workspaceContext(root, settings, () => origin, options, rmSent);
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
      if (req.method === 'POST' && ['/api/exports/dataset/prepare', '/api/exports/dataset/execute', '/api/exports/dataset/discard'].includes(url.pathname)) {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        if (url.pathname.endsWith('/discard')) return reply(res, 200, context.discardExport(await jsonBody(req)));
        return reply(res, 200, await context.publication(req.headers['x-fluigctl-context'], url.pathname.endsWith('/prepare') ? 'prepare' : 'execute', () => jsonBody(req)));
      }
      if (req.method === 'POST' && ['/api/imports/dataset/list', '/api/imports/dataset/prepare', '/api/imports/dataset/execute', '/api/imports/dataset/discard'].includes(url.pathname)) {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        if (url.pathname.endsWith('/discard')) return reply(res, 200, context.discardImport(await jsonBody(req)));
        const action = url.pathname.endsWith('/list') ? 'list' : url.pathname.endsWith('/prepare') ? 'prepare' : 'execute';
        return reply(res, 200, await context.importDataset(req.headers['x-fluigctl-context'], action, () => jsonBody(req)));
      }
      if (req.method === 'POST' && ['/api/wcm/prepare', '/api/wcm/execute', '/api/wcm/discard'].includes(url.pathname)) {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        if (url.pathname.endsWith('/discard')) return reply(res, 200, context.discardWcm(await jsonBody(req)));
        const body = await jsonBody(req);
        return reply(res, 200, await (url.pathname.endsWith('/prepare') ? context.wcmPrepare(req.headers['x-fluigctl-context'], body) : context.wcmExecute(req.headers['x-fluigctl-context'], body)));
      }
      if (req.method === 'POST' && ['/api/diagrams/prepare', '/api/diagrams/execute', '/api/diagrams/discard'].includes(url.pathname)) {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        if (url.pathname.endsWith('/discard')) return reply(res, 200, context.discardDiagram(await jsonBody(req)));
        const body = await jsonBody(req);
        return reply(res, 200, await (url.pathname.endsWith('/prepare') ? context.diagramPrepare(req.headers['x-fluigctl-context'], body) : context.diagramExecute(req.headers['x-fluigctl-context'], body)));
      }
      if (req.method === 'POST' && ['/api/forms/preview', '/api/forms/preview/close'].includes(url.pathname)) {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        if (url.pathname.endsWith('/close')) { await context.closeFormPreview(); return reply(res, 200, { closed: true }); }
        return reply(res, 200, await context.formPreview(req.headers['x-fluigctl-context'], await jsonBody(req)));
      }
      if (req.method === 'POST' && ['/api/forms/prepare', '/api/forms/execute', '/api/forms/discard'].includes(url.pathname)) {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        if (url.pathname.endsWith('/discard')) return reply(res, 200, context.discardForm(await jsonBody(req)));
        const body = await jsonBody(req);
        return reply(res, 200, await (url.pathname.endsWith('/prepare') ? context.formPrepare(req.headers['x-fluigctl-context'], body) : context.formExecute(req.headers['x-fluigctl-context'], body)));
      }
      if (req.method === 'POST' && ['/api/artifacts/prepare', '/api/artifacts/execute', '/api/artifacts/discard'].includes(url.pathname)) {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        if (url.pathname.endsWith('/discard')) return reply(res, 200, context.discardArtifact(await jsonBody(req)));
        const body = await jsonBody(req);
        return reply(res, 200, await (url.pathname.endsWith('/prepare') ? context.artifactPrepare(req.headers['x-fluigctl-context'], body) : context.artifactExecute(req.headers['x-fluigctl-context'], body)));
      }
      if (req.method === 'POST' && url.pathname === '/api/source/save') {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        return reply(res, 200, await context.sourceSave(req.headers['x-fluigctl-context'], await jsonBody(req, 2 * 1024 * 1024)));
      }
      if (req.method === 'POST' && url.pathname === '/api/context') {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        return reply(res, 200, await context.select(await jsonBody(req)));
      }
      if (req.method === 'POST' && ['/api/catalog/datasets/list', '/api/catalog/datasets/prepare'].includes(url.pathname)) {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        return reply(res, 200, await context.run(req.headers['x-fluigctl-context'], async ({ catalog }) => {
          const body = await jsonBody(req);
          if (url.pathname.endsWith('/list')) context.validateServer(req.headers['x-fluigctl-context'], body);
          return url.pathname.endsWith('/list') ? catalog.list(body) : catalog.prepare(body);
        }));
      }
      if (req.method === 'POST' && ['/api/servers/test', '/api/servers/save'].includes(url.pathname)) {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        const body = await jsonBody(req);
        return reply(res, 200, await (url.pathname.endsWith('/save') ? settings.save(body) : settings.test(body)));
      }
      if (req.method === 'POST' && (url.pathname === '/api/fluig/sql/run' || url.pathname === '/api/fluig/sql/install')) {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        const contextHeader = req.headers['x-fluigctl-context'];
        if (url.pathname.endsWith('/run')) {
          const body = await jsonBody(req, 128 * 1024);
          return reply(res, 200, await context.run(contextHeader, async () => registrarSql('fluig', body, () => fluigSqlArea.run(body))));
        }
        return reply(res, 200, await context.run(contextHeader, async () => fluigSqlArea.install(await jsonBody(req))));
      }
      if (url.pathname === '/api/apis/catalogo' && req.method === 'GET') {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        return reply(res, 200, apisArea.catalogo());
      }
      if (url.pathname === '/api/rm/apis/catalogo' && req.method === 'GET') {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        return reply(res, 200, apisRmArea.catalogo());
      }
      if (req.method === 'POST' && url.pathname === '/api/rm/apis/chamar') {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        const contextHeader = req.headers['x-fluigctl-context'];
        const body = await jsonBody(req, 1536 * 1024);
        return reply(res, 200, await context.run(contextHeader, async () => apisRmArea.chamar(body)));
      }
      if (req.method === 'POST' && url.pathname === '/api/apis/chamar') {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        const contextHeader = req.headers['x-fluigctl-context'];
        const body = await jsonBody(req, 1536 * 1024);
        return reply(res, 200, await context.run(contextHeader, async () => apisArea.chamar(body)));
      }
      if (req.method === 'POST' && url.pathname === '/api/atividade') {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        const b = await jsonBody(req, 4 * 1024);
        const campos = b && typeof b === 'object' && !Array.isArray(b) ? b as Record<string, unknown> : undefined;
        if (!campos || Object.keys(campos).some((k) => !['desde', 'geracao', 'limite'].includes(k))) throw new ProjectError(400, 'Campos inválidos.');
        const inteiro = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER ? v : undefined);
        if ((campos['desde'] !== undefined && inteiro(campos['desde']) === undefined) || (campos['limite'] !== undefined && inteiro(campos['limite']) === undefined) || (campos['geracao'] !== undefined && (typeof campos['geracao'] !== 'string' || campos['geracao'].length > 40))) throw new ProjectError(400, 'Campos inválidos.');
        return reply(res, 200, lerDiario({ ...(campos['desde'] === undefined ? {} : { desde: inteiro(campos['desde'])! }), ...(typeof campos['geracao'] === 'string' ? { geracao: campos['geracao'] } : {}), ...(campos['limite'] === undefined ? {} : { limite: inteiro(campos['limite'])! }) }));
      }
      if (req.method === 'POST' && url.pathname.startsWith('/api/tarefas/')) {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        const corpo = () => jsonBody(req, 16 * 1024);
        if (url.pathname === '/api/tarefas/listar') return reply(res, 200, tarefasWeb.listar(await corpo()));
        if (url.pathname === '/api/tarefas/cancelar') { const r = tarefasWeb.cancelar(await corpo()); eventosWeb.notificar('pendentes'); eventosWeb.notificar('atividade'); return reply(res, 200, r); }
        if (url.pathname === '/api/tarefas/criar') { const r = await context.run(req.headers['x-fluigctl-context'], async ({ project }) => tarefasWeb.criar(project, await corpo())); eventosWeb.notificar('pendentes'); eventosWeb.notificar('atividade'); return reply(res, 200, r); }
      }
      if (req.method === 'POST' && url.pathname.startsWith('/api/perguntas/')) {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        const corpo = () => jsonBody(req, 4 * 1024);
        if (url.pathname === '/api/perguntas/listar') return reply(res, 200, perguntasWeb.listar(await corpo()));
        if (url.pathname === '/api/perguntas/limpar') { const r = perguntasWeb.limpar(await corpo()); eventosWeb.notificar('pendentes'); return reply(res, 200, r); }
        if (url.pathname === '/api/perguntas/responder') { const r = perguntasWeb.responder(await corpo()); eventosWeb.notificar('pendentes'); eventosWeb.notificar('atividade'); return reply(res, 200, r); }
        if (url.pathname === '/api/perguntas/dispensar') { const r = perguntasWeb.dispensar(await corpo()); eventosWeb.notificar('pendentes'); eventosWeb.notificar('atividade'); return reply(res, 200, r); }
      }
      if (req.method === 'POST' && url.pathname.startsWith('/api/processos/')) {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        const contextHeader = req.headers['x-fluigctl-context'];
        const corpo = () => jsonBody(req, 4 * 1024);
        if (url.pathname === '/api/processos/listar') { const b = await corpo(); return reply(res, 200, await context.run(contextHeader, ({ project }) => processosWeb.listar(project, b))); }
        if (url.pathname === '/api/processos/conferir') { const b = await corpo(); return reply(res, 200, await context.run(contextHeader, ({ project }) => processosWeb.conferir(project, b))); }
      }
      if (req.method === 'POST' && url.pathname === '/api/politica') {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        const b = await jsonBody(req, 1024);
        const campos = b && typeof b === 'object' && !Array.isArray(b) ? b as Record<string, unknown> : undefined;
        if (!campos || Object.keys(campos).some((k) => k !== 'aprovacao') || !['nenhuma', 'producao', 'todas'].includes(String(campos['aprovacao']))) throw new ProjectError(400, 'Política inválida: use producao, todas ou nenhuma.');
        const aprovacao = campos['aprovacao'] as Aprovacao;
        gravarPolitica({ aprovacao });
        registrarNoDiario({ ator: 'tela', comando: 'Política · alterar', efeito: 'config', simulacao: false, projeto: root, args: aprovacao, estado: 'ok' });
        eventosWeb.notificar('politica');
        eventosWeb.notificar('atividade');
        return reply(res, 200, { aprovacao, arquivo: arquivoDaPolitica() });
      }
      if (req.method === 'POST' && url.pathname.startsWith('/api/propostas/')) {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        const contextHeader = req.headers['x-fluigctl-context'];
        const corpo = () => jsonBody(req, 16 * 1024);
        if (url.pathname === '/api/propostas/listar') { const b = await corpo(); return reply(res, 200, await context.run(contextHeader, async ({ project }) => propostasWeb.listar(b, project))); }
        if (url.pathname === '/api/propostas/revisao') { const b = await corpo(); return reply(res, 200, await context.run(contextHeader, ({ project }) => propostasWeb.revisao(project, b))); }
        if (url.pathname === '/api/propostas/limpar') { const r = propostasWeb.limpar(await corpo()); eventosWeb.notificar('pendentes'); return reply(res, 200, r); }
        if (url.pathname === '/api/propostas/recusar') { const r = propostasWeb.recusar(await corpo()); eventosWeb.notificar('pendentes'); eventosWeb.notificar('atividade'); return reply(res, 200, r); }
        if (url.pathname === '/api/propostas/ajustar') { const r = propostasWeb.ajustar(await corpo()); eventosWeb.notificar('pendentes'); eventosWeb.notificar('atividade'); return reply(res, 200, r); }
        if (url.pathname === '/api/propostas/executar') { const r = await context.run(contextHeader, async ({ project }) => propostasWeb.executar(project, await corpo())); eventosWeb.notificar('pendentes'); eventosWeb.notificar('atividade'); return reply(res, 200, r); }
      }
      if (req.method === 'POST' && url.pathname.startsWith('/api/diag/')) {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        const contextHeader = req.headers['x-fluigctl-context'];
        const corpo = () => jsonBody(req, 16 * 1024);
        if (url.pathname === '/api/diag/regras') { await corpo(); return reply(res, 200, diag.regras()); }
        if (url.pathname === '/api/diag/lint') return reply(res, 200, await context.run(contextHeader, async ({ project }) => diag.lint(project, await corpo())));
        if (url.pathname === '/api/diag/lint-arquivo') return reply(res, 200, await context.run(contextHeader, async ({ project }) => diag.lintArquivo(project, await corpo())));
        if (url.pathname === '/api/diag/usos') return reply(res, 200, await context.run(contextHeader, async ({ project }) => diag.usos(project, await corpo())));
        if (url.pathname === '/api/diag/comparar') return reply(res, 200, await context.run(contextHeader, async () => diag.comparar(await corpo())));
        if (url.pathname === '/api/diag/diferenca') return reply(res, 200, await context.run(contextHeader, async () => diag.diferenca(await corpo())));
        if (url.pathname === '/api/diag/log') return reply(res, 200, await context.run(contextHeader, async () => diag.log(await corpo())));
        if (url.pathname === '/api/diag/fila') return reply(res, 200, await context.run(contextHeader, async () => diag.fila(await corpo())));
        if (url.pathname === '/api/diag/saude') return reply(res, 200, await context.run(contextHeader, async () => diag.saude(await corpo())));
        if (url.pathname === '/api/diag/resumo-log') return reply(res, 200, await context.run(contextHeader, async () => diag.resumoDoLog(await corpo())));
        if (url.pathname === '/api/diag/etapas') return reply(res, 200, await context.run(contextHeader, async () => acoesSolicitacao.etapas(await corpo())));
        if (url.pathname === '/api/diag/acao') return reply(res, 200, await context.run(contextHeader, async () => acoesSolicitacao.acao(await corpo())));
        if (url.pathname === '/api/diag/datasets') return reply(res, 200, await context.run(contextHeader, async () => datasetsWeb.lista(await corpo())));
        if (url.pathname === '/api/diag/dataset') return reply(res, 200, await context.run(contextHeader, async () => datasetsWeb.rodar(await corpo())));
        if (url.pathname === '/api/diag/mudancas') return reply(res, 200, await context.run(contextHeader, async ({ project }) => mudancasWeb.listar(project, await corpo())));
        if (url.pathname === '/api/diag/pastas') return reply(res, 200, await context.run(contextHeader, async () => mudancasWeb.pastas(await corpo())));
        if (url.pathname === '/api/diag/publicar') return reply(res, 200, await context.run(contextHeader, async ({ project }) => mudancasWeb.executar(project, await corpo())));
        if (url.pathname === '/api/diag/busca') return reply(res, 200, await context.run(contextHeader, async () => diag.busca(await corpo())));
        if (url.pathname === '/api/diag/solicitacao') return reply(res, 200, await context.run(contextHeader, async ({ project }) => diag.solicitacao(project, await corpo())));
        return reply(res, 404, { error: 'Recurso não disponível.' });
      }
      if (req.method === 'POST' && url.pathname.startsWith('/api/sql/')) {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        const contextHeader = req.headers['x-fluigctl-context'];
        if (url.pathname === '/api/sql/history') { await jsonBody(req, 1024); return reply(res, 200, { entries: sqlHist.list() }); }
        if (url.pathname === '/api/sql/history/clear') { await jsonBody(req, 1024); sqlHist.clear(); return reply(res, 200, { entries: [] }); }
        if (url.pathname === '/api/sql/saved/list') { await jsonBody(req, 1024); return reply(res, 200, await context.run(contextHeader, async ({ project }) => salvas.list(project))); }
        if (url.pathname === '/api/sql/saved/read') return reply(res, 200, await context.run(contextHeader, async ({ project }) => salvas.read(project, await jsonBody(req, 4096))));
        if (url.pathname === '/api/sql/saved/save') return reply(res, 200, await context.run(contextHeader, async ({ project }) => salvas.save(project, await jsonBody(req, 256 * 1024))));
        return reply(res, 404, { error: 'Recurso não disponível.' });
      }
      if (req.method === 'POST' && url.pathname.startsWith('/api/rm/')) {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        const contextHeader = req.headers['x-fluigctl-context'];
        if (url.pathname === '/api/rm/servers/test' || url.pathname === '/api/rm/servers/save') {
          const body = await jsonBody(req);
          return reply(res, 200, await (url.pathname.endsWith('/save') ? rmServers.save(body) : rmServers.test(body)));
        }
        if (url.pathname === '/api/rm/sentences/list') return reply(res, 200, await context.run(contextHeader, async () => rmSent.list(await jsonBody(req))));
        if (url.pathname === '/api/rm/sentences/read') return reply(res, 200, await context.run(contextHeader, async ({ project }) => rmSent.read(project, await jsonBody(req))));
        if (url.pathname === '/api/rm/sentences/run') return reply(res, 200, await context.run(contextHeader, async () => rmSent.run(await jsonBody(req))));
        if (url.pathname === '/api/rm/sql/run') {
          const body = await jsonBody(req, 128 * 1024);
          return reply(res, 200, await context.run(contextHeader, async () => registrarSql('rm', body, () => rmSent.runSql(body))));
        }
        if (url.pathname === '/api/rm/sentences/local') return reply(res, 200, await context.run(contextHeader, async ({ project }) => rmSent.local(project, await jsonBody(req))));
        if (url.pathname === '/api/rm/sentences/prepare' || url.pathname === '/api/rm/sentences/execute') {
          return reply(res, 200, await context.rmPublication(contextHeader, url.pathname.endsWith('/prepare') ? 'prepare' : 'execute', () => jsonBody(req)));
        }
        if (url.pathname === '/api/rm/sentences/discard') return reply(res, 200, rmSent.discard(await jsonBody(req)));
        return reply(res, 404, { error: 'Recurso não disponível.' });
      }
      if (req.method === 'POST' && ['/api/diagram/open', '/api/diagram/close'].includes(url.pathname)) {
        if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
        if (req.headers.origin !== origin) return reply(res, 403, { error: 'A operação exige a origem desta página.' });
        if (req.headers['transfer-encoding'] || (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0')) return reply(res, 400, { error: 'Corpo de requisição não permitido.' });
        if (url.pathname === '/api/diagram/open') return reply(res, 200, await context.run(req.headers['x-fluigctl-context'], ({ editors }) => editors.open(queryPath(url))));
        if ([...url.searchParams.keys()].some((key) => key !== 'session') || url.searchParams.getAll('session').length !== 1 || !/^[a-f0-9]{32}$/.test(url.searchParams.get('session') ?? '')) throw new ProjectError(400, 'Sessão do diagrama inválida.');
        await context.run(req.headers['x-fluigctl-context'], ({ editors }) => editors.close(url.searchParams.get('session')!));
        return reply(res, 200, { ok: true });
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
      if (url.pathname === '/api/imports/dataset/status') {
        if ([...url.searchParams.keys()].some((key) => key !== 'operation') || url.searchParams.getAll('operation').length !== 1) throw new ProjectError(400, 'Parâmetros inválidos.');
        return reply(res, 200, context.importStatus(url.searchParams.get('operation')!));
      }
      if (url.pathname === '/api/wcm/status') {
        if ([...url.searchParams.keys()].some((key) => key !== 'operation') || url.searchParams.getAll('operation').length !== 1) throw new ProjectError(400, 'Parâmetros inválidos.');
        return reply(res, 200, context.wcmStatus(url.searchParams.get('operation')!));
      }
      if (url.pathname === '/api/diagrams/status') {
        if ([...url.searchParams.keys()].some((key) => key !== 'operation') || url.searchParams.getAll('operation').length !== 1) throw new ProjectError(400, 'Parâmetros inválidos.');
        return reply(res, 200, context.diagramStatus(url.searchParams.get('operation')!));
      }
      if (url.pathname === '/api/forms/status') {
        if ([...url.searchParams.keys()].some((key) => key !== 'operation') || url.searchParams.getAll('operation').length !== 1) throw new ProjectError(400, 'Parâmetros inválidos.');
        return reply(res, 200, context.formStatus(url.searchParams.get('operation')!));
      }
      if (url.pathname === '/api/artifacts/status') {
        if ([...url.searchParams.keys()].some((key) => key !== 'operation') || url.searchParams.getAll('operation').length !== 1) throw new ProjectError(400, 'Parâmetros inválidos.');
        return reply(res, 200, context.artifactStatus(url.searchParams.get('operation')!));
      }
      if (url.pathname === '/api/exports/dataset/status') {
        if ([...url.searchParams.keys()].some((key) => key !== 'operation') || url.searchParams.getAll('operation').length !== 1) throw new ProjectError(400, 'Parâmetros inválidos.');
        return reply(res, 200, context.exportStatus(url.searchParams.get('operation')!));
      }
      if (url.pathname === '/api/context') {
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        return reply(res, 200, context.list());
      }
      if (url.pathname === '/api/operations/history') {
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        return reply(res, 200, context.historyList());
      }
      if (url.pathname === '/api/folders') return reply(res, 200, listFolders(queryPath(url)));
      if (url.pathname === '/api/project') {
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        return reply(res, 200, await context.run(req.headers['x-fluigctl-context'], ({ project }) => ({ name: project.name, readOnly: false, codeReadOnly: true, diagramEditing: true, limits: PROJECT_LIMITS })));
      }
      if (url.pathname === '/api/db/fluig' || url.pathname === '/api/db/rm/tables') {
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        return reply(res, 200, url.pathname === '/api/db/fluig' ? dictionary.fluig() : await dictionary.rmTables());
      }
      if (url.pathname === '/api/db/rm/table') {
        if ([...url.searchParams.keys()].some((key) => key !== 'name') || url.searchParams.getAll('name').length > 1) throw new ProjectError(400, 'Parâmetros inválidos.');
        return reply(res, 200, await dictionary.rmTable(url.searchParams.get('name')));
      }
      if (url.pathname === '/api/rm/servers') {
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        return reply(res, 200, rmServers.list());
      }
      if (url.pathname === '/api/rm/sentences/status') {
        if ([...url.searchParams.keys()].some((key) => key !== 'operation') || url.searchParams.getAll('operation').length !== 1) throw new ProjectError(400, 'Parâmetros inválidos.');
        return reply(res, 200, rmSent.status(url.searchParams.get('operation')!));
      }
      if (url.pathname === '/api/servers') {
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        return reply(res, 200, settings.list());
      }
      if (url.pathname === '/api/politica') {
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        const p = lerPolitica();
        return reply(res, 200, { aprovacao: p.aprovacao, arquivo: arquivoDaPolitica() });
      }
      if (url.pathname === '/api/events') {
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        eventosWeb.conectar(req, res);
        return;
      }
      if (url.pathname === '/api/alteracoes') {
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        return reply(res, 200, await context.run(req.headers['x-fluigctl-context'], ({ project }) => alteracoes(project)));
      }
      if (url.pathname === '/api/processos') {
        if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
        return reply(res, 200, await context.run(req.headers['x-fluigctl-context'], ({ project }) => processosDoProjeto(project)));
      }
      if (url.pathname === '/api/tree') return reply(res, 200, await context.run(req.headers['x-fluigctl-context'], ({ project }) => project.tree(queryPath(url))));
      if (url.pathname === '/api/file') return reply(res, 200, await context.run(req.headers['x-fluigctl-context'], ({ project }) => project.file(queryPath(url))));
      if (url.pathname === '/api/diagram') return reply(res, 200, await context.run(req.headers['x-fluigctl-context'], ({ project }) => renderProjectDiagram(project.diagramFile(queryPath(url)))));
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
      })();
      return closing;
    },
  };
}
