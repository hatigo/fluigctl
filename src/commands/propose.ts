import { existsSync, readdirSync, statSync } from 'node:fs';
import { relative, resolve, sep, join } from 'node:path';
import { parseArgs } from 'node:util';

import { loadConfig, resolveServer } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { detectarAtor } from '../diario.js';
import { criarProposta, digitalDoItem, lerProposta, limparEspera, listarPropostas, MAX_MOTIVO, registrarEspera, type PedidoDeGrupo, type PedidoDePublicacao, type PedidoDeSolicitacao, type PedidoDeVersao, type Proposta } from '../propostas.js';
import { lerTarefa, marcarLida } from '../tarefas.js';
import { arquivoDaPolitica, gravarPolitica, lerPolitica } from '../politica.js';
import { itemDe } from '../web/mudancas.js';
import { emitirJson, saidaJson } from '../saida-json.js';
import { changedArtifacts, classificar, raizDoRepositorio, type Artefato } from './changed.js';

export const USO_PROPOSE = `  fluigctl propose push [<dataset|form|process|diagram|event|mechanism|widget|layout>] <caminho|processId>... --server <nome> [--desde <ref>] [--motivo "por quê"]
  fluigctl propose request move <número> --to <estado> --server <nome> [--from <estado>] [--comment C] [--motivo "por quê"]
  fluigctl propose request cancel <número> --comment <motivo> --server <nome> [--motivo "por quê"]
  fluigctl propose group add <grupo> --server <nome> [--description D] [--motivo "por quê"]
  fluigctl propose group add-member <grupo> <login> --server <nome> [--motivo "por quê"]
  fluigctl propose process release <processId> --server <nome> [--motivo "por quê"]
      em vez de escrever, deixa uma PROPOSTA para a pessoa aprovar na tela (fluigctl ui, aba Pendentes), que mostra o que muda, simula e, em
      produção, pede a senha digitada. É o caminho de um agente em produção (e em qualquer servidor, se a política for "todas"). Guarda uma impressão
      digital dos arquivos: se eles mudarem depois de propor, a aprovação é recusada e é preciso propor de novo. Sem o <tipo> no push, aceita vários
      caminhos de tipos diferentes na mesma proposta (executados na ordem de dependência) e também arquivos já commitados. Nada é enviado ao servidor
  fluigctl proposals [--todas] [--json] | show <id> | wait <id> [--timeout 600]
      as propostas (pendentes primeiro), uma em detalhe, ou espera a decisão da pessoa (sai com 0 se executada, 1 se recusada, falhou ou pediu ajuste; o texto do ajuste sai na tela). Rode o wait em segundo plano logo depois de propor: é assim que um pedido de ajuste da pessoa chega até você
  fluigctl policy [--aprovacao producao|todas|nenhuma] [--json]
      a política da pessoa para o que um agente faz sozinho. "producao" (padrão): em servidor de produção o agente só propõe e a pessoa
      aprova na tela com a senha digitada; nos outros escreve como sempre. "todas": o agente propõe em qualquer servidor. "nenhuma": sem
      proposta (em produção, só a recusa do portão). É um trilho para agentes que cooperam, não uma barreira`;

const TIPOS = ['dataset', 'form', 'process', 'diagram', 'event', 'mechanism', 'widget', 'layout'] as const;
type TipoPushProposta = (typeof TIPOS)[number];
const posix = (p: string): string => p.split(sep).join('/');

function inteiro(v: string | undefined, nome: string): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 2_147_483_647) throw new ErroFluigctl(`${nome} é um número inteiro positivo`, 2);
  return n;
}

function validarMotivo(v: string | undefined): string | undefined {
  if (v === undefined) return undefined;
  const limpo = v.trim();
  if (limpo.length > MAX_MOTIVO) throw new ErroFluigctl(`--motivo tem até ${MAX_MOTIVO} caracteres`, 2);
  return limpo || undefined;
}

