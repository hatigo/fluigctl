import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import type { Substituicao, SubstituicaoSoap } from '../fluig/admin-rest.js';
import { confirmProduction } from '../guard.js';
import { promptPassword } from '../prompt.js';
import { emitirJson, saidaJson } from '../saida-json.js';
import { semControle } from '../saida-segura.js';
import { exigirUsuario, porta, type OpcoesAdmin } from './admin-comum.js';

/**
 * Substitutos: quem responde pelas tarefas de quem, e até quando. O titular é
 * quem sai; o substituto assume as tarefas de workflow (e as de GED, se pedido)
 * no período. Os argumentos são logins; o Fluig guarda pelo código (userCode).
 *
 * A lista vem do REST v2 (que tem nome, login e os processos) e o escopo
 * workflow/GED vem do SOAP, que é também quem escreve. Uma substituição é o
 * par (titular, substituto): `set` cria ou altera esse par.
 */

export const USO_REPLACEMENT = `  fluigctl replacement ls --server <nome> [--user <titular>] [--replaced-by <substituto>] [--json]
  fluigctl replacement show <login> --server <nome> [--json]
  fluigctl replacement set <titular> <substituto> --server <nome> --end AAAA-MM-DD [--start AAAA-MM-DD]
                              [--workflow | --no-workflow] [--ged | --no-ged] [--dry-run]
  fluigctl replacement remove <titular> <substituto> --server <nome> [--dry-run]
      substitutos (o titular sai, o substituto assume as tarefas no período). show traz o escopo (workflow/GED) e
      também de quem a pessoa é substituta. set cria o par ou altera só o que for passado (--start, se novo, é hoje;
      --workflow liga por padrão, --ged não). Escopo por processo só pela tela do Fluig`;

export interface SubstituicaoVista extends Substituicao {
  vigente: boolean;
}

export interface DetalheDeSubstituicao extends SubstituicaoVista {
  workflow: boolean;
  ged: boolean;
}

/** Hoje, AAAA-MM-DD, no fuso desta máquina. */
export function hoje(agora = new Date()): string {
  const d = new Date(agora.getTime() - agora.getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 10);
}

const vista = (s: Substituicao, dia: string): SubstituicaoVista => ({ ...s, vigente: s.inicio <= dia && dia <= s.fim });

function dataValida(texto: string, opcao: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(texto);
  const d = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : undefined;
  if (!d || d.toISOString().slice(0, 10) !== texto) throw new ErroFluigctl(`${opcao} é uma data AAAA-MM-DD válida (recebi "${texto}")`, 2);
  return texto;
}

export async function listarSubstituicoes(o: OpcoesAdmin, filtro: { titular?: string; substituto?: string }, dia = hoje()): Promise<SubstituicaoVista[]> {
  // Login que não existe é erro (saída 6), e não um filtro que o servidor ignoraria devolvendo tudo ou nada.
  const titular = filtro.titular ? (await exigirUsuario(o, filtro.titular)).code : undefined;
  const substituto = filtro.substituto ? (await exigirUsuario(o, filtro.substituto)).code : undefined;
  const lista = await porta(o).substituicoes({ ...(titular ? { titular } : {}), ...(substituto ? { substituto } : {}) });
  return lista
    .filter((s) => (!titular || s.titular.code === titular) && (!substituto || s.substituto.code === substituto))
    .map((s) => vista(s, dia));
}

export async function verSubstituicoes(o: OpcoesAdmin, login: string, dia = hoje()): Promise<{ login: string; substitutos: DetalheDeSubstituicao[]; substituiQuem: SubstituicaoVista[] }> {
  const u = await exigirUsuario(o, login);
  const p = porta(o);
  const substitutos = (await p.substituicoes({ titular: u.code })).filter((s) => s.titular.code === u.code);
  const detalhes: DetalheDeSubstituicao[] = [];
  for (const s of substitutos) {
    const d = await p.detalheDaSubstituicao(u.code, s.substituto.code);
    detalhes.push({ ...vista(s, dia), workflow: d.workflow, ged: d.ged });
  }
  const substituiQuem = (await p.substituicoes({ substituto: u.code })).filter((s) => s.substituto.code === u.code).map((s) => vista(s, dia));
  return { login: u.login, substitutos: detalhes, substituiQuem };
}

export interface PedidoDeSubstituicao {
  inicio?: string;
  fim?: string;
  workflow?: boolean;
  ged?: boolean;
}

export interface ResultadoSet {
  titular: string;
  substituto: string;
  acao: 'criar' | 'alterar' | 'nada';
  feito: boolean;
  antes?: SubstituicaoSoap;
  depois: SubstituicaoSoap;
}

