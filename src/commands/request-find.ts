import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { cardIndexClient } from '../fluig/cardindex-service.js';
import { consultarDataset, type ConsultaDataset, type Restricao, type ResultadoDataset } from '../fluig/dataset-rest.js';
import { login } from '../fluig/session.js';
import { semControle } from '../saida-segura.js';
import { duracao } from './request-diagnose.js';
import { paraMs } from './request-fila.js';
import { tabelaDaBusca } from './request-planilha.js';
import { gravarXlsx } from './sql.js';

export const USO_FIND = `  fluigctl request find --server <nome> [--process <id>] [--status aberta|cancelada|finalizada|todas] [--solicitante <login>]
      [--versao N] [--desde 7d|2026-11-01] [--ate 2026-11-30] [--campo nome=valor | nome~texto]... [--limite 30] [--json | --xlsx arquivo.xlsx]
      acha solicitações por processo, situação, quem abriu, versão do processo e período de abertura, da mais nova para a mais antiga.
      Uma consulta só; processo, situação, solicitante e versão são filtrados no servidor e o período, depois de ler. --desde e --ate aceitam um prazo (30m, 12h, 7d: contado de agora para trás) ou uma data.
      --campo filtra pelo valor de um campo do formulário (exige --process): nome=valor é igual, nome~texto contém; pode repetir
      (todos valem). Lê o dataset do formulário do processo e cruza com as solicitações, então a busca fica mais lenta. Só lê.
      --xlsx grava as solicitações achadas (até o --limite) numa planilha`;

export type SituacaoBusca = 'aberta' | 'cancelada' | 'finalizada' | 'todas';
/** Um campo do formulário do processo: `contem` busca o texto dentro do valor, senão o valor inteiro. */
export interface CampoDoFormulario { nome: string; valor: string; contem: boolean }
export interface FiltrosDaBusca { campos?: CampoDoFormulario[]; processId?: string; situacao: SituacaoBusca; solicitante?: string; versao?: number; desdeMs?: number; ateMs?: number }
export interface Achada { id: number; processId: string; versao: number; situacao: 'aberta' | 'cancelada' | 'finalizada' | 'desconhecida'; solicitante: string; abertaEmMs: number; fimMs?: number }

const CODIGO: Record<Exclude<SituacaoBusca, 'todas'>, string> = { aberta: '0', cancelada: '1', finalizada: '2' };
const NOME_DA_SITUACAO: Record<string, Achada['situacao']> = { '0': 'aberta', '1': 'cancelada', '2': 'finalizada' };
const igual = (campo: string, valor: string): Restricao => ({ campo, inicial: valor, final: valor, tipo: 1 });

/** `7d` vira agora menos 7 dias; `2026-11-01` vira essa data à meia-noite no horário do servidor onde o fluigctl roda. */
export function lerMomento(texto: string, agora: number, nome: string): number {
  if (/^\d+[mhd]$/.test(texto.trim())) return agora - paraMs(texto);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(texto.trim());
  const ms = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : NaN;
  if (!m || !Number.isFinite(ms)) throw new ErroFluigctl(`${nome} é um prazo (30m, 12h, 7d) ou uma data AAAA-MM-DD`, 2);
  return ms;
}

export function restricoesDaBusca(f: FiltrosDaBusca): Restricao[] {
  const r: Restricao[] = [];
  if (f.situacao !== 'todas') r.push(igual('status', CODIGO[f.situacao]));
  if (f.processId) r.push(igual('processId', f.processId));
  if (f.solicitante) r.push(igual('requesterId', f.solicitante));
  if (f.versao !== undefined) r.push(igual('version', String(f.versao)));
  // O período não vai ao servidor: a faixa em startDateProcess não filtrou no Fluig medido (devolveu nada), então ele é aplicado em montarBusca.
  return r;
}

export function montarBusca(linhas: Array<Record<string, unknown>>, limite: number, periodo: Pick<FiltrosDaBusca, 'desdeMs' | 'ateMs'> = {}): { achadas: Achada[]; total: number } {
  const todas = linhas.map((l): Achada => {
    const fim = Number(l['endDateProcess']);
    return {
      id: Number(l['workflowProcessPK.processInstanceId']), processId: String(l['processId']), versao: Number(l['version']),
      situacao: NOME_DA_SITUACAO[String(l['status'])] ?? 'desconhecida', solicitante: String(l['requesterId'] ?? ''), abertaEmMs: Number(l['startDateProcess']),
      ...(Number.isFinite(fim) && fim > 0 ? { fimMs: fim } : {}),
    };
  }).filter((a) => Number.isFinite(a.id) && (periodo.desdeMs === undefined || a.abertaEmMs >= periodo.desdeMs) && (periodo.ateMs === undefined || a.abertaEmMs <= periodo.ateMs)).sort((x, y) => (y.abertaEmMs || 0) - (x.abertaEmMs || 0) || y.id - x.id);
  return { achadas: todas.slice(0, limite), total: todas.length };
}

