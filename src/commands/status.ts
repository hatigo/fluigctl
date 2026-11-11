import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, serverUrl, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { consultarDataset } from '../fluig/dataset-rest.js';
import { DATASET_LOG, versaoDoScriptLog } from '../fluig/logs.js';
import { DATASET_SQL, versaoDoScript } from '../fluig/consulta-sql.js';
import { findUserByLogin, login, ping } from '../fluig/session.js';
import { criarClienteRm } from '../rm/dataserver.js';
import { loadRmConfig, resolveRmPassword, type ServidorRm } from '../rm/config.js';
import { semControle } from '../saida-segura.js';

export const USO_STATUS = `  fluigctl status [--server <nome>]... [--producao] [--sem-datasets] [--timeout <s>] [--json]
      o estado de cada servidor Fluig e RM cadastrado: responde, em quantos ms, se o cadastro bate com o servidor, e a
      versão dos datasets auxiliares do fluigctl (dsFluigctlSql e dsFluigctlLog): atual, desatualizado ou ausente.
      Só lê. Servidor de produção fica de fora, porque cada consulta abre uma sessão (e uma sessão ocupa licença):
      só entra se você o nomear com --server ou usar --producao`;

export type EstadoAuxiliar = { estado: 'atual' | 'desatualizado' | 'ausente' | 'erro'; instalada?: string; esperada: string; erro?: string };
export interface EstadoFluig {
  nome: string; url: string; prod: boolean;
  /** `false` quando a senha não está em nenhuma das fontes: nada foi tentado no servidor. */
  senha: boolean; ok: boolean; ms?: number; erro?: string; divergencias: string[];
  sql?: EstadoAuxiliar; log?: EstadoAuxiliar;
}
export interface EstadoRm { nome: string; url: string; prod: boolean; senha: boolean; ok: boolean; ms?: number; erro?: string; consultas?: number }
export interface Sondas {
  fluig(server: Server, senha: string, opcoes: { datasets: boolean }, sinal: AbortSignal): Promise<Pick<EstadoFluig, 'ok' | 'divergencias' | 'sql' | 'log'>>;
  rm(rm: ServidorRm, senha: string, sinal: AbortSignal): Promise<{ consultas: number }>;
}

const restricao = (campo: string, valor: string) => ({ campo, inicial: valor, final: valor, tipo: 1 as const });

async function versaoAuxiliar(url: string, cookie: string, nome: string, esperada: string, sinal: AbortSignal): Promise<EstadoAuxiliar> {
  try {
    sinal.throwIfAborted();
    const r = await consultarDataset(url, cookie, { nome, restricoes: [restricao('OPERACAO', 'VERSAO')] });
    if (!r || !r.colunas.includes('VERSAO')) return { estado: 'ausente', esperada };
    const instalada = String(r.linhas[0]?.['VERSAO'] ?? '');
    return { estado: instalada === esperada ? 'atual' : 'desatualizado', instalada, esperada };
  } catch (erro) { return { estado: 'erro', esperada, erro: erro instanceof Error ? erro.message : String(erro) }; }
}

export const sondasPadrao: Sondas = {
  async fluig(server, senha, opcoes, sinal) {
    const url = serverUrl(server);
    const cookie = await login(url, server.username, senha, sinal);
    const ok = await ping(url, cookie, sinal);
    const usuario = await findUserByLogin(url, cookie, server.username, sinal);
    const divergencias: string[] = [];
    if (usuario.companyId !== server.companyId) divergencias.push(`companyId cadastrado é ${server.companyId}, mas o servidor diz ${usuario.companyId}`);
    if (usuario.userCode !== server.userCode) divergencias.push(`userCode cadastrado é "${server.userCode}", mas o servidor diz "${usuario.userCode}"`);
    if (!opcoes.datasets) return { ok, divergencias };
    return {
      ok, divergencias,
      sql: await versaoAuxiliar(url, cookie, DATASET_SQL, versaoDoScript(), sinal),
      log: await versaoAuxiliar(url, cookie, DATASET_LOG, versaoDoScriptLog(), sinal),
    };
  },
  async rm(rm, senha, sinal) {
    const linhas = await criarClienteRm(rm, senha, fetch, sinal).listar({ coligada: 0, aplicacao: 'T', prefixo: '00.' });
    return { consultas: linhas.length };
  },
};

async function emLotes<T>(itens: readonly T[], simultaneos: number, trabalho: (item: T) => Promise<void>): Promise<void> {
  let proximo = 0;
  await Promise.all(Array.from({ length: Math.min(simultaneos, itens.length) }, async () => { while (proximo < itens.length) await trabalho(itens[proximo++]!); }));
}

const mensagem = (erro: unknown): string => {
  const e = erro instanceof Error ? erro : new Error(String(erro));
  const causa = e.cause instanceof Error && e.cause.message !== e.message ? ` (${e.cause.message})` : '';
  return semControle(`${e.name === 'TimeoutError' ? 'não respondeu a tempo' : e.message}${causa}`).slice(0, 200);
};

export interface ResultadoStatus { fluig: EstadoFluig[]; rm: EstadoRm[]; ignorados: string[] }

