import { ErroFluigctl } from '../errors.js';
import { mensagemDoEnvelope } from './rest.js';

/**
 * As rotas que as telas Datasets (/portal/p/1/wcmdatasetpage) e Agendador de
 * Tarefas (/pagejobscheduler) do painel usam, mais o histórico de versões da
 * REST v2 e a estrutura que o app móvel lê. Nenhuma é documentada pela TOTVS:
 * vieram do fluig-mcp, que as tirou do WAR e do app, e foram conferidas no
 * homolog do Sebrae AM. Podem mudar entre versões do Fluig.
 */

export interface Sessao {
  url: string;
  cookie: string;
}

interface Resposta {
  status: number;
  texto: string;
  json: unknown;
}

async function pedir(s: Sessao, caminho: string, init: { method?: string; corpo?: unknown } = {}): Promise<Resposta> {
  const headers: Record<string, string> = { cookie: s.cookie, accept: 'application/json' };
  if (init.corpo !== undefined) headers['content-type'] = 'application/json;charset=UTF-8';
  const r = await fetch(`${s.url}${caminho}`, {
    method: init.method ?? 'GET',
    headers,
    redirect: 'manual',
    ...(init.corpo === undefined ? {} : { body: JSON.stringify(init.corpo) }),
  });
  const texto = await r.text();
  let json: unknown;
  try {
    json = texto.trim() === '' ? undefined : JSON.parse(texto);
  } catch {
    json = undefined;
  }
  return { status: r.status, texto, json };
}

/** A mensagem de erro que o Fluig mandou, nos dois formatos de erro destas rotas. */
function motivo(r: Resposta): string {
  const v2 = r.json as { message?: unknown; detailedMessage?: unknown; code?: unknown } | undefined;
  const doEnvelope = mensagemDoEnvelope(r.texto);
  const texto =
    doEnvelope ??
    (typeof v2?.detailedMessage === 'string' && v2.detailedMessage ? v2.detailedMessage : undefined) ??
    (typeof v2?.message === 'string' && v2.message ? v2.message : undefined) ??
    (typeof v2?.code === 'string' ? v2.code : undefined) ??
    (r.texto.trim() === '' ? 'resposta vazia' : r.texto.trim().slice(0, 300));
  return `${texto} (HTTP ${r.status})`;
}

function exigirJson<T>(r: Resposta, contexto: string): T {
  // 3xx aqui é a tela de login (sessão recusada); 404 é Fluig sem a rota.
  if (r.status >= 300 || r.json === undefined) {
    const semRota = r.status === 404 ? ' — este Fluig não tem a rota (versão antiga?)' : '';
    throw new ErroFluigctl(`o servidor não devolveu ${contexto}: ${motivo(r)}${semRota}`, 7);
  }
  return r.json as T;
}

function exigir2xx(r: Resposta, contexto: string): void {
  if (r.status < 200 || r.status >= 300) throw new ErroFluigctl(`o servidor recusou ${contexto}: ${motivo(r)}`, 7);
  // As rotas do agendador respondem 200 com o envelope de erro dentro.
  if ((r.json as { content?: unknown } | undefined)?.content === 'ERROR') {
    throw new ErroFluigctl(`o servidor recusou ${contexto}: ${motivo(r)}`, 7);
  }
}

// ── Datasets (tela Datasets do painel) ─────────────────────────────────────

export type TipoDataset = 'CUSTOM' | 'GENERATED' | 'BUILTIN';
export const TIPOS_DATASET: readonly TipoDataset[] = ['CUSTOM', 'GENERATED', 'BUILTIN'];

/** Uma linha da tela Datasets. Os nomes são os do servidor. */
export interface DatasetAdmin {
  datasetId: string;
  datasetDescription?: string;
  type?: string;
  active?: boolean;
  draft?: boolean;
  /** "Sincronizar com o servidor": metade do agendamento; a outra metade é o job no Quartz. */
  serverOffline?: boolean;
  mobileCache?: boolean;
  offlineMobileCache?: boolean;
  updateInterval?: number;
  lastRemoteSync?: number;
  lastReset?: number;
  jobLastExecution?: string;
  jobNextExecution?: string;
  syncStatusSuccess?: boolean;
  syncStatusWarning?: boolean;
  syncStatusError?: boolean;
  syncDetails?: string;
}

