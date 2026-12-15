import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import {
  ACOES_SYNC, cadastroSync, enviarSync, type AcaoSync,
  lerDatasetAdmin,
  lerEstrutura,
  lerHistorico,
  listarDatasetsAdmin,
  listarJobs,
  mudarAtivo,
  restaurarVersao,
  temRascunho,
  TIPOS_DATASET,
  type CampoEstrutura,
  type DatasetAdmin,
  type Job,
  type Sessao,
  type TipoDataset,
  type VersaoDataset,
} from '../fluig/dataset-admin-rest.js';
import { datasetClient, loadDataset } from '../fluig/dataset-service.js';
import { login } from '../fluig/session.js';
import { confirmProduction, type PromptSenha } from '../guard.js';
import { promptPassword } from '../prompt.js';
import { emitirJson, saidaJson } from '../saida-json.js';
import { semControle } from '../saida-segura.js';
import { gravaBackup } from './push-dataset.js';

/**
 * Administração de datasets sem a tela Datasets do painel: listar, ver a
 * estrutura e o estado (ativo, rascunho, agendamento), o histórico de versões,
 * restaurar uma versão, ativar, desativar e apagar. As escritas passam pelo
 * porteiro de produção e são conferidas relendo o servidor.
 */

export const SUBCOMANDOS_DATASET_ADMIN = [...ACOES_SYNC, 'ls', 'structure', 'info', 'history', 'draft-check', 'restore', 'enable', 'disable', 'delete'];

export const USO_DATASET_ADMIN = `  fluigctl dataset ls --server <nome> [--search texto] [--type custom|generated|builtin] [--json]
      os datasets do servidor como a tela Datasets mostra: id, tipo, ativo, sincronização no servidor e descrição.
      --search casa id ou descrição (sem diferenciar maiúsculas)

  fluigctl dataset structure <id> --server <nome> [--allow-run] [--json]
      as colunas e os tipos, pela rota do app móvel. Para dataset customizado sem defineStructure o servidor devolve colunas
      mesmo assim, e não está provado que não roda o createDataset para isso: o fluigctl recusa, a não ser com --allow-run

  fluigctl dataset info <id> --server <nome> [--json]
      o estado do dataset: ativo, rascunho, "sincronizar com o servidor" (serverOffline), intervalo, última sincronização,
      estado da sincronização e os jobs do agendador. Agendado = serverOffline ligado E um job de sincronização

  fluigctl dataset history <id> --server <nome> [--limit 3] [--version N] [--source] [--json]
      as versões publicadas, a mais nova primeiro (quem, quando, tamanho). --version N traz só essa; --source inclui o código.
      O histórico é IMUTÁVEL: senha que já esteve num dataset continua legível aqui, mesmo depois de tirada

  fluigctl dataset draft-check <id> --server <nome> [--json]
      diz se há rascunho não publicado (o editor da tela Datasets guarda rascunho). O push dataset já avisa

  fluigctl dataset restore <id> --version N --server <nome> [--discard-draft] [--dry-run]
      volta o código para a versão N do histórico; a atual continua no histórico e ganha cópia local antes. Recusa se houver
      rascunho, a não ser com --discard-draft

  fluigctl dataset sync|sync-enable <id> --server <nome> [--dry-run]
      sync pede uma execução agora. sync-enable liga o cache no servidor sem criar um job.
  fluigctl dataset sync-disable|sync-reset <id> --server <nome> --clear-cache [--dry-run]
      ambos apagam o cache. sync-disable também desliga a sincronização.

  fluigctl dataset enable|disable <id> --server <nome> [--dry-run]
      ativa ou desativa (lógico: o dataset fica, com active=false). Não mexe no agendamento

  fluigctl dataset delete <id> --server <nome> [--dry-run]
      apaga de vez um dataset CUSTOM (os de formulário e os internos são recusados), com cópia local do código antes.
      Para um passo reversível, disable`;

export interface OpcoesAdmin {
  server: Server;
  senha: string;
  prompt: PromptSenha;
}

