import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { abrirLeitorDeLog, type ParametrosDeLog, type ResultadoLog } from '../fluig/logs.js';
import { semControle } from '../saida-segura.js';

/** `90s`, `10m`, `2h`, `1d` em minutos (segundos sobem para o minuto inteiro seguinte). */
export function minutosDe(texto: string): number {
  const m = /^(\d+)([smhd])$/.exec(texto.trim());
  if (!m || Number(m[1]) < 1) throw new ErroFluigctl('--since é um número com a unidade s, m, h ou d (exemplos: 90s, 10m, 2h, 1d)', 2);
  const n = Number(m[1]);
  return m[2] === 's' ? Math.ceil(n / 60) : m[2] === 'm' ? n : m[2] === 'h' ? n * 60 : n * 1440;
}

export const USO_LOGS_RESUMO = `  fluigctl logs summary --server <nome> [--since 1h|24h] [--top 15] [--json]
      resume o server.log em duas listas: as chamadas LENTAS que o próprio Fluig registra (o JSChronos anota as que passam de 1 s:
      DatasetFactory.getDataset.<dataset>, scripts de evento e de workflow, render de página) agrupadas por operação, com quantas vezes,
      quanto tempo somou, a maior e a média; e os ERROS e avisos que citam um dataset (o padrão "### dsX - erro: ..." dos datasets do
      projeto), agrupados pela mensagem sem números. Só lê o log pelo dataset dsFluigctlLog. O Fluig só anota o que passa de 1 s e o
      dataset lê até 4 MB do fim do arquivo: um período grande pode ficar incompleto, e o resumo diz até onde olhou`;

export interface Lenta { operacao: string; chamadas: number; totalSeg: number; maiorSeg: number; mediaSeg: number }
export interface ErroDeDataset { dataset: string; mensagem: string; nivel: string; ocorrencias: number; ultimaVez: string; exemplo: string }
/** `arquivoBytes`: o tamanho do server.log; `completo`: o arquivo inteiro coube nos 4 MB que o dataset lê (senão, só o fim dele foi lido). */
export interface ResumoDoLog { lentas: Lenta[]; erros: ErroDeDataset[]; entradasLentas: number; entradasComErro: number; primeira?: string; ultima?: string; arquivoBytes?: number; completo?: boolean }
export const BYTES_LIDOS_DO_LOG = 4 * 1024 * 1024;

const CRONOS = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}),\d{3}\s+\w+\s+\[com\.fluig\.monitoring\.jschronos\.JSChronos\]\s+\([^)]*\)\s+(\S+) executou por (\d+) (milissegundos?|segundos?|minutos?|horas?)\b/;
const UNIDADE: Record<string, number> = { milissegundo: 0.001, segundo: 1, minuto: 60, hora: 3600 };
const CABECALHO = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}),\d{3}\s+(\w+)\s+\[[^\]]*\]\s+\([^)]*\)\s*([\s\S]*)$/;
/** O padrão dos datasets do projeto ("### dsX - erro: ..."), ou um nome ds... numa linha que fala de dataset (um campo "dsMensagem" de biblioteca de terceiros não conta). */
const MARCADO = /###\s*(ds\w+)/, NOME_DE_DATASET = /\b(ds[A-Z]\w+)/, FALA_DE_DATASET = /\b[Dd]ataset\b/;
const datasetDa = (linha: string): string | undefined => MARCADO.exec(linha)?.[1] ?? (FALA_DE_DATASET.test(linha) ? NOME_DE_DATASET.exec(linha)?.[1] : undefined);

/** Quanto tempo o JSChronos diz: "executou por 2 segundos". */
export function segundosDe(numero: string, unidade: string): number {
  return Number(numero) * (UNIDADE[unidade.replace(/s$/, '')] ?? 1);
}

export function resumirLog(lentas: string[], erros: string[], top = 15): ResumoDoLog {
  const grupos = new Map<string, number[]>();
  let primeira: string | undefined, ultima: string | undefined;
  for (const e of lentas) {
    const m = CRONOS.exec(e.split('\n')[0]!);
    if (!m) continue;
    const seg = segundosDe(m[3]!, m[4]!);
    grupos.set(m[2]!, [...(grupos.get(m[2]!) ?? []), seg]);
    if (!primeira || m[1]! < primeira) primeira = m[1]!;
    if (!ultima || m[1]! > ultima) ultima = m[1]!;
  }
  const lista: Lenta[] = [...grupos].map(([operacao, v]) => {
    const total = v.reduce((a, b) => a + b, 0);
    return { operacao, chamadas: v.length, totalSeg: total, maiorSeg: Math.max(...v), mediaSeg: Math.round((total / v.length) * 10) / 10 };
  }).sort((a, b) => b.totalSeg - a.totalSeg || b.chamadas - a.chamadas || a.operacao.localeCompare(b.operacao));

  const porErro = new Map<string, ErroDeDataset>();
  let comErro = 0;
  for (const e of erros) {
    const h = CABECALHO.exec(e.split('\n')[0]!.length ? e : '');
    if (!h || !['WARN', 'WARNING', 'ERROR', 'SEVERE', 'FATAL'].includes(h[2]!)) continue;
    const dataset = datasetDa(h[3]!.split('\n')[0]!);
    if (!dataset) continue;
    comErro++;
    const primeiraLinha = h[3]!.split('\n')[0]!.trim();
    const mensagem = primeiraLinha.replace(/\d+/g, '#').replace(/\s+/g, ' ').slice(0, 160);
    const chave = `${dataset}\u0000${mensagem}`;
    const atual = porErro.get(chave);
    if (atual) { atual.ocorrencias++; if (h[1]! > atual.ultimaVez) atual.ultimaVez = h[1]!; }
    else porErro.set(chave, { dataset, mensagem, nivel: h[2]!, ocorrencias: 1, ultimaVez: h[1]!, exemplo: primeiraLinha.slice(0, 300) });
  }
  const errosLista = [...porErro.values()].sort((a, b) => b.ocorrencias - a.ocorrencias || b.ultimaVez.localeCompare(a.ultimaVez));
  return { lentas: lista.slice(0, top), erros: errosLista.slice(0, top), entradasLentas: lentas.length, entradasComErro: comErro, ...(primeira ? { primeira } : {}), ...(ultima ? { ultima } : {}) };
}

