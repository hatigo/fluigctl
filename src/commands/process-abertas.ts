import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { consultarDataset } from '../fluig/dataset-rest.js';
import { login } from '../fluig/session.js';
import { semControle } from '../saida-segura.js';
import { carregarTodasAsVersoes, versoesDoProcesso } from './process-versions.js';

export const USO_ABERTAS = `  fluigctl process open-requests [<processId>] --server <nome> [--lista] [--json]
      as solicitações ABERTAS de cada processo (ou de um), contadas por versão do processo, marcando as que estão numa versão
      anterior à que roda hoje: o que sobra quando se publica uma versão nova. Só lê. O fluigctl NÃO converte solicitações de
      versão: o Fluig não expõe operação para isso (o SOAP de workflow não tem, e não achei rota REST documentada); a conversão é
      pela tela do Fluig, e este inventário diz o que converter. --lista mostra os números das solicitações`;

export interface VersaoAberta { versao: number; abertas: number; solicitacoes: number[]; desatualizada: boolean; emUso: boolean }
export interface ProcessoAberto { processId: string; versaoEmUso: number | undefined; total: number; versoes: VersaoAberta[]; desatualizadas: number }
export interface FontesAbertas {
  /** As linhas do dataset `workflowProcess` das solicitações abertas (status 0). */
  abertas(processId: string | undefined): Promise<Array<Record<string, unknown>>>;
  /** A versão que roda (a liberada) de um processo, ou `undefined` se não deu para saber. */
  versaoEmUso(processId: string): Promise<number | undefined>;
}

export function fontesDoServidor(server: Server, senha: string): FontesAbertas {
  const url = serverUrl(server);
  let cookie: string | undefined;
  let versoes: Record<string, unknown>[] | undefined;
  return {
    async abertas(processId) {
      cookie ??= await login(url, server.username, senha);
      const restricoes = [{ campo: 'status', inicial: '0', final: '0', tipo: 1 as const }, ...(processId ? [{ campo: 'processId', inicial: processId, final: processId, tipo: 1 as const }] : [])];
      return (await consultarDataset(url, cookie, { nome: 'workflowProcess', restricoes }))?.linhas ?? [];
    },
    async versaoEmUso(processId) {
      // Todas as versões de uma vez (uma consulta), em vez de um login e uma consulta por processo.
      try { return (await versoesDoProcesso({ server, senha, prompt: async () => '', linhas: (versoes ??= await carregarTodasAsVersoes(server, senha)) }, processId)).find((v) => v.emUso)?.versao; } catch { return undefined; }
    },
  };
}

/** Aberta de verdade: status 0 e sem data de fim (o filtro do servidor é confirmado aqui, para não contar uma finalizada). */
const estaAberta = (l: Record<string, unknown>): boolean => String(l['status']) === '0' && (l['endDateProcess'] === '' || l['endDateProcess'] === null || l['endDateProcess'] === undefined);

export async function inventarioDeAbertas(fontes: FontesAbertas, processId?: string): Promise<ProcessoAberto[]> {
  const porProcesso = new Map<string, Map<number, number[]>>();
  for (const l of (await fontes.abertas(processId)).filter(estaAberta)) {
    const id = String(l['processId'] ?? ''), versao = Number(l['version']), numero = Number(l['workflowProcessPK.processInstanceId']);
    if (!id || !Number.isInteger(versao) || (processId && id !== processId)) continue;
    const versoes = porProcesso.get(id) ?? new Map<number, number[]>();
    versoes.set(versao, [...(versoes.get(versao) ?? []), numero]);
    porProcesso.set(id, versoes);
  }
  const saida: ProcessoAberto[] = [];
  for (const id of [...porProcesso.keys()].sort()) {
    const emUso = await fontes.versaoEmUso(id);
    const versoes = [...porProcesso.get(id)!].sort((a, b) => b[0] - a[0]).map(([versao, nums]): VersaoAberta => ({ versao, abertas: nums.length, solicitacoes: nums.filter(Number.isFinite).sort((a, b) => a - b), emUso: versao === emUso, desatualizada: emUso !== undefined && versao < emUso }));
    saida.push({ processId: id, versaoEmUso: emUso, total: versoes.reduce((s, v) => s + v.abertas, 0), versoes, desatualizadas: versoes.filter((v) => v.desatualizada).reduce((s, v) => s + v.abertas, 0) });
  }
  return saida;
}

export async function comandoAbertas(argv: string[], fontesDe: (server: Server, senha: string) => FontesAbertas = fontesDoServidor): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { server: { type: 'string', short: 's' }, lista: { type: 'boolean', default: false }, json: { type: 'boolean', default: false } } });
  if (!values.server || positionals.length > 1) throw new ErroFluigctl(`uso: fluigctl process open-requests [<processId>] --server <nome> [--lista] [--json]\n\n${USO_ABERTAS}`, 2);
  const server = resolveServer(loadConfig(), values.server);
  const processos = await inventarioDeAbertas(fontesDe(server, resolvePassword(server)), positionals[0]);
  if (values.json) { console.log(JSON.stringify({ servidor: values.server, processos }, null, 2)); return; }
  if (processos.length === 0) { console.log(positionals[0] ? `nenhuma solicitação aberta de ${positionals[0]} em ${serverUrl(server)}` : `nenhuma solicitação aberta em ${serverUrl(server)}`); return; }
  for (const p of processos) {
    console.log(`${semControle(p.processId)}  ${p.total} aberta(s) · versão em uso: ${p.versaoEmUso === undefined ? 'não consegui saber' : `v${p.versaoEmUso}`}${p.desatualizadas ? ` · ${p.desatualizadas} em versão anterior` : ''}`);
    for (const v of p.versoes) {
      console.log(`  v${v.versao}  ${String(v.abertas).padStart(4)} aberta(s)  ${v.emUso ? '(em uso)' : v.desatualizada ? '(versão anterior: candidata a converter)' : ''}`);
      if (values.lista) console.log(`        ${v.solicitacoes.slice(0, 40).join(', ')}${v.solicitacoes.length > 40 ? `, ... (${v.solicitacoes.length})` : ''}`);
    }
  }
  const total = processos.reduce((s, p) => s + p.desatualizadas, 0);
  if (total > 0) console.log(`\n${total} solicitação(ões) aberta(s) em versão anterior. O fluigctl não converte: use a conversão de versão da tela do Fluig.`);
}
