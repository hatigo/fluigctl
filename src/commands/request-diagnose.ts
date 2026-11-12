import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { abrirLeitorDeLog, ErroLogFluig } from '../fluig/logs.js';
import { semControle } from '../saida-segura.js';
import { lerSolicitacao, type Movimento, type Solicitacao, type Tarefa } from './request.js';
import { versoesDoProcesso } from './process-versions.js';
import { redigirRat } from './request-rat.js';
import { arquivoDePrazos, lerArquivoDePrazos, prazosDe } from './prazos.js';

export const USO_DIAGNOSE = `  fluigctl request diagnose <número> --server <nome> [--log] [--json | --rat [--feito "o que você fez"]...]
      por que uma solicitação está parada, em português: onde ela está agora (quem tem a tarefa e há quanto tempo; service task esperando o
      job do servidor; pool que ninguém assumiu), as falhas das service tasks com a mensagem limpa e o número da tentativa, os laços de
      retentativa, e se ela está numa versão anterior do processo. Termina com os comandos que vale rodar, só leitura ou com --dry-run:
      o diagnóstico NUNCA mexe na solicitação. --log acrescenta as entradas do server.log que citam o número (precisa do dataset de log;
      em produção use o fluigctl logs, que pede a senha digitada). --rat escreve só a descrição do que foi feito, na estrutura do RAT
      da Strategi e em linguagem do cliente (sem código, tabela ou erro técnico); o que o diagnóstico não sabe fica como [confirmar: ...]
      e --feito (repetível) acrescenta, nas suas palavras, o que você executou. O texto nunca diz que algo foi corrigido`;

export type TipoDePosicao = 'pessoa' | 'pool' | 'automatica' | 'sem-tarefa';
export interface PosicaoAtual { sequencia: number; estado: number; nomeEstado: string; thread: number; desdeMs?: number; responsavel: string; tipo: TipoDePosicao; detalhe: string }
export interface Falha { sequencia: number; estado: number; nomeEstado: string; tentativa?: number; mensagem: string; quandoMs?: number }
export interface Diagnostico {
  id: number; processId: string; versao: number; versaoEmUso?: number;
  situacao: 'aberta' | 'cancelada' | 'finalizada' | 'desconhecida';
  resumo: string;
  encerramento?: { por: string; motivo: string };
  posicoes: PosicaoAtual[];
  falhas: Falha[];
  voltas: Array<{ estado: string; vezes: number }>;
  alertas: string[];
  sugestoes: string[];
}

/** O job do servidor roda a service task em segundos (uns 20 s medidos); passou disso com folga, algo parou. */
export const LIMITE_AUTOMATICA_MS = 10 * 60_000;
/** Tarefa humana ou de pool parada há mais que isto ganha um aviso (só informa: pode ser normal). */
export const LIMITE_HUMANA_MS = 3 * 86_400_000;
const FALHA = /^Atividade de serviço executada com falha:\s*(?:Tentativa:\s*(\d+)\s*-\s*)?([\s\S]*)$/;
const CANCELADA = /^Processo cancelado por:\s*([\s\S]*)$/;

