import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { apiDoServidor, exigir2xx, type ChamadaApi } from '../fluig/api-rest.js';
import { abertasDaVersao, exigirVersao, versoesPelaApi, type VersaoApi } from '../fluig/process-api.js';
import { confirmProduction, type PromptSenha } from '../guard.js';
import { promptPassword } from '../prompt.js';
import { paraJson, paraTexto } from '../rm/tabela.js';
import { semControle } from '../saida-segura.js';
import { converter, lerMapa, lerSolicitacoes, planejarConversao, type PlanoDeConversao, type ResultadoDaConversao } from './process-convert.js';
import { calcularPrazo } from './process-deadline.js';
import { errosDoProcesso } from './process-error-log.js';
import { definicaoDoProcesso, imprimirDefinicao, prazoLegivel } from './process-states.js';

export const USO_PROCESS_ADMIN = `  fluigctl process states <processId> --server <nome> [--version N] [--json]
      a definição de uma versão (padrão: a em uso): cada etapa com sequence, nome, tipo, prazo e QUEM a recebe — o mecanismo de
      atribuição e a configuração dele (grupo, papel, campo, executor). Mecanismo customizado sai marcado [CUSTOMIZADO]: é código,
      e se ele não devolve ninguém a etapa trava. Só lê
  fluigctl process error-log <processId|número> --server <nome> [--full] [--limit 50] [--json]
      o log de erro do motor de workflow (PROCES_WORKFLOW_ERROR_LOG): o que o Fluig tentou numa solicitação (enviar, mover,
      temporizador) e falhou. Um número é uma solicitação; um nome, todas as do processo. --full traz o stack trace. Lê pelo
      dsFluigctlSql (fluigctl sql install), sem gravar nada no servidor; o payload, que tem o formulário, fica de fora
  fluigctl process deadline --server <nome> (--from <data> --duration 8h | --to <data> --duration 8h | --from <data> --to <data>)
                            [--local <localId>] [--period <periodId>] [--json]
      prazo em HORÁRIO ÚTIL pelo calendário do servidor: o fim a partir do início, o início a partir do fim, ou a duração útil entre
      duas datas. A duração leva unidade (8h, 1h30m, 45m, 28800s): a API conta em segundos. Datas em ISO (2026-11-24T08:00-04:00),
      ou "agora"; sem fuso, vale a hora do servidor. Só lê
  fluigctl process withdraw <processId> --version N --server <nome> [--dry-run]
      RETIRA do ar uma versão liberada (o inverso do release): o jeito de desfazer uma publicação ruim, e o passo antes de apagar
  fluigctl process delete-version <processId> --version N --server <nome> [--dry-run]
      APAGA uma versão. Recusa a liberada (retire antes), a única (apagá-la some com o processo inteiro) e a que tem solicitação aberta
  fluigctl process convert-requests <processId> --from N --to M --server <nome> [--requests 1,2 | --all] [--map 66=29]... [--dry-run] [--json]
      converte solicitações ABERTAS da versão N para a M. Sem --requests nem --all, só mostra o plano: cada etapa ocupada e para
      onde vai (a mesma sequence no destino; --map origem=destino completa ou troca). Converter FINALIZA as tarefas abertas e cria
      outras no destino, sem volta: leia o plano antes. Recusa sem enviar nada se alguma etapa ocupada não tem destino. Uma
      solicitação por vez, conferida relendo a versão dela; a primeira que falha para o lote`;

const SUBS = ['states', 'error-log', 'deadline', 'withdraw', 'delete-version', 'convert-requests'] as const;
type Sub = (typeof SUBS)[number];
export const ehProcessAdmin = (s: string | undefined): s is Sub => (SUBS as readonly string[]).includes(s ?? '');

const OPCOES: Record<Sub, string[]> = {
  states: ['version', 'json'], 'error-log': ['full', 'limit', 'json'], deadline: ['from', 'to', 'duration', 'local', 'period', 'json'],
  withdraw: ['version', 'dry-run'], 'delete-version': ['version', 'dry-run'], 'convert-requests': ['from', 'to', 'requests', 'all', 'map', 'dry-run', 'json'],
};

export interface OpcoesVersaoAdmin { server: Server; senha: string; prompt: PromptSenha; chamar: ChamadaApi }

const estado = (v: VersaoApi | undefined): string => (!v ? 'não existe' : v.emUso ? 'em uso (liberada)' : v.emEdicao ? 'em edição' : v.ativa ? 'liberada' : 'antiga');