function mostrar(p: Proposta): string {
  return [
    `Proposta ${p.id} · ${p.estado} · ${p.titulo}`,
    `  criada ${new Date(p.criadaEm).toLocaleString('pt-BR')} por ${p.ator} · servidor ${p.servidor}`,
    ...(p.motivo ? [`  motivo: ${p.motivo}`] : []),
    ...(p.resultado ? [`  ${p.estado === 'recusada' ? 'motivo' : p.estado === 'ajuste' ? 'ajuste pedido' : 'resultado'}: ${p.resultado}`] : []),
    ...(p.estado === 'ajuste' ? ['  próximo passo: a pessoa não recusou, pediu uma mudança. Ajuste os arquivos e proponha de novo (fluigctl propose ...), depois espere com fluigctl proposals wait <novo id>.'] : []),
  ].join('\n');
}

/** Resolve um alvo existente no disco mesmo quando já está commitado no git (sem mudanças no working tree). */
function artefatoDoDisco(raiz: string, tipo: TipoPushProposta | undefined, rel: string, base: string): Artefato | undefined {
  if (tipo === 'process') {
    const pasta = join(raiz, 'workflow', 'scripts');
    if (!existsSync(pasta)) return undefined;
    const candidatos = readdirSync(pasta).filter((n) => n.endsWith('.js')).map((n) => `workflow/scripts/${n}`);
    return classificar(raiz, candidatos, base).find((a) => a.tipo === 'process' && a.processId === rel);
  }
  const abs = join(raiz, rel);
  if (!existsSync(abs)) return undefined;
  const arquivos: string[] = [];
  if (statSync(abs).isDirectory()) {
    for (const n of readdirSync(abs).sort()) if (n !== '.metadata' && n !== 'node_modules' && !n.startsWith('.')) arquivos.push(`${rel}/${n}`);
  } else {
    arquivos.push(rel);
  }
  const achados = classificar(raiz, arquivos, base);
  return achados.find((a) => (!tipo || a.tipo === tipo) && (a.tipo === 'form' || a.tipo === 'widget' || a.tipo === 'layout' ? a.pasta === rel : 'arquivo' in a && a.arquivo === rel));
}

function proporPublicacao(argv: string[], cwd: string): Proposta {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { server: { type: 'string', short: 's' }, desde: { type: 'string' }, since: { type: 'string' }, motivo: { type: 'string' }, commitado: { type: 'boolean', default: false }, json: { type: 'boolean', default: false } } });
  const primeiro = positionals[0];
  const temTipoExplicito = primeiro !== undefined && (TIPOS as readonly string[]).includes(primeiro);
  // Sem o tipo explícito, aceita caminhos de vários tipos na mesma proposta (ex.: dataset + form + diagram).
  const tipo: TipoPushProposta | undefined = temTipoExplicito ? primeiro as TipoPushProposta : undefined;
  const alvos = temTipoExplicito ? positionals.slice(1) : positionals;
  if (alvos.length === 0 || !values.server) throw new ErroFluigctl(`uso: fluigctl propose push [<${TIPOS.join('|')}>] <caminho>... --server <nome> [--motivo "..."]`, 2);
  if (!temTipoExplicito && !alvos.every((a) => a.includes('/') || a.includes('\\') || existsSync(resolve(cwd, a)))) {
    throw new ErroFluigctl(`tipo desconhecido "${primeiro ?? ''}": use ${TIPOS.join(', ')} ou informe caminhos de artefatos do projeto`, 2);
  }
  if (values.desde !== undefined && values.since !== undefined && values.desde !== values.since) throw new ErroFluigctl('use só um entre --desde e --since', 2);
  const desde = values.desde ?? values.since;
  const motivo = validarMotivo(values.motivo);
  resolveServer(loadConfig(), values.server);
  const { raiz, artefatos } = changedArtifacts(cwd, desde);
  const itens: string[] = [], digitais: Record<string, string> = {};
  for (const alvo of alvos) {
    const rel = tipo === 'process' ? alvo : posix(relative(raiz, resolve(cwd, alvo))).replace(/\/+$/, '');
    let achado = artefatos.find((a) => (!tipo || a.tipo === tipo) && (a.tipo === 'process' ? a.processId === rel : a.tipo === 'form' || a.tipo === 'widget' || a.tipo === 'layout' ? a.pasta === rel : 'arquivo' in a && a.arquivo === rel));
    if (!achado && values.commitado) achado = artefatoDoDisco(raiz, tipo, rel, desde ?? 'HEAD');
    const item = achado ? itemDe(achado, values.server) : undefined;
    if (!item || !item.suportado) {
      const dica = artefatoDoDisco(raiz, tipo, rel, desde ?? 'HEAD') ? ' (já está commitado: passe --commitado ou --desde <ref> se quiser propor mesmo assim)' : '';
      throw new ErroFluigctl(`${alvo} não está entre as mudanças do git${desde ? ` desde ${desde}` : ' (sem commit)'}: só se propõe o que mudou${dica}. Confira com fluigctl changed`, 6);
    }
    if (!itens.includes(item.id)) {
      const digital = digitalDoItem(raiz, raiz, item.id);
      if (digital === 'ausente') throw new ErroFluigctl(`${alvo} não tem arquivos no disco para propor`, 6);
      itens.push(item.id);
      digitais[item.id] = digital;
    }
  }
  const pedido: PedidoDePublicacao = { itens, ...(desde ? { desde } : {}) };
  const titulo = tipo ? `Publicar ${tipo} ${alvos.join(', ')} em ${values.server}` : `Publicar ${alvos.join(', ')} em ${values.server}`;
  return criarProposta({ ator: detectarAtor(), projeto: raiz, servidor: values.server, tipo: 'publicar', titulo, ...(motivo ? { motivo } : {}), pedido, digitais });
}

