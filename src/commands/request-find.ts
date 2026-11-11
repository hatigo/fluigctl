import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { consultarDataset, type Restricao } from '../fluig/dataset-rest.js';
import { login } from '../fluig/session.js';
import { semControle } from '../saida-segura.js';
import { duracao } from './request-diagnose.js';
import { paraMs } from './request-fila.js';
import { tabelaDaBusca } from './request-planilha.js';
import { gravarXlsx } from './sql.js';

export const USO_FIND = `  fluigctl request find --server <nome> [--process <id>] [--status aberta|cancelada|finalizada|todas] [--solicitante <login>]
      [--versao N] [--desde 7d|2026-11-01] [--ate 2026-11-30] [--limite 30] [--json | --xlsx arquivo.xlsx]
      acha solicitações por processo, situação, quem abriu, versão do processo e período de abertura, da mais nova para a mais antiga.
      Uma consulta só; processo, situação, solicitante e versão são filtrados no servidor e o período, depois de ler. --desde e --ate aceitam um prazo (30m, 12h, 7d: contado de agora para trás) ou uma data.
      Só lê. O valor de um campo do formulário ainda não é filtro.
      --xlsx grava as solicitações achadas (até o --limite) numa planilha`;

export type SituacaoBusca = 'aberta' | 'cancelada' | 'finalizada' | 'todas';
export interface FiltrosDaBusca { processId?: string; situacao: SituacaoBusca; solicitante?: string; versao?: number; desdeMs?: number; ateMs?: number }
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

/** Uma consulta ao `workflowProcess`, com o filtro no servidor (menos o período). */
export async function carregarBusca(server: Server, senha: string, f: FiltrosDaBusca): Promise<Array<Record<string, unknown>>> {
  const url = serverUrl(server);
  const cookie = await login(url, server.username, senha);
  return (await consultarDataset(url, cookie, { nome: 'workflowProcess', restricoes: restricoesDaBusca(f) }))?.linhas ?? [];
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

export function lerFiltros(values: { process?: string | undefined; status?: string | undefined; solicitante?: string | undefined; versao?: string | undefined; desde?: string | undefined; ate?: string | undefined }, agora: number): FiltrosDaBusca {
  const situacao = (values.status ?? 'todas') as SituacaoBusca;
  if (!['aberta', 'cancelada', 'finalizada', 'todas'].includes(situacao)) throw new ErroFluigctl('--status é aberta, cancelada, finalizada ou todas', 2);
  const versao = values.versao === undefined ? undefined : Number(values.versao);
  if (versao !== undefined && (!Number.isInteger(versao) || versao < 1)) throw new ErroFluigctl('--versao é um número inteiro positivo', 2);
  const desdeMs = values.desde === undefined ? undefined : lerMomento(values.desde, agora, '--desde');
  const ateMs = values.ate === undefined ? undefined : lerMomento(values.ate, agora, '--ate');
  if (desdeMs !== undefined && ateMs !== undefined && desdeMs > ateMs) throw new ErroFluigctl('--desde é depois de --ate', 2);
  return { situacao, ...(values.process ? { processId: values.process } : {}), ...(values.solicitante ? { solicitante: values.solicitante } : {}), ...(versao === undefined ? {} : { versao }), ...(desdeMs === undefined ? {} : { desdeMs }), ...(ateMs === undefined ? {} : { ateMs }) };
}

export async function comandoFind(argv: string[], deps: { linhas?: (server: Server, senha: string, f: FiltrosDaBusca) => Promise<Array<Record<string, unknown>>>; agora?: () => number } = {}): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { server: { type: 'string', short: 's' }, process: { type: 'string' }, status: { type: 'string' }, solicitante: { type: 'string' }, versao: { type: 'string' }, desde: { type: 'string' }, ate: { type: 'string' }, limite: { type: 'string' }, json: { type: 'boolean', default: false }, xlsx: { type: 'string' } } });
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