/**
 * Lista os datasets como a tela os mostra, página por página. `search` vai ao
 * servidor e casa id ou descrição, sem diferenciar maiúsculas.
 *
 * Sem os três `type` o servidor devolve só parte; pedir `fields` devolve itens
 * vazios (`{}`) — por isso a rota vem inteira, sem o código (`datasetImpl`, que
 * só vem com `expand`).
 */
export async function listarDatasetsAdmin(
  s: Sessao,
  o: { search?: string | undefined; tipos?: readonly TipoDataset[] | undefined } = {},
): Promise<DatasetAdmin[]> {
  const todos: DatasetAdmin[] = [];
  for (let pagina = 1; pagina <= 100; pagina++) {
    const qs = new URLSearchParams({ order: 'datasetId', page: String(pagina), pageSize: '500' });
    for (const t of o.tipos?.length ? o.tipos : TIPOS_DATASET) qs.append('type', t);
    if (o.search) qs.set('search', o.search);
    const r = exigirJson<{ items?: DatasetAdmin[]; hasNext?: boolean }>(await pedir(s, `/dataset/api/v1/datasets?${qs}`), 'a lista de datasets');
    todos.push(...(r.items ?? []).filter((d) => typeof d?.datasetId === 'string'));
    if (!r.hasNext) break;
  }
  return todos;
}

/** A linha de um dataset pelo id exato, ou `undefined` (com os parecidos que a busca achou). */
export async function lerDatasetAdmin(s: Sessao, id: string): Promise<{ dataset?: DatasetAdmin; parecidos: string[] }> {
  const achados = await listarDatasetsAdmin(s, { search: id });
  const dataset = achados.find((d) => d.datasetId === id);
  return { ...(dataset ? { dataset } : {}), parecidos: achados.map((d) => d.datasetId).slice(0, 5) };
}

/**
 * Ativa ou desativa. Desativar é LÓGICO (o dataset fica, com active=false) e
 * não tem a ver com agendamento: isto não mexe em serverOffline.
 */
export async function mudarAtivo(s: Sessao, id: string, ativo: boolean): Promise<void> {
  const caminho = `/dataset/api/v1/datasets/${ativo ? 'active' : 'disable'}/${encodeURIComponent(id)}`;
  exigir2xx(await pedir(s, caminho, { method: 'PUT' }), `${ativo ? 'ativar' : 'desativar'} o dataset "${id}"`);
}

// ── Estrutura (a rota do app móvel) ─────────────────────────────────────────

export interface CampoEstrutura {
  fieldName: string;
  dataType: string;
}

export interface EstruturaDataset {
  datasetId: string;
  tipo?: string;
  campos: CampoEstrutura[];
}

/** Colunas e tipos. Dataset que não existe responde 500 com NullPointerException: quem chama decide o que dizer. */
export async function lerEstrutura(s: Sessao, id: string): Promise<EstruturaDataset> {
  const r = await pedir(s, `/api/public/ecm/dataset/datasetStructure/${encodeURIComponent(id)}`);
  const corpo = exigirJson<{ content?: { datasetId?: string; datasetType?: string; fields?: CampoEstrutura[] } | string }>(r, `a estrutura do dataset "${id}"`);
  const c = corpo.content;
  if (!c || typeof c !== 'object' || !Array.isArray(c.fields)) {
    throw new ErroFluigctl(`o servidor não devolveu a estrutura do dataset "${id}": ${motivo(r)}`, 7);
  }
  return {
    datasetId: c.datasetId ?? id,
    ...(c.datasetType ? { tipo: c.datasetType } : {}),
    campos: c.fields.filter((f) => typeof f?.fieldName === 'string').map((f) => ({ fieldName: f.fieldName, dataType: String(f.dataType ?? '') })),
  };
}