/**
 * Retirar uma versão do ar (`POST .../process-versions/{N}/withdraw`). Só a liberada: é o que a operação desfaz.
 * Conferido relendo as versões: se ela continua liberada depois do OK, é erro.
 */
export async function retirarVersao(o: OpcoesVersaoAdmin, processId: string, versao: number, dryRun = false): Promise<{ antes: VersaoApi; depois?: VersaoApi; abertas: number; emUsoDepois?: number }> {
  const onde = serverUrl(o.server);
  const { alvo } = await exigirVersao(o.chamar, processId, onde, versao);
  const antes = alvo!;
  if (!antes.ativa || antes.emEdicao) throw new ErroFluigctl(`a versão ${versao} de ${processId} não está liberada (${estado(antes)}): não há o que retirar`, 6);
  const abertas = (await abertasDaVersao(o.chamar, processId, versao)).length;
  if (dryRun) return { antes, abertas };
  await confirmProduction(o.server, o.senha, `retirar do ar a versão ${versao} de ${processId}${antes.emUso ? ' (a que novas solicitações usam)' : ''}`, o.prompt);
  exigir2xx(await o.chamar({ metodo: 'POST', caminho: `/process-management/api/v2/processes/${encodeURIComponent(processId)}/process-versions/${versao}/withdraw` }), `retirar a versão ${versao} de ${processId}`);
  const versoes = await versoesPelaApi(o.chamar, processId);
  const depois = versoes.find((v) => v.versao === versao);
  if (depois && depois.ativa && !depois.emEdicao) throw new ErroFluigctl(`o servidor respondeu OK, mas a versão ${versao} de ${processId} continua liberada`, 7);
  return { antes, ...(depois ? { depois } : {}), abertas, ...(versoes.find((v) => v.emUso) ? { emUsoDepois: versoes.find((v) => v.emUso)!.versao } : {}) };
}

/**
 * Apagar uma versão (`DELETE .../process-versions/{N}`). Recusa antes de enviar o que o Fluig recusaria, ou faria pior:
 * - liberada: o servidor devolve BPMProcessDefinitionVersionReleasedException; retire antes;
 * - a única: o Fluig apaga a DEFINIÇÃO do processo inteira (medido pelo fluig-mcp: o GET seguinte dá ProcessDefinitionNotFound);
 * - com solicitação aberta: elas ficariam sem a versão em que correm.
 */
export async function apagarVersao(o: OpcoesVersaoAdmin, processId: string, versao: number, dryRun = false): Promise<{ antes: VersaoApi }> {
  const onde = serverUrl(o.server);
  const { versoes, alvo } = await exigirVersao(o.chamar, processId, onde, versao);
  const antes = alvo!;
  if (antes.ativa && !antes.emEdicao) throw new ErroFluigctl(`a versão ${versao} de ${processId} está liberada: retire-a antes com fluigctl process withdraw ${processId} --version ${versao} --server <nome>`, 6);
  if (versoes.length === 1) throw new ErroFluigctl(`a versão ${versao} é a única de ${processId}: apagá-la apaga o processo inteiro, e o fluigctl não faz isso`, 6);
  const abertas = await abertasDaVersao(o.chamar, processId, versao);
  if (abertas.length) throw new ErroFluigctl(`a versão ${versao} de ${processId} tem ${abertas.length} solicitação(ões) aberta(s) (${abertas.slice(0, 10).join(', ')}${abertas.length > 10 ? ', ...' : ''}): converta-as antes (fluigctl process convert-requests) ou deixe a versão`, 6);
  if (dryRun) return { antes };
  await confirmProduction(o.server, o.senha, `APAGAR a versão ${versao} de ${processId}`, o.prompt);
  exigir2xx(await o.chamar({ metodo: 'DELETE', caminho: `/process-management/api/v2/processes/${encodeURIComponent(processId)}/process-versions/${versao}` }), `apagar a versão ${versao} de ${processId}`);
  if ((await versoesPelaApi(o.chamar, processId)).some((v) => v.versao === versao)) throw new ErroFluigctl(`o servidor respondeu OK, mas a versão ${versao} de ${processId} continua na lista`, 7);
  return { antes };
}

function inteiroPositivo(v: string | undefined, nome: string): number | undefined {
  if (v === undefined) return undefined;
  if (!/^\d+$/.test(v) || Number(v) < 1) throw new ErroFluigctl(`${nome} é um número inteiro positivo (recebi "${v}")`, 2);
  return Number(v);
}