function proporSolicitacao(argv: string[], cwd: string): Proposta {
  const acao = argv[0];
  if (acao !== 'move' && acao !== 'cancel') throw new ErroFluigctl('uso: fluigctl propose request move|cancel <número> ...', 2);
  const { values, positionals } = parseArgs({ args: argv.slice(1), allowPositionals: true, options: { server: { type: 'string', short: 's' }, to: { type: 'string' }, from: { type: 'string' }, comment: { type: 'string' }, motivo: { type: 'string' }, json: { type: 'boolean', default: false } } });
  const numero = inteiro(positionals[0], 'o número da solicitação');
  if (numero === undefined || positionals.length > 1 || !values.server) throw new ErroFluigctl(`uso: fluigctl propose request ${acao} <número> --server <nome> ...`, 2);
  resolveServer(loadConfig(), values.server);
  const comentario = values.comment?.trim();
  if (comentario && comentario.length > 500) throw new ErroFluigctl('--comment tem até 500 caracteres', 2);
  if (acao === 'cancel' && !comentario) throw new ErroFluigctl('cancelar exige --comment <motivo>: ele fica no histórico', 2);
  const para = inteiro(values.to, '--to');
  if (acao === 'move' && para === undefined) throw new ErroFluigctl('mover exige --to <estado>', 2);
  const de = inteiro(values.from, '--from');
  const motivo = validarMotivo(values.motivo);
  let projeto = cwd;
  try { projeto = raizDoRepositorio(cwd); } catch { /* fora de git: fica cwd */ }
  const pedido: PedidoDeSolicitacao = { acao: acao === 'move' ? 'mover' : 'cancelar', numero, ...(para === undefined ? {} : { para }), ...(de === undefined ? {} : { de }), ...(comentario ? { comentario } : {}) };
  return criarProposta({ ator: detectarAtor(), projeto, servidor: values.server, tipo: 'solicitacao', titulo: acao === 'move' ? `Mover a solicitação ${numero} para a etapa ${para} em ${values.server}` : `Cancelar a solicitação ${numero} em ${values.server}`, ...(motivo ? { motivo } : {}), pedido, digitais: {} });
}