async function abrirSessao(o: OpcoesAdmin): Promise<Sessao> {
  const url = serverUrl(o.server);
  return { url, cookie: await login(url, o.server.username, o.senha) };
}

function naoExiste(o: OpcoesAdmin, id: string, parecidos: string[]): ErroFluigctl {
  const outros = parecidos.filter((p) => p !== id);
  return new ErroFluigctl(`o dataset "${id}" não existe em ${serverUrl(o.server)}` + (outros.length ? ` (parecidos: ${outros.join(', ')})` : ''), 3);
}

async function exigirDataset(o: OpcoesAdmin, s: Sessao, id: string): Promise<DatasetAdmin> {
  const { dataset, parecidos } = await lerDatasetAdmin(s, id);
  if (!dataset) throw naoExiste(o, id, parecidos);
  return dataset;
}

// ── ls ──────────────────────────────────────────────────────────────────────

export interface ItemDaLista {
  id: string;
  tipo: string;
  descricao: string;
  ativo: boolean;
  rascunho: boolean;
  sincronizaNoServidor: boolean;
}

export async function listarDatasets(o: OpcoesAdmin, f: { search?: string | undefined; tipo?: TipoDataset | undefined } = {}): Promise<ItemDaLista[]> {
  const s = await abrirSessao(o);
  const lista = await listarDatasetsAdmin(s, { search: f.search, tipos: f.tipo ? [f.tipo] : undefined });
  return lista.map((d) => ({
    id: d.datasetId,
    tipo: d.type ?? '',
    descricao: d.datasetDescription ?? '',
    ativo: d.active !== false,
    rascunho: d.draft === true,
    sincronizaNoServidor: d.serverOffline === true,
  }));
}

// ── structure ───────────────────────────────────────────────────────────────

export async function estruturaDoDataset(o: OpcoesAdmin, id: string, permitirExecucao = false): Promise<{ datasetId: string; tipo?: string; campos: CampoEstrutura[] }> {
  const s = await abrirSessao(o);
  const atual = await loadDataset(s.url, s.cookie, id);
  // Para um customizado sem defineStructure as colunas só existem rodando o
  // script, e o servidor devolve colunas assim mesmo (visto no homolog do AM).
  // Pode ser cache ou execução: na dúvida, um comando de leitura não arrisca
  // rodar um dataset que escreve.
  if (atual.tipo === 'CUSTOM' && atual.impl !== undefined && !/\bfunction\s+defineStructure\b/.test(atual.impl) && !permitirExecucao) {
    throw new ErroFluigctl(
      `o dataset "${id}" não declara defineStructure: para ter as colunas o servidor pode rodar o createDataset. ` +
        `Se ele só lê, repita com --allow-run, ou rode explicitamente: fluigctl dataset run ${id} --server <nome> --limit 1`,
      6,
    );
  }
  try {
    return await lerEstrutura(s, id);
  } catch (erro) {
    // Dataset que não existe responde HTTP 500 com NullPointerException.
    if (erro instanceof ErroFluigctl && erro.codigo === 7 && atual.impl === undefined && atual.tipo === undefined) {
      const { dataset, parecidos } = await lerDatasetAdmin(s, id);
      if (!dataset) throw naoExiste(o, id, parecidos);
    }
    throw erro;
  }
}

// ── info ────────────────────────────────────────────────────────────────────

export interface InfoDataset {
  id: string;
  tipo: string;
  descricao: string;
  ativo: boolean;
  rascunho: boolean;
  /** "Sincronizar com o servidor" na tela; metade do agendamento. */
  sincronizaNoServidor: boolean;
  /** serverOffline ligado e ao menos um job de sincronização. */
  agendado: boolean;
  intervaloDeAtualizacao: number;
  ultimaSincronizacao?: string;
  sincronizacao: 'ok' | 'aviso' | 'erro' | 'nenhuma';
  detalheDaSincronizacao?: string;
  jobUltimaExecucao?: string;
  jobProximaExecucao?: string;
  cacheMobile: boolean;
  jobs: Job[];
  avisos: string[];
}