function imprimirPlano(p: PlanoDeConversao): void {
  console.log(`${semControle(p.processId)}: v${p.de} → v${p.para} · ${p.solicitacoes.length} solicitação(ões)${p.solicitacoes.length !== p.abertas.length ? ` de ${p.abertas.length} aberta(s) na v${p.de}` : ''}`);
  for (const par of p.pares) {
    const destino = par.para === undefined ? 'SEM DESTINO' : `${par.para} ${semControle(par.nomePara)}`;
    console.log(`  ${String(par.de).padStart(4)} ${semControle(par.nomeDe)}  →  ${destino}${par.manual ? '  (--map)' : ''}  · ${par.solicitacoes.length}: ${par.solicitacoes.slice(0, 15).join(', ')}${par.solicitacoes.length > 15 ? ', ...' : ''}`);
  }
  for (const a of p.avisos) console.log(`  aviso: ${semControle(a)}`);
  for (const pr of p.problemas) console.log(`  PROBLEMA: ${semControle(pr)}`);
}

export async function comandoProcessAdmin(sub: Sub, argv: string[], prompt: PromptSenha = promptPassword, chamarDe: (s: Server, senha: string) => ChamadaApi = apiDoServidor): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' }, version: { type: 'string' }, json: { type: 'boolean', default: false }, 'dry-run': { type: 'boolean', default: false },
      full: { type: 'boolean', default: false }, limit: { type: 'string' },
      from: { type: 'string' }, to: { type: 'string' }, duration: { type: 'string' }, local: { type: 'string' }, period: { type: 'string' },
      requests: { type: 'string' }, all: { type: 'boolean', default: false }, map: { type: 'string', multiple: true },
    },
  });
  const uso = `uso:\n${USO_PROCESS_ADMIN}`;
  // Uma opção de outro subcomando seria ignorada em silêncio (um --version no deadline, um --all no withdraw): recusa.
  const alheia = Object.keys(values).filter((k) => k !== 'server' && (values as Record<string, unknown>)[k] !== undefined && (values as Record<string, unknown>)[k] !== false && !OPCOES[sub].includes(k));
  if (alheia.length) throw new ErroFluigctl(`process ${sub} não aceita ${alheia.map((k) => `--${k}`).join(', ')} (veja fluigctl help)`, 2);
  if (!values.server) throw new ErroFluigctl(uso, 2);
  const id = positionals[0];
  if (sub === 'deadline' ? positionals.length > 0 : !id || positionals.length > 1) throw new ErroFluigctl(uso, 2);
  const nomeServidor = values.server;
  const server = resolveServer(loadConfig(), nomeServidor);
  const dry = values['dry-run'];

  if (sub === 'convert-requests') {
    const de = inteiroPositivo(values.from, '--from'), para = inteiroPositivo(values.to, '--to');
    if (de === undefined || para === undefined) throw new ErroFluigctl('convert-requests precisa de --from <versão> e --to <versão>', 2);
    if (values.all && values.requests !== undefined) throw new ErroFluigctl('use --requests OU --all', 2);
    const selecao = values.all ? 'todas' as const : values.requests !== undefined ? lerSolicitacoes(values.requests) : undefined;
    const senha = resolvePassword(server);
    const chamar = chamarDe(server, senha);
    const plano = await planejarConversao(chamar, server, { processId: id!, de, para, ...(selecao ? { selecao } : {}), mapa: lerMapa(values.map) });
    if (!selecao || dry) {
      // Plano com problema sai com 6, como sairia a conversão: quem lê por programa não precisa ler o texto.
      if (plano.problemas.length) process.exitCode = 6;
      if (values.json) { console.log(JSON.stringify({ ...plano, executado: false }, null, 2)); return; }
      if (plano.solicitacoes.length === 0) { console.log(`nenhuma solicitação aberta na versão ${de} de ${id} em ${serverUrl(server)}`); return; }
      imprimirPlano(plano);
      console.log(plano.problemas.length
        ? `\nNada foi enviado. Resolva os problemas acima antes de converter.`
        : `\n${dry ? '[dry-run] ' : ''}Nada foi enviado. Para converter: fluigctl process convert-requests ${id} --from ${de} --to ${para} --server ${nomeServidor} ${Array.isArray(selecao) ? `--requests ${selecao.join(',')}` : '--all  (ou --requests n,m para escolher)'}${values.map?.length ? values.map.map((m) => ` --map ${m}`).join('') : ''}`);
      return;
    }
    if (!values.json) imprimirPlano(plano);
    const resultados = await converter({ server, senha, prompt, chamar }, plano, (r) => { if (!values.json) console.log(r.convertida ? `  ${r.numero} convertida para a v${para} (conferido)` : `  ${r.numero} NÃO convertida: ${semControle(r.mensagem ?? '')}`); });
    const falhas = resultados.filter((r) => !r.convertida);
    const intocadas = plano.solicitacoes.map((s) => s.numero).filter((n) => !resultados.some((r: ResultadoDaConversao) => r.numero === n));
    if (values.json) console.log(JSON.stringify({ ...plano, executado: true, resultados, intocadas }, null, 2));
    if (falhas.length) throw new ErroFluigctl(`a conversão parou na solicitação ${falhas[0]!.numero}: ${resultados.length - 1} convertida(s), ${intocadas.length} não enviada(s)${intocadas.length ? ` (${intocadas.slice(0, 20).join(', ')})` : ''}`, 7);
    if (!values.json) console.log(`${resultados.length} solicitação(ões) convertida(s) para a versão ${para} de ${id}`);
    return;
  }

  if (sub === 'withdraw' || sub === 'delete-version') {
    const versao = inteiroPositivo(values.version, '--version');
    if (versao === undefined) throw new ErroFluigctl(`${sub} precisa de --version N (a versão, explícita: nada de "a mais nova")`, 2);
    const senha = resolvePassword(server);
    const o: OpcoesVersaoAdmin = { server, senha, prompt, chamar: chamarDe(server, senha) };
    if (sub === 'withdraw') {
      const r = await retirarVersao(o, id!, versao, dry);
      const abertas = r.abertas ? ` · ${r.abertas} solicitação(ões) aberta(s) nela` : '';
      if (dry) console.log(`[dry-run] a versão ${versao} de ${id} (${estado(r.antes)}) seria retirada do ar${abertas}. Nada foi enviado.`);
      else console.log(`versão ${versao} de ${id} retirada (conferido: agora ${estado(r.depois)}); em uso agora: ${r.emUsoDepois === undefined ? 'nenhuma — novas solicitações não abrem até liberar uma versão' : `v${r.emUsoDepois}`}${abertas}`);
      return;
    }
    const r = await apagarVersao(o, id!, versao, dry);
    if (dry) console.log(`[dry-run] a versão ${versao} de ${id} (${estado(r.antes)}) seria APAGADA. Nada foi enviado.`);
    else console.log(`versão ${versao} de ${id} apagada (conferido: saiu da lista de versões)`);
    return;
  }

  const senha = resolvePassword(server);

  if (sub === 'error-log') {
    const alvo = /^\d+$/.test(id!) ? Number(id) : id!;
    const r = await errosDoProcesso({ server, nome: nomeServidor, senha, alvo, completo: values.full, limite: inteiroPositivo(values.limit, '--limit') });
    if (values.json) { process.stdout.write(paraJson(r)); return; }
    if (r.linhas.length === 0) { console.log(typeof alvo === 'number' ? `a solicitação ${alvo} não tem erro registrado no motor de workflow` : `nenhum erro registrado no motor de workflow para ${id}`); return; }
    process.stdout.write(paraTexto(r));
    console.error(`${r.truncado ? `mais de ${r.linhas.length}` : r.linhas.length} erro(s) · o Fluig guarda só o último de cada solicitação${values.full ? '' : ' · --full traz o stack trace'}`);
    return;
  }

  const chamar = chamarDe(server, senha);
  if (sub === 'states') {
    const d = await definicaoDoProcesso(chamar, server, id!, inteiroPositivo(values.version, '--version'));
    if (values.json) { console.log(JSON.stringify(d, null, 2)); return; }
    imprimirDefinicao(d, nomeServidor);
    return;
  }

  // deadline
  const r = await calcularPrazo(chamar, { de: values.from, ate: values.to, duracao: values.duration, local: values.local, periodo: values.period });
  if (values.json) { console.log(JSON.stringify(r, null, 2)); return; }
  const e = r.enviado;
  if (r.modo === 'fim') console.log(`${r.data}  (fim: ${e.startDate} + ${prazoLegivel(e.seconds!) || '0'} de expediente)`);
  else if (r.modo === 'inicio') console.log(`${r.data}  (início: ${e.endDate} − ${prazoLegivel(e.seconds!) || '0'} de expediente)`);
  else {
    const d = r.duracao ?? {};
    console.log(`${prazoLegivel(d['totalInSeconds'] ?? 0) || '0'} de expediente entre ${e.startDate} e ${e.endDate}  (${d['totalInSeconds'] ?? '?'} s · ${d['totalInHours'] ?? '?'} h · ${d['totalInDays'] ?? '?'} dia(s))`);
  }
}