// ── Histórico de versões (REST v2) ──────────────────────────────────────────

export interface VersaoDataset {
  version: number;
  status?: string;
  userName?: string;
  updateTime?: number;
  datasetDescription?: string;
  datasetImpl?: string;
}

/**
 * Uma página do histórico, a versão mais nova primeiro.
 *
 * A rota não aplica `fields` nem `expand`: cada item traz o código inteiro, e
 * por isso as páginas são pequenas. Dataset que não existe vem como lista vazia.
 */
export async function lerHistorico(s: Sessao, id: string, pagina: number, tamanho: number): Promise<{ versoes: VersaoDataset[]; temMais: boolean }> {
  const qs = new URLSearchParams({ datasetId: id, order: '-version', page: String(pagina), pageSize: String(tamanho) });
  const r = exigirJson<{ items?: VersaoDataset[]; hasNext?: boolean }>(await pedir(s, `/dataset/api/v2/dataset-history?${qs}`), `o histórico do dataset "${id}"`);
  return { versoes: (r.items ?? []).filter((v) => Number.isInteger(v?.version)), temMais: r.hasNext === true };
}

/**
 * Há rascunho não publicado (o editor da tela Datasets guarda rascunho)? É a
 * validação que a tela faz antes de restaurar. `undefined` quando o servidor
 * não respondeu — inclusive dataset que não existe, que vem como HTTP 500.
 */
export async function temRascunho(s: Sessao, id: string): Promise<boolean | undefined> {
  const r = await pedir(s, `/dataset/api/v2/dataset-history/restore/validation?${new URLSearchParams({ datasetId: id })}`);
  if (r.status !== 200) return undefined;
  const d = (r.json as { draft?: unknown } | undefined)?.draft;
  return typeof d === 'boolean' ? d : undefined;
}

/** Volta o código para uma versão do histórico; a versão atual continua lá. Responde 201 (a especificação diz 202). */
export async function restaurarVersao(s: Sessao, id: string, versao: number): Promise<void> {
  const qs = new URLSearchParams({ datasetId: id, version: String(versao) });
  exigir2xx(await pedir(s, `/dataset/api/v2/dataset-history/restore?${qs}`, { method: 'POST' }), `restaurar o dataset "${id}" para a versão ${versao}`);
}

// ── Agendador de tarefas ────────────────────────────────────────────────────

/** jobTypeInt da Sincronização de Dataset. */
export const JOB_SINCRONIZACAO_DE_DATASET = 23;

export interface Job {
  jobId: string;
  description?: string;
  lastExecution?: string;
  nextExecution?: string;
  /** O nome do tipo, no idioma do servidor. */
  jobType?: string;
  /** O número do tipo: é ele que delete pede. */
  jobTypeInt: number;
}

/**
 * O job de sincronização é deste dataset? O id que o Fluig dá a um job criado
 * pela tela é "datasetId:<id><data de criação>" ("datasetId:ds_xThu Oct 29
 * 15:58:15 BOT 2026"), mas há job de sincronização cujo id é só o do dataset
 * (visto no homolog do AM). O filtro `datasetId` da rota só acha o primeiro
 * formato, por isso a lista vem inteira e o filtro é este.
 */
export function jobDoDataset(j: Job, datasetId: string): boolean {
  if (j.jobTypeInt !== JOB_SINCRONIZACAO_DE_DATASET) return false;
  if (j.jobId === datasetId) return true;
  const escapado = datasetId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // A data começa pelo dia da semana: "ds_sync" não pega "datasetId:ds_syncPerfilRMThu ...".
  return new RegExp(`^datasetId:${escapado}[A-Z][a-z]{2} [A-Z][a-z]{2} \\d`).test(j.jobId);
}