const ENTIDADES: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
/** A mensagem de falha como a pessoa lê: sem as marcas HTML do `formatMessage`, sem o "Erro java.lang.Exception:" e sem o "- Tempo ..." do fim. */
export function limparMensagem(bruta: string): string {
  return bruta
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:lt|gt|amp|quot|nbsp|#39);/g, (e) => ENTIDADES[e] ?? e)
    .replace(/^\s*Erro\s+(?:[\w.$]+Exception|[\w.$]*Error):\s*/i, '')
    .replace(/\s+-\s+Tempo\b[\s\S]*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function duracao(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s} s`;
  const min = Math.round(s / 60);
  if (min < 90) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h ${min % 60} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

/** A mensagem no resumo, de uma linha só: o texto inteiro fica na seção das falhas. */
const curta = (t: string, max = 160): string => (t.length > max ? `${t.slice(0, max - 1)}…` : t);
const tarefaAberta = (m: Movimento): Tarefa | undefined => m.tarefas.find((t) => t.status === 0);
const nomeDe = (m: Pick<Movimento, 'nomeEstado' | 'estado'>): string => m.nomeEstado || `estado ${m.estado}`;

export function diagnosticar(s: Solicitacao, agora: number, opc: { servidor: string; versaoEmUso?: number; prazos?: { automaticaMs: number; humanaMs: number } }): Diagnostico {
  const limiteAuto = opc.prazos?.automaticaMs ?? LIMITE_AUTOMATICA_MS, limiteHumano = opc.prazos?.humanaMs ?? LIMITE_HUMANA_MS;
  const situacao = s.status === 0 ? 'aberta' : s.status === 1 ? 'cancelada' : s.status === 2 ? 'finalizada' : 'desconhecida';
  const d: Diagnostico = { id: s.id, processId: s.processId, versao: s.versao, ...(opc.versaoEmUso === undefined ? {} : { versaoEmUso: opc.versaoEmUso }), situacao, resumo: '', posicoes: [], falhas: [], voltas: [], alertas: [], sugestoes: [] };

  // Falhas das service tasks, da mais nova para a mais antiga.
  for (const m of s.movimentos) for (const t of m.tarefas) {
    const f = FALHA.exec(t.observacao.trim());
    if (f) d.falhas.push({ sequencia: m.sequencia, estado: m.estado, nomeEstado: nomeDe(m), ...(f[1] ? { tentativa: Number(f[1]) } : {}), mensagem: limparMensagem(f[2] ?? ''), ...(m.quandoMs === undefined ? {} : { quandoMs: m.quandoMs }) });
  }
  d.falhas.sort((a, b) => b.sequencia - a.sequencia);

  // Estados por onde passou três vezes ou mais: o laço de retentativa do padrão de recuperação, ou um laço de aprovação.
  const vezes = new Map<string, number>();
  for (const m of s.movimentos) vezes.set(nomeDe(m), (vezes.get(nomeDe(m)) ?? 0) + 1);
  d.voltas = [...vezes].filter(([, n]) => n >= 3).map(([estado, n]) => ({ estado, vezes: n })).sort((a, b) => b.vezes - a.vezes).slice(0, 5);

  if (opc.versaoEmUso !== undefined && s.versao < opc.versaoEmUso && situacao === 'aberta') {
    d.alertas.push(`está na versão v${s.versao} do processo e a que roda hoje é a v${opc.versaoEmUso}: o que foi corrigido depois não vale para ela. O fluigctl não converte versão; use a conversão da tela do Fluig`);
    d.sugestoes.push(`fluigctl process open-requests ${s.processId} --server ${opc.servidor}   # quantas outras estão em versão anterior`);
  }

  if (situacao === 'cancelada') {
    for (const m of [...s.movimentos].reverse()) for (const t of m.tarefas) {
      const c = CANCELADA.exec(t.observacao.trim());
      if (c) {
        const [por, ...resto] = (c[1] ?? '').split(' - ');
        d.encerramento = { por: por!.trim(), motivo: resto.join(' - ').trim() };
        d.resumo = `cancelada${d.encerramento.por ? ` por ${d.encerramento.por}` : ''}${d.encerramento.motivo ? `: ${d.encerramento.motivo}` : ''}${m.quandoMs ? `, há ${duracao(agora - m.quandoMs)}` : ''}. Não há o que destravar`;
        return d;
      }
    }
    d.resumo = 'cancelada. Não há o que destravar';
    return d;
  }
  if (situacao === 'finalizada') {
    const ultimo = s.movimentos.at(-1);
    d.resumo = `finalizada${ultimo ? ` em "${nomeDe(ultimo)}"` : ''}${ultimo?.quandoMs ? `, há ${duracao(agora - ultimo.quandoMs)}` : ''}. Não há o que destravar`;
    return d;
  }
  if (situacao === 'desconhecida') { d.resumo = `status ${s.status}, que o fluigctl não conhece`; return d; }

  // Aberta: onde está agora.
  for (const m of s.movimentos.filter((x) => x.ativo)) {
    const t = tarefaAberta(m);
    const desdeMs = t?.desdeMs ?? m.quandoMs;
    const idade = desdeMs === undefined ? undefined : agora - desdeMs;
    const base = { sequencia: m.sequencia, estado: m.estado, nomeEstado: nomeDe(m), thread: m.thread, ...(desdeMs === undefined ? {} : { desdeMs }) };
    if (!t) { d.posicoes.push({ ...base, responsavel: '', tipo: 'sem-tarefa', detalhe: 'sem tarefa aberta neste movimento (passagem entre estados)' }); continue; }
    const tentativasAqui = d.falhas.filter((f) => f.estado === m.estado).length;
    if (t.responsavel === 'System:Auto') {
      d.posicoes.push({ ...base, responsavel: t.responsavel, tipo: 'automatica', detalhe: `service task automática${tentativasAqui ? `, que já falhou ${tentativasAqui} vez(es)` : ''}${idade !== undefined && idade <= LIMITE_AUTOMATICA_MS ? ': deve estar executando ou na fila do job' : ': esperando o job do servidor'}` });
      if (idade !== undefined && idade > limiteAuto) d.alertas.push(`parada na service task "${nomeDe(m)}" há ${duracao(idade)}: o job do servidor a executa em segundos, então algo parou (o job, o serviço que ela chama, ou o servidor). Veja o log e o estado do que ela integra`);
    } else if (t.responsavel.startsWith('Pool:')) {
      const [, tipoPool, nomePool] = t.responsavel.split(':');
      d.posicoes.push({ ...base, responsavel: t.responsavel, tipo: 'pool', detalhe: `no pool ${tipoPool === 'Role' ? 'do papel' : 'do grupo'} "${nomePool}": ninguém assumiu a tarefa` });
      if (idade !== undefined && idade > limiteHumano) d.alertas.push(`a tarefa "${nomeDe(m)}" espera alguém do pool "${nomePool}" assumir há ${duracao(idade)}`);
    } else {
      d.posicoes.push({ ...base, responsavel: t.responsavel, tipo: 'pessoa', detalhe: `com ${t.responsavel}` });
      if (idade !== undefined && idade > limiteHumano) d.alertas.push(`a tarefa "${nomeDe(m)}" está com ${t.responsavel} há ${duracao(idade)}`);
    }
  }

  // O padrão de recuperação: a service task falhou, o fluxo foi para a tarefa de tratamento de erro e volta para ela para retentar.
  const falhaRecente = d.falhas[0];
  const atual = d.posicoes.find((p) => p.tipo !== 'automatica' && p.tipo !== 'sem-tarefa' && falhaRecente && p.sequencia > falhaRecente.sequencia && p.estado !== falhaRecente.estado);
  const resumos: string[] = [];
  for (const p of d.posicoes) {
    const h = p.desdeMs === undefined ? '' : ` há ${duracao(agora - p.desdeMs)}`;
    if (p === atual && falhaRecente) resumos.push(`na tarefa de tratamento "${p.nomeEstado}"${h}, depois da falha da service task "${falhaRecente.nomeEstado}"${falhaRecente.tentativa ? ` (tentativa ${falhaRecente.tentativa})` : ''}: ${curta(falhaRecente.mensagem) || 'sem mensagem'}`);
    else if (p.tipo === 'automatica') resumos.push(`na service task "${p.nomeEstado}"${h}${p.detalhe.includes('esperando o job') ? ', esperando o job do servidor' : ''}`);
    else if (p.tipo === 'pool') resumos.push(`em "${p.nomeEstado}"${h}, no pool sem ninguém que tenha assumido`);
    else if (p.tipo === 'pessoa') resumos.push(`em "${p.nomeEstado}"${h}, com ${p.responsavel}`);
    else resumos.push(`em "${p.nomeEstado}"${h}`);
  }
  d.resumo = resumos.length ? `aberta, ${resumos.join('; ')}` : 'aberta, sem movimento ativo (estado estranho: confira com request show)';
  if (atual && falhaRecente) {
    d.sugestoes.push(`fluigctl request move ${s.id} --to ${falhaRecente.estado} --server ${opc.servidor} --dry-run   # volta à service task "${falhaRecente.nomeEstado}" para retentar; só depois de corrigir a causa acima`);
  }
  if (d.posicoes.some((p) => p.tipo === 'automatica') && d.alertas.some((a) => a.startsWith('parada na service task'))) {
    d.sugestoes.push(`fluigctl logs --server ${opc.servidor} --grep ${s.id} --since 1h   # o que o servidor registrou sobre ela`);
  }
  if (d.posicoes.some((p) => p.tipo === 'pool')) d.sugestoes.push('alguém do pool precisa assumir a tarefa (pela tela do Fluig); o request move do fluigctl assume antes de movimentar');
  d.sugestoes.push(`fluigctl request show ${s.id} --server ${opc.servidor} --form   # o histórico inteiro e os campos do formulário`);
  return d;
}