/** `nome=valor` (igual) ou `nome~texto` (contém). */
export function lerCampoDeBusca(texto: string): CampoDoFormulario {
  const m = /^([A-Za-z_][\w.-]{0,99})([=~])([\s\S]{1,200})$/.exec(texto.trim());
  if (!m || !m[3]!.trim()) throw new ErroFluigctl(`--campo é nome=valor (igual) ou nome~texto (contém); recebi "${texto.slice(0, 60)}"`, 2);
  return { nome: m[1]!, valor: m[3]!.trim(), contem: m[2] === '~' };
}

const normaliza = (v: unknown): string => String(v ?? '').trim().toLowerCase();

interface EntradaDoFormulario {
  formularios(): Promise<Array<{ documentId: number; datasetName?: string | undefined }>>;
  consultar(c: ConsultaDataset): Promise<ResultadoDataset | undefined>;
}

/**
 * Fica só com as solicitações cujo formulário tem os valores pedidos. O formulário de cada solicitação (`cardDocumentId`) é uma linha do
 * dataset do formulário (`documentid`); o servidor filtra o dataset e aqui cada linha devolvida é conferida de novo, porque o Fluig
 * ignora em silêncio um filtro por coluna que não existe e devolveria tudo.
 */
export async function filtrarPorCampos(linhas: Array<Record<string, unknown>>, campos: CampoDoFormulario[], io: EntradaDoFormulario): Promise<Array<Record<string, unknown>>> {
  if (campos.length === 0 || linhas.length === 0) return linhas;
  const porFormulario = new Map<number, Array<Record<string, unknown>>>();
  for (const l of linhas) {
    const id = Number(l['cardIndexDocumentId']);
    porFormulario.set(id, [...(porFormulario.get(id) ?? []), l]);
  }
  const formularios = await io.formularios();
  const mantidas: Array<Record<string, unknown>> = [];
  for (const [formId, daVez] of porFormulario) {
    const dataset = formularios.find((f) => f.documentId === formId)?.datasetName;
    if (!dataset) throw new ErroFluigctl(`não achei o dataset do formulário ${formId} deste processo`, 3);
    // Sonda: uma linha só, para saber se cada campo é coluna do dataset.
    const amostra = String(daVez[0]!['cardDocumentId']);
    const sonda = await io.consultar({ nome: dataset, restricoes: [igual('documentid', amostra)] });
    if (!sonda) throw new ErroFluigctl(`o dataset "${dataset}" do formulário não existe ou não devolveu nada`, 7);
    for (const c of campos) {
      if (!sonda.colunas.includes(c.nome)) {
        const dicas = sonda.colunas.filter((n) => !n.startsWith('metadata#')).slice(0, 15).join(', ');
        throw new ErroFluigctl(`o formulário (dataset ${dataset}) não tem o campo "${c.nome}". Campos: ${dicas}${sonda.colunas.length > 15 ? ', …' : ''}`, 2);
      }
    }
    const restricoes: Restricao[] = campos.map((c) => (c.contem ? { campo: c.nome, inicial: `%${c.valor}%`, final: `%${c.valor}%`, tipo: 1, like: true } : igual(c.nome, c.valor)));
    const achados = await io.consultar({ nome: dataset, restricoes });
    const cartoes = new Set<number>();
    for (const r of achados?.linhas ?? []) {
      if (campos.every((c) => (c.contem ? normaliza(r[c.nome]).includes(normaliza(c.valor)) : normaliza(r[c.nome]) === normaliza(c.valor)))) cartoes.add(Number(r['documentid']));
    }
    mantidas.push(...daVez.filter((l) => cartoes.has(Number(l['cardDocumentId']))));
  }
  return mantidas;
}

/** Uma consulta ao `workflowProcess`, com o filtro no servidor (menos o período e os campos do formulário, que cruzam com o dataset do formulário). */
export async function carregarBusca(server: Server, senha: string, f: FiltrosDaBusca): Promise<Array<Record<string, unknown>>> {
  const url = serverUrl(server);
  const cookie = await login(url, server.username, senha);
  const linhas = (await consultarDataset(url, cookie, { nome: 'workflowProcess', restricoes: restricoesDaBusca(f) }))?.linhas ?? [];
  if (!f.campos?.length) return linhas;
  return filtrarPorCampos(linhas, f.campos, {
    formularios: async () => (await (await cardIndexClient(url, server.companyId, server.username, senha, server.userCode)).listForms()),
    consultar: (c) => consultarDataset(url, cookie, c),
  });
}