/** Os jobs do agendador; com `datasetId`, só os de sincronização daquele dataset. */
export async function listarJobs(s: Sessao, datasetId?: string): Promise<Job[]> {
  const todos: Job[] = [];
  for (let pagina = 1; pagina <= 50; pagina++) {
    const qs = new URLSearchParams({ _search: 'false', rows: '200', page: String(pagina), sidx: '', sord: 'asc' });
    const r = exigirJson<{ invdata?: Job[]; totalpages?: number }>(await pedir(s, `/ecm/api/rest/ecm/jobscheduler/getJobs?${qs}`), 'a lista de jobs do agendador');
    todos.push(...(r.invdata ?? []).filter((j) => typeof j?.jobId === 'string').map((j) => ({ ...j, jobTypeInt: Number(j.jobTypeInt) })));
    if (pagina >= Number(r.totalpages ?? 1)) break;
  }
  return datasetId ? todos.filter((j) => jobDoDataset(j, datasetId)) : todos;
}

export async function adicionarJob(s: Sessao, j: { descricao: string; cron: string; datasetId: string }): Promise<void> {
  const corpo = { description: j.descricao, expression: j.cron, jobType: String(JOB_SINCRONIZACAO_DE_DATASET), datasetId: j.datasetId };
  exigir2xx(await pedir(s, '/ecm/api/rest/ecm/jobscheduler/addJob/', { method: 'POST', corpo }), `criar o job de "${j.datasetId}"`);
}

export async function rodarJob(s: Sessao, j: Job): Promise<void> {
  exigir2xx(
    await pedir(s, '/ecm/api/rest/ecm/jobscheduler/runJob', { method: 'POST', corpo: [j.jobId] }),
    `disparar o job "${j.jobId}"`,
  );
}

/** Sem o jobType o servidor responde NullPointerException: ele vem sempre da listagem. */
export async function apagarJob(s: Sessao, j: Job): Promise<void> {
  exigir2xx(
    await pedir(s, '/ecm/api/rest/ecm/jobscheduler/deleteJob/', { method: 'DELETE', corpo: { toDelete: [{ jobId: j.jobId, jobType: j.jobTypeInt }] } }),
    `apagar o job "${j.jobId}"`,
  );
}

// A tela datasetsync envia o cadastro inteiro ao alterar serverOffline ou limpar o cache.
export async function cadastroSync(s: Sessao, id: string) {
  const qs = new URLSearchParams({ datasetIds: id });
  const r = exigirJson<{ content?: DatasetAdmin[] }>(await pedir(s, `/api/public/ecm/dataset/editable?${qs}`), 'o cadastro para sincronização');
  const d = Array.isArray(r?.content) && r.content.find(item => item?.datasetId === id);
  if (!d || typeof d.serverOffline !== 'boolean') throw new ErroFluigctl(`Cadastro de sincronização indisponível para "${id}".`, 7);
  return d;
}

export const ACOES_SYNC = ['sync', 'sync-enable', 'sync-disable', 'sync-reset'] as const;
export type AcaoSync = typeof ACOES_SYNC[number];

export async function enviarSync(s: Sessao, d: DatasetAdmin, acao: AcaoSync) {
  const rota = acao === 'sync' ? 'datasetSync' : acao === 'sync-reset' ? 'resetCache' : 'updateServerSync';
  const corpo = acao === 'sync' ? { datasetId: d.datasetId }
    : acao === 'sync-reset' ? d : { ...d, serverOffline: acao === 'sync-enable' };
  const r = await pedir(s, '/ecm/api/rest/ecm/dataset/' + rota, { method: 'POST', corpo });
  exigir2xx(r, rota);
  if ((r.texto.trim() && r.json === undefined) || r.json === false || (r.json as { content?: unknown } | null)?.content === false) {
    throw new ErroFluigctl(`O servidor não confirmou ${rota}.`, 7);
  }
  if (rota === 'updateServerSync' && (await cadastroSync(s, d.datasetId)).serverOffline !== (acao === 'sync-enable')) {
    throw new ErroFluigctl('O servidor não confirmou a alteração de serverOffline.', 7);
  }
}