const data = (ms: number | undefined): string | undefined => {
  if (!ms || !Number.isFinite(ms)) return undefined;
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

const semTraco = (v: string | undefined): string | undefined => (v && v.trim() !== '-' && v.trim() !== '' ? v : undefined);

export async function infoDoDataset(o: OpcoesAdmin, id: string): Promise<InfoDataset> {
  const s = await abrirSessao(o);
  const d = await exigirDataset(o, s, id);
  const jobs = await listarJobs(s, id);
  const sincroniza = d.serverOffline === true;
  const avisos: string[] = [];
  if (jobs.length && !sincroniza) {
    avisos.push(`há ${jobs.length} job(s) no agendador, mas "Sincronizar com o servidor" (serverOffline) está desligado: o job dispara e as linhas não ficam guardadas no servidor. Se a ideia é agendar a sincronização, ligue em /portal/p/1/datasetsync?datasetId=${id}`);
  }
  if (sincroniza && !jobs.length) avisos.push('"Sincronizar com o servidor" está ligado, mas não há job no agendador: nada dispara a sincronização. Crie com fluigctl job add');
  if (jobs.length > 1) avisos.push(`há ${jobs.length} jobs de sincronização para o mesmo dataset: cada um roda a sincronização`);
  const ultima = data(d.lastRemoteSync);
  const ultimaJob = semTraco(d.jobLastExecution);
  const proximaJob = semTraco(d.jobNextExecution);
  return {
    id: d.datasetId,
    tipo: d.type ?? '',
    descricao: d.datasetDescription ?? '',
    ativo: d.active !== false,
    rascunho: d.draft === true,
    sincronizaNoServidor: sincroniza,
    agendado: sincroniza && jobs.length > 0,
    intervaloDeAtualizacao: Number(d.updateInterval ?? 0),
    ...(ultima ? { ultimaSincronizacao: ultima } : {}),
    sincronizacao: d.syncStatusError ? 'erro' : d.syncStatusWarning ? 'aviso' : d.syncStatusSuccess ? 'ok' : 'nenhuma',
    ...(d.syncDetails ? { detalheDaSincronizacao: d.syncDetails } : {}),
    ...(ultimaJob ? { jobUltimaExecucao: ultimaJob } : {}),
    ...(proximaJob ? { jobProximaExecucao: proximaJob } : {}),
    cacheMobile: d.mobileCache === true || d.offlineMobileCache === true,
    jobs,
    avisos,
  };
}

// ── history ─────────────────────────────────────────────────────────────────

export interface VersaoListada {
  versao: number;
  estado: string;
  usuario: string;
  quando?: string;
  bytes: number;
  codigo?: string;
}

function versaoListada(v: VersaoDataset, comCodigo: boolean): VersaoListada {
  const impl = v.datasetImpl ?? '';
  const quando = data(v.updateTime);
  return {
    versao: v.version,
    estado: v.status ?? '',
    usuario: (v.userName ?? '').replace(/\s+/g, ' ').trim(),
    ...(quando ? { quando } : {}),
    bytes: Buffer.byteLength(impl, 'utf8'),
    ...(comCodigo ? { codigo: impl } : {}),
  };
}

/** Procura uma versão página a página: a rota não filtra por versão e cada item traz o código inteiro. */
async function acharVersao(s: Sessao, id: string, versao: number): Promise<{ achada?: VersaoDataset; total: number }> {
  let total = 0;
  for (let pagina = 1; pagina <= 100; pagina++) {
    const { versoes, temMais } = await lerHistorico(s, id, pagina, 10);
    total += versoes.length;
    const achada = versoes.find((v) => v.version === versao);
    if (achada) return { achada, total };
    if (!temMais || versoes.length === 0) break;
  }
  return { total };
}

export async function historicoDoDataset(
  o: OpcoesAdmin,
  id: string,
  f: { limite?: number | undefined; versao?: number | undefined; codigo?: boolean | undefined } = {},
): Promise<VersaoListada[]> {
  const s = await abrirSessao(o);
  if (f.versao !== undefined) {
    const { achada, total } = await acharVersao(s, id, f.versao);
    if (!achada) {
      if (total === 0) throw await semHistorico(o, s, id);
      throw new ErroFluigctl(`o dataset "${id}" não tem a versão ${f.versao} no histórico (veja fluigctl dataset history ${id})`, 3);
    }
    return [versaoListada(achada, f.codigo === true)];
  }
  const { versoes } = await lerHistorico(s, id, 1, f.limite ?? 3);
  if (versoes.length === 0) throw await semHistorico(o, s, id);
  return versoes.map((v) => versaoListada(v, f.codigo === true));
}

/** Histórico vazio: ou o dataset não existe, ou é dos que não guardam versão (formulário, interno). */
async function semHistorico(o: OpcoesAdmin, s: Sessao, id: string): Promise<ErroFluigctl> {
  const { dataset, parecidos } = await lerDatasetAdmin(s, id);
  if (!dataset) return naoExiste(o, id, parecidos);
  return new ErroFluigctl(`o dataset "${id}" (${dataset.type ?? 'sem tipo'}) não tem versões no histórico`, 3);
}

// ── draft-check ─────────────────────────────────────────────────────────────

export async function conferirRascunho(o: OpcoesAdmin, id: string): Promise<{ id: string; rascunho: boolean }> {
  const s = await abrirSessao(o);
  const r = await temRascunho(s, id);
  if (r === undefined) {
    await exigirDataset(o, s, id);
    throw new ErroFluigctl(`o servidor não respondeu se "${id}" tem rascunho (rota /dataset/api/v2/dataset-history/restore/validation)`, 7);
  }
  return { id, rascunho: r };
}

// ── restore ─────────────────────────────────────────────────────────────────

export interface ResultadoRestore {
  versao: number;
  /** O código atual já é o da versão: nada a fazer. */
  jaIgual: boolean;
  restaurado: boolean;
  backup?: string;
}

const normaliza = (c: string) => c.replace(/\r\n/g, '\n');

export async function restaurarDataset(
  o: OpcoesAdmin,
  id: string,
  versao: number,
  f: { dryRun?: boolean | undefined; descartarRascunho?: boolean | undefined } = {},
): Promise<ResultadoRestore> {
  const s = await abrirSessao(o);
  const { achada, total } = await acharVersao(s, id, versao);
  if (!achada) {
    if (total === 0) throw await semHistorico(o, s, id);
    throw new ErroFluigctl(`o dataset "${id}" não tem a versão ${versao} no histórico (veja fluigctl dataset history ${id})`, 3);
  }
  const atual = await loadDataset(s.url, s.cookie, id);
  if (atual.impl !== undefined && achada.datasetImpl !== undefined && normaliza(atual.impl) === normaliza(achada.datasetImpl)) {
    return { versao, jaIgual: true, restaurado: false };
  }
  if ((await temRascunho(s, id)) === true && !f.descartarRascunho) {
    throw new ErroFluigctl(
      `o dataset "${id}" tem rascunho não publicado (editor da tela Datasets), e restaurar o descarta. Combine com quem está editando; para seguir assim mesmo, --discard-draft`,
      6,
    );
  }
  if (f.dryRun) return { versao, jaIgual: false, restaurado: false };
  await confirmProduction(o.server, o.senha, `restaurar o dataset ${id} para a versão ${versao}`, o.prompt);
  const backup = atual.impl !== undefined ? gravaBackup(o.server.host, id, atual.impl) : undefined;
  await restaurarVersao(s, id, versao);
  const depois = await loadDataset(s.url, s.cookie, id);
  if (achada.datasetImpl !== undefined && depois.impl !== undefined && normaliza(depois.impl) !== normaliza(achada.datasetImpl)) {
    throw new ErroFluigctl(`o servidor aceitou, mas o código de "${id}" não é o da versão ${versao}.` + (backup ? ` O anterior está em ${backup}.` : ''), 7);
  }
  return { versao, jaIgual: false, restaurado: true, ...(backup ? { backup } : {}) };
}

// ── enable / disable ────────────────────────────────────────────────────────

export async function mudarEstadoDoDataset(o: OpcoesAdmin, id: string, ativo: boolean, dryRun = false): Promise<{ jaEstava: boolean; mudou: boolean }> {
  const s = await abrirSessao(o);
  const antes = await exigirDataset(o, s, id);
  if ((antes.active !== false) === ativo) return { jaEstava: true, mudou: false };
  if (dryRun) return { jaEstava: false, mudou: false };
  await confirmProduction(o.server, o.senha, `${ativo ? 'ativar' : 'desativar'} o dataset ${id}`, o.prompt);
  await mudarAtivo(s, id, ativo);
  const depois = await exigirDataset(o, s, id);
  if ((depois.active !== false) !== ativo) {
    throw new ErroFluigctl(`o servidor aceitou, mas "${id}" continua ${ativo ? 'inativo' : 'ativo'}`, 7);
  }
  return { jaEstava: false, mudou: true };
}

// ── delete ──────────────────────────────────────────────────────────────────

export interface ResultadoDelete {
  apagado: boolean;
  backup?: string;
  /** Jobs de sincronização do dataset, que ficam órfãos no agendador. */
  jobsOrfaos: string[];
}

export async function apagarDataset(o: OpcoesAdmin, id: string, dryRun = false): Promise<ResultadoDelete> {
  const s = await abrirSessao(o);
  const d = await exigirDataset(o, s, id);
  // GENERATED é de um formulário e BUILTIN é da plataforma: apagar quebraria quem depende.
  if (d.type !== 'CUSTOM') {
    throw new ErroFluigctl(`o dataset "${id}" é ${d.type ?? 'de tipo desconhecido'}, não CUSTOM: só os customizados se apagam (para desligar: fluigctl dataset disable ${id})`, 2);
  }
  const jobsOrfaos = (await listarJobs(s, id)).map((j) => j.jobId);
  if (dryRun) return { apagado: false, jobsOrfaos };
  await confirmProduction(o.server, o.senha, `APAGAR o dataset ${id} (permanente)`, o.prompt);
  const atual = await loadDataset(s.url, s.cookie, id);
  const backup = atual.impl !== undefined ? gravaBackup(o.server.host, id, atual.impl) : undefined;
  await (await datasetClient(s.url, o.server.companyId, o.server.username, o.senha)).delete(id);
  if ((await lerDatasetAdmin(s, id)).dataset) {
    throw new ErroFluigctl(`o servidor aceitou, mas "${id}" continua na lista de datasets` + (backup ? `. O código está em ${backup}` : ''), 7);
  }
  return { apagado: true, ...(backup ? { backup } : {}), jobsOrfaos };
}

// ── linha de comando ────────────────────────────────────────────────────────

function tabela(cabeca: string[], linhas: string[][]): string {
  const larguras = cabeca.map((c, i) => Math.max(c.length, ...linhas.map((l) => l[i]!.length)));
  const montar = (cs: string[]) => cs.map((c, i) => c.padEnd(larguras[i]!)).join('  ').trimEnd();
  return [montar(cabeca), montar(larguras.map((t) => '-'.repeat(t))), ...linhas.map(montar)].join('\n');
}

const t = (v: unknown) => semControle(String(v ?? ''));

export async function sincronizarDataset(o: OpcoesAdmin, id: string, acao: AcaoSync, dryRun: boolean, limpar: boolean) {
  const apaga = acao === 'sync-reset' || acao === 'sync-disable';
  if (apaga && !dryRun && !limpar) throw new ErroFluigctl('Esta ação apaga o cache do servidor. Confirme com --clear-cache.', 2);
  const s = await abrirSessao(o);
  const d = await cadastroSync(s, id);
  if ((acao === 'sync' || acao === 'sync-reset') && !d.serverOffline) {
    throw new ErroFluigctl('Sincronização desligada. Use dataset sync-enable primeiro.', 6);
  }
  const igual = (acao === 'sync-enable' && d.serverOffline) || (acao === 'sync-disable' && !d.serverOffline);
  if (!dryRun && !igual) {
    await confirmProduction(o.server, o.senha, `${acao} ${id}${apaga ? ' e APAGAR o cache' : ''}`, o.prompt);
    await enviarSync(s, d, acao);
  }
  return { id, acao, dryRun, enviado: !dryRun && !igual, semMudanca: igual, apagaCache: apaga && !igual };
}

export async function comandoDatasetAdmin(argv: string[]): Promise<void> {
  const sub = argv[0]!;
  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      search: { type: 'string' },
      type: { type: 'string' },
      limit: { type: 'string' },
      version: { type: 'string' },
      source: { type: 'boolean', default: false },
      'allow-run': { type: 'boolean', default: false },
      'clear-cache': { type: 'boolean', default: false },
      'discard-draft': { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  const uso = `uso:\n${USO_DATASET_ADMIN}`;
  const id = positionals[0];
  if (!values.server || (sub === 'ls' ? positionals.length !== 0 : !id || positionals.length !== 1)) throw new ErroFluigctl(uso, 2);
  const inteiro = (v: string | undefined, nome: string): number | undefined => {
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw new ErroFluigctl(`${nome} "${v}": use um inteiro positivo`, 2);
    return n;
  };
  const servidor = resolveServer(loadConfig(), values.server);
  const o: OpcoesAdmin = { server: servidor, senha: resolvePassword(servidor), prompt: promptPassword };
  const alvo = `${values.server} (${serverUrl(servidor)})`;
  const dry = values['dry-run'];

  const acao = ACOES_SYNC.find(a => a === sub);
  if (acao) {
    const r = await sincronizarDataset(o, id!, acao, dry, values['clear-cache']);
    if (saidaJson()) return emitirJson(r);
    const estado = r.semMudanca ? 'sem mudança' : dry ? 'simulação' : 'pedido enviado';
    console.log(t(`${acao} ${id} em ${alvo}: ${estado}${r.apagaCache ? ' (apaga o cache)' : ''}`));
    return;
  }
  if (sub === 'ls') {
    let tipo: TipoDataset | undefined;
    if (values.type !== undefined) {
      tipo = TIPOS_DATASET.find((x) => x === values.type!.toUpperCase());
      if (!tipo) throw new ErroFluigctl(`--type "${values.type}": use custom, generated ou builtin`, 2);
    }
    const lista = await listarDatasets(o, { search: values.search, tipo });
    if (saidaJson()) return emitirJson(lista);
    console.log(tabela(['ID', 'TIPO', 'ATIVO', 'SINCRONIZA', 'DESCRIÇÃO'], lista.map((d) => [t(d.id), d.tipo, d.ativo ? 'sim' : 'não', d.sincronizaNoServidor ? 'sim' : '', t(d.descricao).slice(0, 60)])));
    console.log(`\n${lista.length} dataset(s)`);
    return;
  }

  if (sub === 'structure') {
    const e = await estruturaDoDataset(o, id!, values['allow-run']);
    if (saidaJson()) return emitirJson(e);
    console.log(tabela(['COLUNA', 'TIPO'], e.campos.map((c) => [t(c.fieldName), t(c.dataType)])));
    console.log(`\n${e.campos.length} coluna(s)${e.tipo ? ` · dataset ${e.tipo}` : ''}`);
    return;
  }

  if (sub === 'info') {
    const i = await infoDoDataset(o, id!);
    if (saidaJson()) return emitirJson(i);
    const sn = (b: boolean) => (b ? 'sim' : 'não');
    console.log(`${t(i.id)} (${i.tipo}) — ${t(i.descricao)}`);
    console.log(`  ativo: ${sn(i.ativo)} · rascunho: ${sn(i.rascunho)} · cache mobile: ${sn(i.cacheMobile)}`);
    console.log(`  sincronizar com o servidor: ${sn(i.sincronizaNoServidor)} · agendado: ${sn(i.agendado)} · intervalo: ${i.intervaloDeAtualizacao}`);
    console.log(`  sincronização: ${i.sincronizacao}${i.ultimaSincronizacao ? ` · última: ${i.ultimaSincronizacao}` : ''}${i.detalheDaSincronizacao ? ` — ${t(i.detalheDaSincronizacao)}` : ''}`);
    if (i.jobUltimaExecucao || i.jobProximaExecucao) console.log(`  job: última ${t(i.jobUltimaExecucao ?? '-')} · próxima ${t(i.jobProximaExecucao ?? '-')}`);
    for (const j of i.jobs) console.log(`  job "${t(j.jobId)}" — ${t(j.description)} · próxima ${t(j.nextExecution ?? '-')}`);
    for (const a of i.avisos) console.error(`aviso: ${a}`);
    return;
  }

  if (sub === 'history') {
    const versoes = await historicoDoDataset(o, id!, { limite: inteiro(values.limit, '--limit'), versao: inteiro(values.version, '--version'), codigo: values.source });
    if (saidaJson()) return emitirJson(versoes);
    for (const v of versoes) {
      console.log(`v${v.versao}  ${t(v.estado)}  ${v.quando ?? ''}  ${t(v.usuario)}  ${v.bytes} bytes`);
      if (v.codigo !== undefined) console.log(`\n${semControle(v.codigo, true)}\n`);
    }
    return;
  }

  if (sub === 'draft-check') {
    const r = await conferirRascunho(o, id!);
    if (saidaJson()) return emitirJson(r);
    console.log(r.rascunho ? `${t(id)} tem rascunho não publicado: alguém está editando na tela Datasets. Combine antes de publicar ou restaurar.` : `${t(id)} não tem rascunho.`);
    return;
  }

  if (sub === 'restore') {
    const versao = inteiro(values.version, '--version');
    if (versao === undefined) throw new ErroFluigctl(`dataset restore pede --version N (veja fluigctl dataset history ${id} --server ${values.server})\n${uso}`, 2);
    const r = await restaurarDataset(o, id!, versao, { dryRun: dry, descartarRascunho: values['discard-draft'] });
    if (r.jaIgual) console.log(`${id} em ${alvo} já tem o código da versão ${versao}. Nada foi enviado.`);
    else if (dry) console.log(`[dry-run] ${id} voltaria para a versão ${versao} em ${alvo}. Nada foi enviado.`);
    else {
      console.log(`${id} restaurado para a versão ${versao} em ${alvo} (conferido: o servidor devolve o código dessa versão).`);
      if (r.backup) console.log(`  cópia do que estava no servidor: ${r.backup}`);
    }
    return;
  }

  if (sub === 'enable' || sub === 'disable') {
    const ativo = sub === 'enable';
    const r = await mudarEstadoDoDataset(o, id!, ativo, dry);
    const estado = ativo ? 'ativo' : 'inativo';
    if (r.jaEstava) console.log(`${id} já está ${estado} em ${alvo}. Nada foi enviado.`);
    else if (dry) console.log(`[dry-run] ${id} ficaria ${estado} em ${alvo}. Nada foi enviado.`);
    else console.log(`${id} ${ativo ? 'ativado' : 'desativado'} em ${alvo} (conferido na lista do servidor).`);
    return;
  }

  if (sub === 'delete') {
    const r = await apagarDataset(o, id!, dry);
    const orfaos = r.jobsOrfaos.length ? ` O(s) job(s) ${r.jobsOrfaos.map((j) => `"${t(j)}"`).join(', ')} ficam no agendador: apague com fluigctl job delete.` : '';
    if (dry) {
      console.log(`[dry-run] ${id} seria APAGADO de ${alvo} (permanente).${orfaos} Nada foi enviado.`);
      return;
    }
    console.log(`${id} apagado de ${alvo} (conferido: saiu da lista).`);
    if (r.backup) console.log(`  cópia do código: ${r.backup}`);
    if (orfaos) console.error(`aviso:${orfaos}`);
    return;
  }

  throw new ErroFluigctl(uso, 2);
}