const mb = (bytes: number): string => `${(bytes / 1048576).toFixed(bytes < 10_485_760 ? 1 : 0)} MB`;
const seg = (n: number): string => (n >= 120 ? `${Math.round(n / 60)} min` : `${Number.isInteger(n) ? n : n.toFixed(1)} s`);

export function formatarResumo(r: ResumoDoLog, opc: { servidor: string; desdeMin?: number }): string {
  const l: string[] = [];
  l.push(`${r.entradasLentas} chamada(s) lenta(s) registrada(s)${r.primeira ? ` entre ${r.primeira} e ${r.ultima}` : ''}; ${r.entradasComErro} erro(s)/aviso(s) de dataset`);
  if (r.arquivoBytes !== undefined) l.push(r.completo ? `O server.log tem ${mb(r.arquivoBytes)} e foi lido inteiro.` : `ATENÇÃO: o server.log tem ${mb(r.arquivoBytes)} e só os últimos 4 MB foram lidos: um período maior que isso pode estar incompleto.`);
  if (r.lentas.length) {
    l.push('', 'LENTAS (o Fluig só anota o que passa de 1 s)');
    const larg = Math.min(70, Math.max(...r.lentas.map((x) => x.operacao.length)));
    l.push(`  ${'OPERAÇÃO'.padEnd(larg)}  ${'VEZES'.padStart(6)}  ${'SOMA'.padStart(8)}  ${'MAIOR'.padStart(7)}  ${'MÉDIA'.padStart(7)}`);
    for (const x of r.lentas) l.push(`  ${semControle(x.operacao).padEnd(larg)}  ${String(x.chamadas).padStart(6)}  ${seg(x.totalSeg).padStart(8)}  ${seg(x.maiorSeg).padStart(7)}  ${seg(x.mediaSeg).padStart(7)}`);
  } else l.push('', 'Nenhuma chamada lenta no período lido.');
  if (r.erros.length) {
    l.push('', 'ERROS E AVISOS QUE CITAM UM DATASET');
    for (const e of r.erros) l.push(`  ${String(e.ocorrencias).padStart(4)}×  ${semControle(e.dataset)}  ${e.nivel}  último ${e.ultimaVez}`, `        ${semControle(e.exemplo)}`);
  } else l.push('', 'Nenhum erro ou aviso citando dataset no período lido.');
  l.push('', `Para ver as linhas: fluigctl logs --server ${opc.servidor} --grep <operação ou dataset>`);
  return l.join('\n');
}

/** Lê o log em três consultas (as chamadas lentas, o "###" e os erros) e resume. */
export async function lerEResumir(ler: (p: ParametrosDeLog) => Promise<ResultadoLog>, opc: { desdeMin?: number; top?: number }): Promise<ResumoDoLog> {
  const base = { ...(opc.desdeMin ? { desdeMin: opc.desdeMin } : {}), linhas: 5000 };
  const primeira = await ler({ ...base, grep: 'executou por' });
  const lentas = primeira.entradas;
  const marcados = (await ler({ ...base, grep: '###', nivel: 'WARN' })).entradas;
  const erros = (await ler({ ...base, nivel: 'ERROR' })).entradas;
  const r = resumirLog(lentas, [...marcados, ...erros], opc.top ?? 15);
  return primeira.tamanho > 0 ? { ...r, arquivoBytes: primeira.tamanho, completo: primeira.tamanho <= BYTES_LIDOS_DO_LOG } : r;
}

export async function comandoLogsResumo(argv: string[], deps: { ler?: (p: ParametrosDeLog) => Promise<ResultadoLog> } = {}): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { server: { type: 'string' }, since: { type: 'string' }, top: { type: 'string' }, json: { type: 'boolean', default: false } } });
  if (!values.server || positionals.length > 0) throw new ErroFluigctl(`uso: fluigctl logs summary --server <nome> [--since 1h] [--top 15] [--json]\n\n${USO_LOGS_RESUMO}`, 2);
  const top = values.top === undefined ? 15 : Number(values.top);
  if (!Number.isInteger(top) || top < 1 || top > 200) throw new ErroFluigctl('--top vai de 1 a 200', 2);
  const desdeMin = values.since === undefined ? undefined : minutosDe(values.since);
  let ler = deps.ler;
  if (!ler) {
    const server = resolveServer(loadConfig(), values.server);
    const senha = resolvePassword(server);
    if (server.prod) throw new ErroFluigctl(`logs summary não lê produção (cada leitura pede a senha digitada): use fluigctl logs --server ${values.server} --grep "executou por"`, 5);
    ler = abrirLeitorDeLog({ server, nome: values.server, senha }).ler;
    console.error(`lendo o log de ${serverUrl(server)}…`);
  }
  const r = await lerEResumir(ler, { ...(desdeMin === undefined ? {} : { desdeMin }), top });
  if (values.json) { console.log(JSON.stringify({ servidor: values.server, ...r }, null, 2)); return; }
  console.log(formatarResumo(r, { servidor: values.server, ...(desdeMin === undefined ? {} : { desdeMin }) }));
}