export function formatarDiagnostico(d: Diagnostico, agora: number, logs?: { entradas: string[] } | { aviso: string }): string {
  const l: string[] = [`solicitação ${d.id}  ${semControle(d.processId)} v${d.versao}${d.versaoEmUso !== undefined ? ` (em uso: v${d.versaoEmUso})` : ''}`, '', `RESUMO  ${semControle(d.resumo)}`];
  if (d.posicoes.length) {
    l.push('', 'ONDE ESTÁ');
    for (const p of d.posicoes) l.push(`  ${p.nomeEstado} (movimento ${p.sequencia}, thread ${p.thread})${p.desdeMs === undefined ? '' : `, há ${duracao(agora - p.desdeMs)}`}: ${semControle(p.detalhe)}`);
  }
  if (d.falhas.length) {
    l.push('', `FALHAS DE SERVICE TASK (${d.falhas.length}${d.falhas.length > 5 ? ', as 5 mais recentes' : ''})`);
    for (const f of d.falhas.slice(0, 5)) l.push(`  ${f.nomeEstado} (movimento ${f.sequencia})${f.tentativa ? `, tentativa ${f.tentativa}` : ''}${f.quandoMs ? `, há ${duracao(agora - f.quandoMs)}` : ''}: ${semControle(f.mensagem) || '(sem mensagem)'}`);
  }
  if (d.voltas.length) l.push('', 'PASSOU MAIS DE DUAS VEZES POR', ...d.voltas.map((v) => `  ${semControle(v.estado)}: ${v.vezes} vezes`));
  if (d.alertas.length) l.push('', 'ATENÇÃO', ...d.alertas.map((a) => `  ${semControle(a)}`));
  if (logs) {
    l.push('', 'LOG DO SERVIDOR (entradas que citam o número)');
    if ('aviso' in logs) l.push(`  ${semControle(logs.aviso)}`);
    else if (!logs.entradas.length) l.push('  nenhuma entrada no período');
    else for (const e of logs.entradas) l.push(...semControle(e.slice(0, 400), true).split('\n').slice(0, 3).map((x, i) => `  ${i ? '    ' : ''}${x}`));
  }
  if (d.sugestoes.length) l.push('', 'O QUE VALE RODAR (nada disto foi executado)', ...d.sugestoes.map((x) => `  ${x}`));
  return l.join('\n');
}

