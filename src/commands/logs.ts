import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { abrirLeitorDeLog, caminhoDoDatasetLog, DATASET_LOG, DESCRICAO_DATASET_LOG, LINHAS_MAXIMO_LOG, versaoDoScriptLog, type ParametrosDeLog, type ResultadoLog } from '../fluig/logs.js';
import { confirmProduction } from '../guard.js';
import { promptPassword } from '../prompt.js';
import { semControle } from '../saida-segura.js';
import { instalarDataset } from './sql.js';

export const USO_LOGS = `  fluigctl logs --server <nome> [--lines N] [--grep texto] [--level WARN] [--since 10m] [--follow] [--json]
      mostra o fim do server.log do Fluig: as últimas N entradas (padrão 200; uma entrada é a linha com data e as
      linhas de continuação, como a pilha de uma exceção), só as com o texto, do nível para cima, dos últimos
      minutos. --follow acompanha o que o servidor escreve (Ctrl+C encerra). O log vem de um dataset
      (dsFluigctlLog) que o "logs install" instala. Esse dataset não tem chave nem restrição de usuário:
      quem consulta datasets do servidor consegue ler o server.log, que pode ter dados de usuários
  fluigctl logs install --server <nome> [--dry-run]
      instala (ou atualiza) o dataset dsFluigctlLog no servidor Fluig. Em produção pede a senha digitada`;

/** `90s`, `10m`, `2h`, `1d` em minutos (segundos sobem para o minuto inteiro seguinte). */
export function minutosDe(texto: string): number {
  const m = /^(\d+)([smhd])$/.exec(texto.trim());
  if (!m || Number(m[1]) < 1) throw new ErroFluigctl('--since é um número com a unidade s, m, h ou d (exemplos: 90s, 10m, 2h, 1d)', 2);
  const n = Number(m[1]);
  return m[2] === 's' ? Math.ceil(n / 60) : m[2] === 'm' ? n : m[2] === 'h' ? n * 60 : n * 1440;
}

export interface Saida { entradas(lista: string[]): void; aviso(texto: string): void }

/** A primeira leitura e depois, a cada `intervaloMs`, o que foi escrito desde a anterior, até o sinal. */
export async function acompanharLog(
  leitor: { ler: (p: ParametrosDeLog) => Promise<ResultadoLog> },
  inicial: ParametrosDeLog,
  saida: Saida,
  sinal: AbortSignal,
  esperar: (ms: number, sinal: AbortSignal) => Promise<void>,
  intervaloMs = 2000,
): Promise<void> {
  const primeira = await leitor.ler(inicial);
  saida.entradas(primeira.entradas);
  let posicao = primeira.posicao;
  // Daqui em diante só vale o filtro de texto e de nível: "últimos N minutos" e "últimas N entradas" são da primeira leitura.
  const seguinte = (): ParametrosDeLog => ({ ...(inicial.grep === undefined ? {} : { grep: inicial.grep }), ...(inicial.nivel === undefined ? {} : { nivel: inicial.nivel }), linhas: LINHAS_MAXIMO_LOG, aPartirDe: posicao });
  while (!sinal.aborted) {
    await esperar(intervaloMs, sinal);
    if (sinal.aborted) break;
    const r = await leitor.ler(seguinte());
    if (r.rotacionado) saida.aviso('o server.log foi trocado (rotação): lendo o arquivo novo');
    if (r.pulado > 0) saida.aviso(`${r.pulado} bytes foram pulados: o servidor escreveu mais de 4 MB entre duas leituras`);
    saida.entradas(r.entradas);
    posicao = r.posicao;
  }
}

const dormir = (ms: number, sinal: AbortSignal): Promise<void> => new Promise((resolver) => {
  const t = setTimeout(resolver, ms);
  sinal.addEventListener('abort', () => { clearTimeout(t); resolver(); }, { once: true });
});

export async function comandoLogs(argv: string[], deps: { leitor?: Parameters<typeof acompanharLog>[0]; sinal?: AbortSignal; esperar?: typeof dormir } = {}): Promise<void> {
  const [sub, ...resto] = argv;
  if (sub === 'install') {
    return instalarDataset(resto, { nome: DATASET_LOG, descricao: DESCRICAO_DATASET_LOG, caminho: caminhoDoDatasetLog(), versao: versaoDoScriptLog() });
  }
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: { server: { type: 'string' }, lines: { type: 'string' }, grep: { type: 'string' }, level: { type: 'string' }, since: { type: 'string' }, follow: { type: 'boolean', default: false }, json: { type: 'boolean', default: false } },
  });
  if (!values.server) throw new ErroFluigctl(`informe --server <nome>\n\n${USO_LOGS}`, 2);
  const linhas = values.lines === undefined ? undefined : Number(values.lines);
  const inicial: ParametrosDeLog = { linhas, grep: values.grep, nivel: values.level, desdeMin: values.since === undefined ? undefined : minutosDe(values.since) };
  const server = resolveServer(loadConfig(), values.server);
  const senha = resolvePassword(server);
  await confirmProduction(server, senha, `logs --server ${values.server}`, promptPassword);
  const leitor = deps.leitor ?? abrirLeitorDeLog({ server, nome: values.server, senha });
  const escrever = (lista: string[]): void => {
    for (const e of lista) process.stdout.write(values.json ? `${JSON.stringify(e)}\n` : `${semControle(e, true)}\n`);
  };
  const aviso = (texto: string): void => { console.error(`fluigctl: ${texto}`); };
  if (!values.follow) {
    const r = await leitor.ler(inicial);
    escrever(r.entradas);
    console.error(`${r.entradas.length} entrada(s) de ${r.arquivo || 'server.log'} em ${serverUrl(server)}${r.pulado > 0 ? ` — ${r.pulado} bytes antigos não couberam em 4 MB` : ''}`);
    return;
  }
  const parar = new AbortController();
  const sinal = deps.sinal ?? parar.signal;
  if (!deps.sinal) process.once('SIGINT', () => parar.abort());
  await acompanharLog(leitor, inicial, { entradas: escrever, aviso }, sinal, deps.esperar ?? dormir);
}