function proporGrupo(argv: string[], cwd: string): Proposta {
  const acao = argv[0];
  if (acao !== 'add' && acao !== 'add-member') throw new ErroFluigctl('uso: fluigctl propose group add|add-member ...', 2);
  const { values, positionals } = parseArgs({ args: argv.slice(1), allowPositionals: true, options: { server: { type: 'string', short: 's' }, description: { type: 'string' }, motivo: { type: 'string' }, json: { type: 'boolean', default: false } } });
  const grupo = positionals[0];
  if (!grupo || !/^[\w.-]{1,40}$/.test(grupo) || !values.server) throw new ErroFluigctl(`uso: fluigctl propose group ${acao} <grupo>${acao === 'add-member' ? ' <login>' : ''} --server <nome>`, 2);
  resolveServer(loadConfig(), values.server);
  const motivo = validarMotivo(values.motivo);
  let projeto = cwd;
  try { projeto = raizDoRepositorio(cwd); } catch { /* fora de git */ }
  if (acao === 'add') {
    if (positionals.length > 1) throw new ErroFluigctl('uso: fluigctl propose group add <grupo> --server <nome> [--description D]', 2);
    const descricao = values.description?.trim();
    if (descricao && descricao.length > 200) throw new ErroFluigctl('--description tem até 200 caracteres', 2);
    const pedido: PedidoDeGrupo = { acao: 'criar', grupo, ...(descricao ? { descricao } : {}) };
    return criarProposta({ ator: detectarAtor(), projeto, servidor: values.server, tipo: 'grupo', titulo: `Criar o grupo ${grupo} em ${values.server}`, ...(motivo ? { motivo } : {}), pedido, digitais: {} });
  }
  const login = positionals[1]?.trim();
  if (!login || positionals.length > 2 || login.length > 120) throw new ErroFluigctl('uso: fluigctl propose group add-member <grupo> <login> --server <nome>', 2);
  const pedido: PedidoDeGrupo = { acao: 'adicionar-membro', grupo, login };
  return criarProposta({ ator: detectarAtor(), projeto, servidor: values.server, tipo: 'grupo', titulo: `Pôr ${login} no grupo ${grupo} em ${values.server}`, ...(motivo ? { motivo } : {}), pedido, digitais: {} });
}

function proporProcesso(argv: string[], cwd: string): Proposta {
  const acao = argv[0];
  if (acao !== 'release') throw new ErroFluigctl('uso: fluigctl propose process release <processId> --server <nome>', 2);
  const { values, positionals } = parseArgs({ args: argv.slice(1), allowPositionals: true, options: { server: { type: 'string', short: 's' }, motivo: { type: 'string' }, json: { type: 'boolean', default: false } } });
  const processId = positionals[0]?.trim();
  if (!processId || positionals.length > 1 || !values.server || !/^[\w.-]{1,100}$/.test(processId)) throw new ErroFluigctl('uso: fluigctl propose process release <processId> --server <nome>', 2);
  resolveServer(loadConfig(), values.server);
  const motivo = validarMotivo(values.motivo);
  let projeto = cwd;
  try { projeto = raizDoRepositorio(cwd); } catch { /* fora de git */ }
  const pedido: PedidoDeVersao = { acao: 'liberar', processId };
  return criarProposta({ ator: detectarAtor(), projeto, servidor: values.server, tipo: 'versao', titulo: `Liberar versão em edição de ${processId} em ${values.server}`, ...(motivo ? { motivo } : {}), pedido, digitais: {} });
}

export function proporViaArgs(argv: string[], cwd: string = process.cwd()): Proposta {
  if (argv[0] === 'push') return proporPublicacao(argv.slice(1), cwd);
  if (argv[0] === 'request') return proporSolicitacao(argv.slice(1), cwd);
  if (argv[0] === 'group') return proporGrupo(argv.slice(1), cwd);
  if (argv[0] === 'process') return proporProcesso(argv.slice(1), cwd);
  throw new ErroFluigctl(`uso: fluigctl propose push|request|group|process ...\n\n${USO_PROPOSE}`, 2);
}

export function comandoPropose(argv: string[], cwd: string = process.cwd()): void {
  const json = argv.includes('--json');
  const p = proporViaArgs(argv, cwd);
  if (json) { console.log(JSON.stringify(p, null, 2)); return; }
  console.log(`${mostrar(p)}\n\nQuem decide é a pessoa: fluigctl ui → Pendentes (mostra o que muda, simula e, em produção, pede a senha digitada).\nPara saber a decisão (e receber um pedido de ajuste na hora), deixe rodando em SEGUNDO PLANO: fluigctl proposals wait ${p.id} --timeout 3600\n(ele termina quando a pessoa aprova, recusa ou pede ajuste, e acorda você com o texto; sem isso, a mensagem só chega se a pessoa a levar até você). Para só olhar: fluigctl proposals show ${p.id}\nNada foi enviado ao servidor.`);
}