const mesmo = (a: SubstituicaoSoap, b: SubstituicaoSoap): boolean => a.inicio === b.inicio && a.fim === b.fim && a.workflow === b.workflow && a.ged === b.ged;

export async function definirSubstituicao(o: OpcoesAdmin, titularLogin: string, substitutoLogin: string, pedido: PedidoDeSubstituicao, dryRun = false, dia = hoje()): Promise<ResultadoSet> {
  if (pedido.inicio) dataValida(pedido.inicio, '--start');
  if (pedido.fim) dataValida(pedido.fim, '--end');
  const titular = await exigirUsuario(o, titularLogin);
  const substituto = await exigirUsuario(o, substitutoLogin);
  if (titular.code === substituto.code) throw new ErroFluigctl('titular e substituto são a mesma pessoa', 2);
  const p = porta(o);
  const atual = (await p.substituicoes({ titular: titular.code, substituto: substituto.code })).find((s) => s.titular.code === titular.code && s.substituto.code === substituto.code);
  // O SOAP, que é quem escreve, não tem o escopo por processo: alterar por ele poderia apagar a lista. Fica para a tela.
  if (atual && atual.processos.length) {
    throw new ErroFluigctl(`a substituição de ${titular.login} por ${substituto.login} vale só para ${atual.processos.join(', ')}; o fluigctl não altera substituição por processo (o SOAP não leva essa lista). Altere pela tela do Fluig, ou remova e crie de novo`, 2);
  }
  const antes = atual ? await p.detalheDaSubstituicao(titular.code, substituto.code) : undefined;
  if (!antes && !pedido.fim) throw new ErroFluigctl('substituição nova pede --end AAAA-MM-DD (até quando o substituto responde)', 2);
  const depois: SubstituicaoSoap = {
    colleagueId: titular.code,
    replacementId: substituto.code,
    inicio: pedido.inicio ?? antes?.inicio ?? dia,
    fim: pedido.fim ?? antes!.fim,
    workflow: pedido.workflow ?? antes?.workflow ?? true,
    ged: pedido.ged ?? antes?.ged ?? false,
  };
  if (depois.inicio > depois.fim) throw new ErroFluigctl(`o início (${depois.inicio}) é depois do fim (${depois.fim})`, 2);
  if (!depois.workflow && !depois.ged) throw new ErroFluigctl('com --no-workflow e sem --ged o substituto não assume nada; para acabar com a substituição use replacement remove', 2);
  const base = { titular: titular.login, substituto: substituto.login, ...(antes ? { antes } : {}), depois };
  if (antes && mesmo(antes, depois)) return { ...base, acao: 'nada', feito: false };
  const acao = antes ? 'alterar' : 'criar';
  if (dryRun) return { ...base, acao, feito: false };
  await confirmProduction(o.server, o.senha, `${acao === 'criar' ? 'pôr' : 'alterar'} ${substituto.login} como substituto de ${titular.login} (${depois.inicio} a ${depois.fim})`, o.prompt);
  const resposta = acao === 'criar' ? await p.criarSubstituicao(depois) : await p.alterarSubstituicao(depois);
  // O SOAP responde um texto livre; só vale o que se relê. A data também: se o servidor a gravou num fuso deslocado, aparece aqui.
  const relido = await p.detalheDaSubstituicao(titular.code, substituto.code).catch(() => undefined);
  if (!relido || !mesmo(relido, depois)) {
    throw new ErroFluigctl(`o servidor respondeu "${resposta.slice(0, 200)}", mas a substituição relida ${relido ? `está ${relido.inicio} a ${relido.fim}, workflow ${relido.workflow}, GED ${relido.ged}` : 'não existe'}`, 7);
  }
  return { ...base, acao, feito: true };
}

export async function removerSubstituicao(o: OpcoesAdmin, titularLogin: string, substitutoLogin: string, dryRun = false): Promise<{ titular: string; substituto: string; removida: boolean; naoHavia: boolean }> {
  const titular = await exigirUsuario(o, titularLogin);
  const substituto = await exigirUsuario(o, substitutoLogin);
  const p = porta(o);
  const ha = async () => (await p.substituicoes({ titular: titular.code, substituto: substituto.code })).some((s) => s.titular.code === titular.code && s.substituto.code === substituto.code);
  const base = { titular: titular.login, substituto: substituto.login };
  if (!(await ha())) return { ...base, removida: false, naoHavia: true };
  if (dryRun) return { ...base, removida: false, naoHavia: false };
  await confirmProduction(o.server, o.senha, `tirar ${substituto.login} como substituto de ${titular.login}`, o.prompt);
  const resposta = await p.removerSubstituicao(titular.code, substituto.code);
  if (await ha()) throw new ErroFluigctl(`o servidor respondeu "${resposta.slice(0, 200)}", mas a substituição continua lá`, 7);
  return { ...base, removida: true, naoHavia: false };
}