export async function comandoDiagnose(argv: string[], deps: { prazos?: string; ler?: typeof lerSolicitacao; agora?: () => number; versaoEmUso?: (processId: string) => Promise<number | undefined>; logs?: (p: { desdeMin: number; grep: string }) => Promise<{ entradas: string[] } | { aviso: string }> } = {}): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { server: { type: 'string', short: 's' }, log: { type: 'boolean', default: false }, json: { type: 'boolean', default: false }, rat: { type: 'boolean', default: false }, feito: { type: 'string', multiple: true } } });
  if (values.rat && values.json) throw new ErroFluigctl('use só um entre --json e --rat', 2);
  if (values.feito?.length && !values.rat) throw new ErroFluigctl('--feito vale só com --rat', 2);
  const numero = positionals[0];
  if (!numero || positionals.length !== 1 || !values.server || !/^\d+$/.test(numero)) throw new ErroFluigctl(`uso: fluigctl request diagnose <número> --server <nome> [--log] [--json]\n\n${USO_DIAGNOSE}`, 2);
  const server = resolveServer(loadConfig(), values.server);
  if (values.log && server.prod && !deps.logs) throw new ErroFluigctl(`--log não lê o log de produção (cada leitura pede a senha digitada): use fluigctl logs --server ${values.server} --grep ${numero}`, 5);
  const senha = resolvePassword(server);
  const opcoes = { server, senha, prompt: async () => '' };
  const s = await (deps.ler ?? lerSolicitacao)(opcoes, Number(numero));
  const agora = (deps.agora ?? Date.now)();
  const emUso = await (deps.versaoEmUso ?? (async (id) => { try { return (await versoesDoProcesso(opcoes, id)).find((v) => v.emUso)?.versao; } catch { return undefined; } }))(s.processId);
  const d = diagnosticar(s, agora, { servidor: values.server, ...(emUso === undefined ? {} : { versaoEmUso: emUso }), prazos: prazosDe(lerArquivoDePrazos(deps.prazos ?? arquivoDePrazos()), values.server, s.processId) });
  let logs: { entradas: string[] } | { aviso: string } | undefined;
  if (values.log) {
    const maisAntigo = Math.min(...[...d.posicoes.map((p) => p.desdeMs), ...d.falhas.map((f) => f.quandoMs)].filter((x): x is number => typeof x === 'number'), agora);
    const desdeMin = Math.min(Math.max(Math.ceil((agora - maisAntigo) / 60_000) + 5, 10), 1440);
    logs = await (deps.logs ?? (async (p) => {
      try { return { entradas: (await abrirLeitorDeLog({ server, nome: values.server!, senha }).ler({ grep: p.grep, desdeMin: p.desdeMin, linhas: 15 })).entradas }; }
      catch (erro) { if (erro instanceof ErroLogFluig && erro.codigo === 3) return { aviso: `o dataset de log não está instalado em ${serverUrl(server)}: fluigctl logs install --server ${values.server}` }; throw erro; }
    }))({ desdeMin, grep: numero });
  }
  if (values.json) { console.log(JSON.stringify({ ...d, ...(logs ? { log: logs } : {}) }, null, 2)); return; }
  if (values.rat) { console.log(redigirRat(d, agora, { feito: values.feito ?? [], logConsultado: !!logs && 'entradas' in logs })); return; }
  console.log(formatarDiagnostico(d, agora, logs));
}