export async function comandoProposals(argv: string[], deps: { esperar?: (ms: number) => Promise<void> } = {}): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { todas: { type: 'boolean', default: false }, json: { type: 'boolean', default: false }, timeout: { type: 'string' } } });
  const [sub, id] = positionals;
  if (sub === 'show' || sub === 'wait') {
    if (!id || positionals.length > 2) throw new ErroFluigctl(`uso: fluigctl proposals ${sub} <id>`, 2);
    let p = lerProposta(id);
    if (!p) throw new ErroFluigctl(`não achei a proposta ${id}`, 3);
    if (sub === 'wait') {
      const limite = values.timeout === undefined ? 600 : Number(values.timeout);
      if (!Number.isInteger(limite) || limite < 1 || limite > 86_400) throw new ErroFluigctl('--timeout vai de 1 a 86400 segundos', 2);
      const espera = deps.esperar ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
      const fim = Date.now() + limite * 1000;
      // Enquanto espera, avisa que está vivo: a tela mostra que o pedido de ajuste chega na hora, e some sozinho se este processo morrer.
      try {
        while (p.estado === 'pendente' && Date.now() < fim) { registrarEspera(id); await espera(2000); p = lerProposta(id) ?? p; }
      } finally { limparEspera(id); }
      if (p.estado === 'pendente') throw new ErroFluigctl(`a proposta ${id} ainda está pendente depois de ${limite}s: a pessoa não decidiu`, 6);
    }
    // Ler o pedido de ajuste é recebê-lo: a mensagem que ele deixou na caixa de entrada passa a constar como lida.
    if (p.estado === 'ajuste' && p.tarefaDoAjuste && lerTarefa(p.tarefaDoAjuste)) { try { marcarLida(p.tarefaDoAjuste); } catch { /* só um aviso para a tela */ } }
    if (values.json) console.log(JSON.stringify(p, null, 2)); else console.log(mostrar(p));
    if (sub === 'wait' && p.estado !== 'executada') process.exitCode = 1;
    return;
  }
  if (sub !== undefined) throw new ErroFluigctl('uso: fluigctl proposals [--todas] | show <id> | wait <id>', 2);
  const todas = listarPropostas();
  const mostradas = values.todas ? todas : [...todas.filter((p) => p.estado === 'pendente'), ...todas.filter((p) => p.estado !== 'pendente').slice(0, 10)];
  if (values.json) { console.log(JSON.stringify(mostradas, null, 2)); return; }
  console.log(mostradas.length ? mostradas.map(mostrar).join('\n') : 'Nenhuma proposta.');
}

export function comandoPolicy(argv: string[]): void {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { aprovacao: { type: 'string' } } });
  if (positionals.length > 0) throw new ErroFluigctl('uso: fluigctl policy [--aprovacao producao|todas|nenhuma]', 2);
  if (values.aprovacao !== undefined) {
    if (values.aprovacao !== 'nenhuma' && values.aprovacao !== 'producao' && values.aprovacao !== 'todas') throw new ErroFluigctl('--aprovacao é producao, todas ou nenhuma', 2);
    gravarPolitica({ aprovacao: values.aprovacao });
  }
  const p = lerPolitica();
  if (saidaJson()) { emitirJson({ aprovacao: p.aprovacao, arquivo: arquivoDaPolitica() }); return; }
  const explica = { producao: 'um agente propõe em produção e escreve nos outros servidores', todas: 'um agente não escreve em nenhum servidor: propõe', nenhuma: 'sem proposta: em produção um agente só recebe a recusa do portão' }[p.aprovacao];
  console.log(`aprovacao: ${p.aprovacao} (${explica})\narquivo: ${arquivoDaPolitica()}`);
}