export async function levantarStatus(opcoes: { nomes?: string[]; producao?: boolean; datasets?: boolean; timeoutMs?: number }, sondas: Sondas = sondasPadrao, agora: () => number = Date.now): Promise<ResultadoStatus> {
  const nomes = opcoes.nomes ?? [];
  const config = loadConfig(), rmConfig = loadRmConfig();
  const conhecidos = new Set([...Object.keys(config.servers), ...Object.keys(rmConfig.rms)]);
  const desconhecido = nomes.find((n) => !conhecidos.has(n));
  if (desconhecido) throw new ErroFluigctl(`"${desconhecido}" não está cadastrado. Disponíveis: ${[...conhecidos].sort().join(', ') || '(nenhum)'}`, 3);
  const entra = (nome: string, prod: boolean): boolean => (nomes.length ? nomes.includes(nome) : prod ? !!opcoes.producao : true);
  const ignorados: string[] = [];
  const fluig: EstadoFluig[] = [], rm: EstadoRm[] = [];
  const tarefas: Array<() => Promise<void>> = [];
  const sinal = () => AbortSignal.timeout(opcoes.timeoutMs ?? 10_000);

  for (const [nome, server] of Object.entries(config.servers).sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!entra(nome, !!server.prod)) { ignorados.push(nome); continue; }
    const estado: EstadoFluig = { nome, url: serverUrl(server), prod: !!server.prod, senha: true, ok: false, divergencias: [] };
    fluig.push(estado);
    let senha: string;
    try { senha = resolvePassword(server); } catch { estado.senha = false; estado.erro = `sem senha (${server.passwordEnv})`; continue; }
    tarefas.push(async () => {
      const inicio = agora();
      try { Object.assign(estado, await sondas.fluig(server, senha, { datasets: opcoes.datasets !== false }, sinal())); }
      catch (erro) { estado.erro = mensagem(erro); }
      estado.ms = agora() - inicio;
    });
  }
  for (const [nome, servidor] of Object.entries(rmConfig.rms).sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!entra(nome, !!servidor.prod)) { ignorados.push(nome); continue; }
    const estado: EstadoRm = { nome, url: servidor.url, prod: !!servidor.prod, senha: true, ok: false };
    rm.push(estado);
    let senha: string;
    try { senha = resolveRmPassword(servidor); } catch { estado.senha = false; estado.erro = `sem senha (${servidor.passwordEnv})`; continue; }
    tarefas.push(async () => {
      const inicio = agora();
      try { estado.consultas = (await sondas.rm(servidor, senha, sinal())).consultas; estado.ok = true; }
      catch (erro) { estado.erro = mensagem(erro); }
      estado.ms = agora() - inicio;
    });
  }
  await emLotes(tarefas, 4, (t) => t());
  return { fluig, rm, ignorados };
}

const AUX: Record<EstadoAuxiliar['estado'], string> = { atual: 'atual', desatualizado: 'desatualizado', ausente: 'ausente', erro: 'erro' };
const aux = (nome: string, a: EstadoAuxiliar | undefined): string => (a ? `${nome} ${a.estado === 'atual' ? `v${a.instalada} (atual)` : a.estado === 'desatualizado' ? `v${a.instalada} (desatualizado: o fluigctl usa a v${a.esperada})` : a.estado === 'ausente' ? 'não instalado' : `${AUX.erro}: ${semControle(a.erro ?? '').slice(0, 80)}`}` : '');

export async function comandoStatus(argv: string[], sondas: Sondas = sondasPadrao): Promise<void> {
  const { values } = parseArgs({ args: argv, allowPositionals: false, options: { server: { type: 'string', multiple: true, short: 's' }, producao: { type: 'boolean', default: false }, 'sem-datasets': { type: 'boolean', default: false }, timeout: { type: 'string' }, json: { type: 'boolean', default: false } } });
  const segundos = values.timeout === undefined ? 10 : Number(values.timeout);
  if (!Number.isFinite(segundos) || segundos < 1 || segundos > 120) throw new ErroFluigctl('--timeout vai de 1 a 120 segundos', 2);
  const r = await levantarStatus({ nomes: values.server ?? [], producao: values.producao, datasets: !values['sem-datasets'], timeoutMs: segundos * 1000 }, sondas);
  if (values.json) { console.log(JSON.stringify(r, null, 2)); return; }
  const linha = (e: { nome: string; url: string; prod: boolean; ok: boolean; ms?: number; erro?: string }, resto: string[]): string =>
    `  ${e.nome.padEnd(22)} ${(e.prod ? 'PRODUÇÃO ' : '').padEnd(9)}${e.ok ? 'ok  ' : 'FALHA'} ${e.ms === undefined ? '       ' : `${String(e.ms).padStart(5)} ms`}  ${e.erro ? e.erro : resto.filter(Boolean).join(' · ')}`;
  console.log('Fluig');
  if (!r.fluig.length) console.log('  (nenhum servidor entrou)');
  for (const e of r.fluig) {
    console.log(linha(e, [aux('sql', e.sql), aux('log', e.log), ...e.divergencias.map((d) => `DIVERGE: ${d}`)]));
  }
  console.log('RM');
  if (!r.rm.length) console.log('  (nenhum RM entrou)');
  for (const e of r.rm) console.log(linha(e, [e.consultas === undefined ? '' : `${e.consultas} consulta(s) 00.* na coligada 0`]));
  if (r.ignorados.length) console.log(values.server?.length ? `\nnão pedidos: ${r.ignorados.join(', ')}` : `\nde fora (produção; use --server <nome> ou --producao): ${r.ignorados.join(', ')}`);
}