const dataHora = (ms: number): string => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '-');

export function formatarBusca(b: { achadas: Achada[]; total: number }, agora: number, servidor: string): string {
  if (b.total === 0) return 'Nenhuma solicitação encontrada.';
  const l = [`${b.total} solicitação(ões) encontrada(s)${b.total > b.achadas.length ? `, mostrando as ${b.achadas.length} mais novas` : ''}`, ''];
  for (const a of b.achadas) {
    const fim = a.fimMs !== undefined ? `terminou ${dataHora(a.fimMs)}` : `aberta há ${duracao(agora - a.abertaEmMs)}`;
    l.push(`  ${String(a.id).padStart(5)}  ${semControle(a.processId)} v${a.versao}  ${a.situacao.padEnd(10)}  ${semControle(a.solicitante).padEnd(22)}  ${dataHora(a.abertaEmMs)}  ${fim}`);
  }
  l.push('', `Para entender uma: fluigctl request diagnose <número> --server ${servidor}`);
  return l.join('\n');
}

export function lerFiltros(values: { process?: string | undefined; status?: string | undefined; solicitante?: string | undefined; versao?: string | undefined; desde?: string | undefined; ate?: string | undefined; campo?: string[] | undefined }, agora: number): FiltrosDaBusca {
  const situacao = (values.status ?? 'todas') as SituacaoBusca;
  if (!['aberta', 'cancelada', 'finalizada', 'todas'].includes(situacao)) throw new ErroFluigctl('--status é aberta, cancelada, finalizada ou todas', 2);
  const versao = values.versao === undefined ? undefined : Number(values.versao);
  if (versao !== undefined && (!Number.isInteger(versao) || versao < 1)) throw new ErroFluigctl('--versao é um número inteiro positivo', 2);
  const desdeMs = values.desde === undefined ? undefined : lerMomento(values.desde, agora, '--desde');
  const ateMs = values.ate === undefined ? undefined : lerMomento(values.ate, agora, '--ate');
  if (desdeMs !== undefined && ateMs !== undefined && desdeMs > ateMs) throw new ErroFluigctl('--desde é depois de --ate', 2);
  const campos = (values.campo ?? []).map(lerCampoDeBusca);
  if (campos.length > 5) throw new ErroFluigctl('--campo: até 5 campos', 2);
  if (campos.length > 0 && !values.process) throw new ErroFluigctl('--campo exige --process: o formulário é o do processo', 2);
  return { situacao, ...(campos.length ? { campos } : {}), ...(values.process ? { processId: values.process } : {}), ...(values.solicitante ? { solicitante: values.solicitante } : {}), ...(versao === undefined ? {} : { versao }), ...(desdeMs === undefined ? {} : { desdeMs }), ...(ateMs === undefined ? {} : { ateMs }) };
}

export async function comandoFind(argv: string[], deps: { linhas?: (server: Server, senha: string, f: FiltrosDaBusca) => Promise<Array<Record<string, unknown>>>; agora?: () => number } = {}): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { server: { type: 'string', short: 's' }, process: { type: 'string' }, status: { type: 'string' }, solicitante: { type: 'string' }, versao: { type: 'string' }, desde: { type: 'string' }, ate: { type: 'string' }, campo: { type: 'string', multiple: true }, limite: { type: 'string' }, json: { type: 'boolean', default: false }, xlsx: { type: 'string' } } });
  if (values.json && values.xlsx !== undefined) throw new ErroFluigctl('use só um entre --json e --xlsx', 2);
  if (!values.server || positionals.length > 0) throw new ErroFluigctl(`uso: fluigctl request find --server <nome> [filtros]\n\n${USO_FIND}`, 2);
  const limite = values.limite === undefined ? 30 : Number(values.limite);
  if (!Number.isInteger(limite) || limite < 1 || limite > 5000) throw new ErroFluigctl('--limite vai de 1 a 5000', 2);
  const agora = (deps.agora ?? Date.now)();
  const filtros = lerFiltros(values, agora);
  const server = resolveServer(loadConfig(), values.server);
  const linhas = await (deps.linhas ?? carregarBusca)(server, resolvePassword(server), filtros);
  const busca = montarBusca(linhas, limite, filtros);
  if (values.json) { console.log(JSON.stringify({ servidor: values.server, filtros, ...busca }, null, 2)); return; }
  if (values.xlsx !== undefined) { gravarXlsx(values.xlsx, tabelaDaBusca(busca.achadas)); return; }
  console.log(formatarBusca(busca, agora, values.server));
}