const linha = (s: SubstituicaoVista): string =>
  `${s.titular.login} → ${s.substituto.login}  ${s.inicio} a ${s.fim}${s.vigente ? '  (vigente)' : ''}${s.processos.length ? `  processos: ${s.processos.join(', ')}` : ''}`;

export async function comandoReplacement(argv: string[]): Promise<void> {
  const sub = argv[0];
  const uso = `uso:\n${USO_REPLACEMENT}`;
  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    allowNegative: true,
    options: {
      server: { type: 'string', short: 's' },
      user: { type: 'string' },
      'replaced-by': { type: 'string' },
      start: { type: 'string' },
      end: { type: 'string' },
      workflow: { type: 'boolean' },
      ged: { type: 'boolean' },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  if (!values.server || !sub) throw new ErroFluigctl(uso, 2);
  const servidor = resolveServer(loadConfig(), values.server);
  const o: OpcoesAdmin = { server: servidor, senha: resolvePassword(servidor), prompt: promptPassword };
  const alvo = `${values.server} (${serverUrl(servidor)})`;
  const dry = values['dry-run'];
  const s = (t: string) => semControle(t);

  if (sub === 'ls') {
    const lista = await listarSubstituicoes(o, { ...(values.user ? { titular: values.user } : {}), ...(values['replaced-by'] ? { substituto: values['replaced-by'] } : {}) });
    if (saidaJson()) { emitirJson(lista); return; }
    if (lista.length === 0) console.log(`nenhuma substituição em ${alvo} com esses filtros`);
    for (const x of lista) console.log(s(linha(x)));
    return;
  }
  const titular = positionals[0];
  if (!titular) throw new ErroFluigctl(uso, 2);

  if (sub === 'show') {
    const r = await verSubstituicoes(o, titular);
    if (saidaJson()) { emitirJson(r); return; }
    console.log(r.substitutos.length ? `substitutos de ${r.login}:` : `${r.login} não tem substituto em ${alvo}`);
    for (const x of r.substitutos) console.log(s(`  ${linha(x)}  [${[x.workflow ? 'workflow' : '', x.ged ? 'GED' : ''].filter(Boolean).join(' + ')}]`));
    if (r.substituiQuem.length) {
      console.log(`${r.login} é substituto de:`);
      for (const x of r.substituiQuem) console.log(s(`  ${linha(x)}`));
    }
    return;
  }
  const substituto = positionals[1];
  if (!substituto) throw new ErroFluigctl(uso, 2);

  if (sub === 'set') {
    const r = await definirSubstituicao(o, titular, substituto, {
      ...(values.start ? { inicio: values.start } : {}), ...(values.end ? { fim: values.end } : {}),
      ...(values.workflow !== undefined ? { workflow: values.workflow } : {}), ...(values.ged !== undefined ? { ged: values.ged } : {}),
    }, dry);
    const d = r.depois;
    const escopo = [d.workflow ? 'workflow' : '', d.ged ? 'GED' : ''].filter(Boolean).join(' + ');
    const desc = `${r.substituto} substitui ${r.titular} de ${d.inicio} a ${d.fim} (${escopo})`;
    if (r.acao === 'nada') console.log(`${desc} já está assim em ${alvo}; nada foi feito`);
    else if (dry) console.log(`[dry-run] ${r.acao === 'criar' ? 'criaria' : `alteraria (era ${r.antes!.inicio} a ${r.antes!.fim})`}: ${desc} em ${alvo}. Nada foi enviado.`);
    else console.log(`${r.acao === 'criar' ? 'criada' : 'alterada'}: ${desc} (conferido no servidor)`);
    return;
  }
  if (sub === 'remove') {
    const r = await removerSubstituicao(o, titular, substituto, dry);
    if (r.naoHavia) console.log(`${r.substituto} não é substituto de ${r.titular} em ${alvo}; nada foi feito`);
    else if (dry) console.log(`[dry-run] ${r.substituto} deixaria de substituir ${r.titular} em ${alvo}. Nada foi enviado.`);
    else console.log(`${r.substituto} não substitui mais ${r.titular} (conferido no servidor)`);
    return;
  }
  throw new ErroFluigctl(uso, 2);
}
