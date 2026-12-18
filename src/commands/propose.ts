import { existsSync, readdirSync, statSync } from 'node:fs';
import { relative, resolve, sep, join } from 'node:path';
import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { detectarAtor } from '../diario.js';
import { promptPassword } from '../prompt.js';
import { comoPublicar, criarProposta, descreverOpcoes, digitalDoItem, lerProposta, limparEspera, listarPropostas, MAX_MOTIVO, registrarEspera, validarOpcoesDePublicacao, type OpcoesDePublicacao, type PedidoDeCopiaDeRegistros, type PedidoDeGrupo, type PedidoDeJob, type PedidoDeMoveEmLote, type PedidoDePublicacao, type PedidoDeSolicitacao, type PedidoDeVersao, type Proposta, validarItensDeMove, type ItemDeMove } from '../propostas.js';
import { lerTarefa, marcarLida } from '../tarefas.js';
import { itemDe } from '../web/mudancas.js';
import { changedArtifacts, classificar, raizDoRepositorio, type Artefato } from './changed.js';
import { digitalDaCopia, lerParaCopia, type OpcoesDe } from './form-records-copy.js';
import { resolverFormulario } from './form-records.js';
import { conferirCron } from './job.js';

export const USO_PROPOSE = `  fluigctl propose push [<dataset|form|process|diagram|event|mechanism|widget|layout>] <caminho|processId>... --server <nome> [--desde <ref>] [--motivo "por quê"]
      [opções do artefato, as mesmas do push direto, guardadas na proposta e executadas como estão:]
        form novo:       --create [--parent-id N] [--dataset-name ds] [--persistence-type list|form --sem-tabela] [--description nome]
        form existente:  [--document-id N] [--keep-version | --new-version]   (sem elas, a simulação decide: campo novo = versão nova)
        dataset:         [--create] [--description D]
        mechanism:       [--create] [--name N] [--description D]
        diagram:         [--create]   (processo novo; o formulário é procurado pelo nome no servidor)
      com vários caminhos, cada opção vale para o caminho que vem antes dela: propose push datasets/dsX.js --create --description X
      forms/formX --create --parent-id 1297906 workflow/diagrams/P.process --create --server prod (executa na ordem dataset, form, diagram)
  fluigctl propose request move <número> --to <estado> --server <nome> [--from <estado>] [--as-manager] [--comment C] [--motivo "por quê"]
  fluigctl propose request move-batch <item>... --server <nome> [--from <estado> --to <estado>] [--process <processId>] [--comment C] [--motivo "por quê"]
      várias solicitações numa aprovação só. item: <número>:<de>:<para>, <processo>/<número>:<de>:<para>, ou <número> sozinho com
      --from e --to (vírgula separa vários: 101,102,103). Cada uma pode ter etapas e processo diferentes. A simulação do fluig_approve
      lista todas (processo, etapa atual -> destino, responsável) e marca a que não vai mover (saiu da etapa de origem, fechou, é de outro
      processo) e a que está com uma pessoa em vez do pool. Aprovada, move uma por vez como o request move (assume o pool, confere a
      etapa nova); uma falha não para as outras e o resultado diz item por item. Até 200 por proposta
  fluigctl propose request cancel <número> --comment <motivo> --server <nome> [--motivo "por quê"]
  fluigctl propose request fire-job <número> --server <nome> [--from <estado>] [--motivo "por quê"]
  fluigctl propose group add <grupo> --server <nome> [--description D] [--motivo "por quê"]
  fluigctl propose group add-member <grupo> <login> --server <nome> [--motivo "por quê"]
  fluigctl propose process release <processId> --server <nome> [--motivo "por quê"]
  fluigctl propose job add --dataset <id> --cron "<expressão Quartz>" --server <nome> [--description D] [--motivo "por quê"]
      agenda a sincronização do dataset (jobType 23). A simulação do fluig_approve mostra o que o job add --dry-run mostra e avisa
      se o dataset já tem job de sincronização (outro duplica) ou está com "Sincronizar com o servidor" desligado
  fluigctl propose job delete <jobId> | --dataset <id> --server <nome> [--motivo "por quê"]
      apaga o job pelo id exato ou o único job de sincronização do dataset; a simulação mostra qual job sairia
  fluigctl propose form records copy --from <servidor> --from-form <id|nome> --to <destino> --to-form <id|nome> [--where campo=valor]...
                              [--key campo] [--motivo "por quê"]   (--server <destino> vale como --to)
      lê AGORA os registros da origem (com as linhas pai-filho, sem campos de sistema) e os guarda na proposta com uma impressão
      digital: o que a pessoa aprova é o que vai ser criado no destino, mesmo que a origem mude. A simulação do fluig_approve confere
      os campos no destino e lista os que seriam pulados pela --key (já existem); aprovada, cria e confere relendo cada registro
      em vez de escrever, deixa uma PROPOSTA para a pessoa decidir. Quem leva a proposta até ela é a ferramenta fluig_approve do MCP do
      fluigctl: simula, mostra o resultado num diálogo do cliente (Claude Code, T3 Code) e só executa se a pessoa aprovar (um cartão
      Aprovar/Recusar; para pedir ajuste, ela recusa e fala com o agente no chat). É o caminho de um agente em produção (nos outros
      servidores ele escreve normalmente). Guarda uma impressão
      digital dos arquivos: se eles mudarem depois de propor, a aprovação é recusada e é preciso propor de novo. Sem o <tipo> no push, aceita vários
      caminhos de tipos diferentes na mesma proposta (executados na ordem de dependência) e também arquivos já commitados. Nada é enviado ao servidor
  fluigctl proposals [--todas] [--json] | show <id> | wait <id> [--timeout 600]
      as propostas (pendentes primeiro), uma em detalhe, ou espera a decisão da pessoa (sai com 0 se executada, 1 se recusada ou falhou; o motivo sai na tela). Use o wait para acompanhar a decisão de outro processo`;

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
    ...comoPublicar(p).map((c) => `  como: ${c}`),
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

/** As flags do `push` direto que a proposta guarda por artefato (criação e versão). Cada uma vale para o caminho que vem antes dela. */
const FLAGS_DO_ITEM = {
  create: { type: 'boolean' },
  'parent-id': { type: 'string' },
  'dataset-name': { type: 'string' },
  'persistence-type': { type: 'string' },
  'sem-tabela': { type: 'boolean' },
  'document-id': { type: 'string' },
  'keep-version': { type: 'boolean' },
  'new-version': { type: 'boolean' },
  description: { type: 'string' },
  name: { type: 'string' },
} as const;
type FlagDoItem = keyof typeof FLAGS_DO_ITEM;
const ehFlagDoItem = (n: string): n is FlagDoItem => Object.hasOwn(FLAGS_DO_ITEM, n);

/** As flags de um artefato viram as opções guardadas na proposta (validadas depois, com o tipo do item). */
function opcoesDasFlags(flags: Partial<Record<FlagDoItem, string | boolean>>, alvo: string): Record<string, unknown> | undefined {
  if (Object.keys(flags).length === 0) return undefined;
  if (flags['keep-version'] && flags['new-version']) throw new ErroFluigctl(`${alvo}: não dá para pedir --keep-version e --new-version ao mesmo tempo`, 2);
  const numero = (v: string | boolean | undefined, nome: string): number | undefined => (v === undefined ? undefined : inteiro(String(v), nome));
  const o: Record<string, unknown> = {
    criar: flags.create,
    pastaPai: numero(flags['parent-id'], '--parent-id'),
    nomeDataset: flags['dataset-name'],
    persistencia: flags['persistence-type'],
    semTabela: flags['sem-tabela'],
    documentId: numero(flags['document-id'], '--document-id'),
    versao: flags['keep-version'] ? 'manter' : flags['new-version'] ? 'nova' : undefined,
    descricao: flags.description,
    nome: flags.name,
  };
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

function proporPublicacao(argv: string[], cwd: string): Proposta {
  const { values, positionals, tokens } = parseArgs({ args: argv, allowPositionals: true, tokens: true, options: { server: { type: 'string', short: 's' }, desde: { type: 'string' }, since: { type: 'string' }, motivo: { type: 'string' }, commitado: { type: 'boolean', default: false }, json: { type: 'boolean', default: false }, ...FLAGS_DO_ITEM } });
  const primeiro = positionals[0];
  const temTipoExplicito = primeiro !== undefined && (TIPOS as readonly string[]).includes(primeiro);
  // Sem o tipo explícito, aceita caminhos de vários tipos na mesma proposta (ex.: dataset + form + diagram).
  const tipo: TipoPushProposta | undefined = temTipoExplicito ? primeiro as TipoPushProposta : undefined;
  const alvos = temTipoExplicito ? positionals.slice(1) : positionals;
  if (alvos.length === 0 || !values.server) throw new ErroFluigctl(`uso: fluigctl propose push [<${TIPOS.join('|')}>] <caminho>... --server <nome> [--motivo "..."]`, 2);
  if (!temTipoExplicito && !alvos.every((a) => a.includes('/') || a.includes('\\') || existsSync(resolve(cwd, a)))) {
    throw new ErroFluigctl(`tipo desconhecido "${primeiro ?? ''}": use ${TIPOS.join(', ')} ou informe caminhos de artefatos do projeto`, 2);
  }
  // Flags de criação/versão: com um caminho só, valem para ele; com vários, cada uma vale para o caminho que vem antes dela.
  const flagsPorAlvo: Array<Partial<Record<FlagDoItem, string | boolean>>> = alvos.map(() => ({}));
  // O índice do caminho em `alvos` que veio por último (o tipo explícito, se houver, é a primeira posicional e não conta).
  let atual = temTipoExplicito ? -2 : -1;
  for (const tk of tokens) {
    if (tk.kind === 'positional') { atual++; continue; }
    if (tk.kind !== 'option' || !ehFlagDoItem(tk.name)) continue;
    const dono = alvos.length === 1 ? 0 : atual;
    if (dono < 0) throw new ErroFluigctl(`--${tk.name} veio antes de qualquer caminho: com vários caminhos, cada flag de criação ou versão vai logo depois do caminho a que se refere`, 2);
    const flags = flagsPorAlvo[dono]!;
    if (flags[tk.name] !== undefined && flags[tk.name] !== (tk.value ?? true)) throw new ErroFluigctl(`--${tk.name} repetido com valores diferentes para ${alvos[dono]}`, 2);
    flags[tk.name] = tk.value ?? true;
  }
  if (values.desde !== undefined && values.since !== undefined && values.desde !== values.since) throw new ErroFluigctl('use só um entre --desde e --since', 2);
  const desde = values.desde ?? values.since;
  const motivo = validarMotivo(values.motivo);
  resolveServer(loadConfig(), values.server);
  const { raiz, artefatos } = changedArtifacts(cwd, desde);
  const itens: string[] = [], digitais: Record<string, string> = {};
  const opcoes: Record<string, OpcoesDePublicacao> = {};
  for (const [i, alvo] of alvos.entries()) {
    const rel = tipo === 'process' ? alvo : posix(relative(raiz, resolve(cwd, alvo))).replace(/\/+$/, '');
    let achado = artefatos.find((a) => (!tipo || a.tipo === tipo) && (a.tipo === 'process' ? a.processId === rel : a.tipo === 'form' || a.tipo === 'widget' || a.tipo === 'layout' ? a.pasta === rel : 'arquivo' in a && a.arquivo === rel));
    if (!achado && values.commitado) achado = artefatoDoDisco(raiz, tipo, rel, desde ?? 'HEAD');
    const item = achado ? itemDe(achado, values.server) : undefined;
    if (!item || !item.suportado) {
      const dica = artefatoDoDisco(raiz, tipo, rel, desde ?? 'HEAD') ? ' (já está commitado: passe --commitado ou --desde <ref> se quiser propor mesmo assim)' : '';
      throw new ErroFluigctl(`${alvo} não está entre as mudanças do git${desde ? ` desde ${desde}` : ' (sem commit)'}: só se propõe o que mudou${dica}. Confira com fluigctl changed`, 6);
    }
    const brutas = opcoesDasFlags(flagsPorAlvo[i]!, alvo);
    if (brutas) {
      const validas = validarOpcoesDePublicacao(item.id, brutas);
      if (opcoes[item.id] && JSON.stringify(opcoes[item.id]) !== JSON.stringify(validas)) throw new ErroFluigctl(`${alvo} aparece duas vezes com opções diferentes`, 2);
      if (Object.keys(validas).length) opcoes[item.id] = validas;
    }
    if (!itens.includes(item.id)) {
      const digital = digitalDoItem(raiz, raiz, item.id);
      if (digital === 'ausente') throw new ErroFluigctl(`${alvo} não tem arquivos no disco para propor`, 6);
      itens.push(item.id);
      digitais[item.id] = digital;
    }
  }
  const pedido: PedidoDePublicacao = { itens, ...(desde ? { desde } : {}), ...(Object.keys(opcoes).length ? { opcoes } : {}) };
  const unica = itens.length === 1 ? descreverOpcoes(itens[0]!, opcoes[itens[0]!]) : undefined;
  const titulo = unica ? `${unica} em ${values.server}` : tipo ? `Publicar ${tipo} ${alvos.join(', ')} em ${values.server}` : `Publicar ${alvos.join(', ')} em ${values.server}`;
  return criarProposta({ ator: detectarAtor(), projeto: raiz, servidor: values.server, tipo: 'publicar', titulo, ...(motivo ? { motivo } : {}), pedido, digitais });
}

const USO_MOVE_BATCH = 'uso: fluigctl propose request move-batch <item>... --server <nome> [--from <estado> --to <estado>] [--process <processId>] [--comment C] [--motivo "por quê"]\n' +
  '  item: <número>:<de>:<para> (ou <processo>/<número>:<de>:<para>); <número> sozinho usa --from e --to; vírgula separa vários num argumento';

/**
 * Os itens do `move-batch`: `10234:78:48`, `cadastro-fornecedor/10234:78:48` ou `10234` (com --from/--to). Aceita `10234:78->48` entre aspas
 * (sem aspas o shell trata o `>` como redirecionamento). --process vale para os itens que não dizem o processo.
 */
function itensDoMoveBatch(argumentos: string[], de: number | undefined, para: number | undefined, processo: string | undefined): ItemDeMove[] {
  const itens: unknown[] = [];
  for (const texto of argumentos.flatMap((a) => a.split(',')).map((x) => x.trim()).filter(Boolean)) {
    const m = /^(?:([\w.-]{1,100})\/)?(\d+)(?::(\d+)(?::|->)(\d+))?$/.exec(texto);
    if (!m) throw new ErroFluigctl(`item "${texto}" do lote: use <número>:<de>:<para>, <processo>/<número>:<de>:<para> ou só <número> com --from e --to`, 2);
    const itemDe = m[3] === undefined ? de : Number(m[3]), itemPara = m[4] === undefined ? para : Number(m[4]);
    if (itemDe === undefined || itemPara === undefined) throw new ErroFluigctl(`item "${texto}" do lote: sem etapa de origem e destino; use ${texto}:<de>:<para> ou passe --from e --to`, 2);
    const proc = m[1] ?? processo;
    itens.push({ numero: Number(m[2]), de: itemDe, para: itemPara, ...(proc ? { processo: proc } : {}) });
  }
  return validarItensDeMove(itens);
}

function proporMoveEmLote(argv: string[], cwd: string): Proposta {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { server: { type: 'string', short: 's' }, to: { type: 'string' }, from: { type: 'string' }, process: { type: 'string' }, comment: { type: 'string' }, motivo: { type: 'string' }, json: { type: 'boolean', default: false } } });
  if (!values.server || positionals.length === 0) throw new ErroFluigctl(USO_MOVE_BATCH, 2);
  resolveServer(loadConfig(), values.server);
  if (values.process !== undefined && !/^[\w.-]{1,100}$/.test(values.process)) throw new ErroFluigctl('--process: id de processo inválido', 2);
  const itens = itensDoMoveBatch(positionals, inteiro(values.from, '--from'), inteiro(values.to, '--to'), values.process);
  const comentario = values.comment?.trim();
  if (comentario && comentario.length > 500) throw new ErroFluigctl('--comment tem até 500 caracteres', 2);
  const motivo = validarMotivo(values.motivo);
  let projeto = cwd;
  try { projeto = raizDoRepositorio(cwd); } catch { /* fora de git: fica cwd */ }
  const pedido: PedidoDeMoveEmLote = { acao: 'mover', itens, ...(comentario ? { comentario } : {}) };
  const processo = itens.every((i) => i.processo && i.processo === itens[0]!.processo) ? itens[0]!.processo : undefined;
  const titulo = `Mover ${itens.length} solicitação(ões)${processo ? ` de ${processo}` : ''} em ${values.server}: ${itens.slice(0, 6).map((i) => `${i.numero} (${i.de}->${i.para})`).join(', ')}${itens.length > 6 ? `, +${itens.length - 6}` : ''}`;
  return criarProposta({ ator: detectarAtor(), projeto, servidor: values.server, tipo: 'solicitacoes', titulo, ...(motivo ? { motivo } : {}), pedido, digitais: {} });
}

function proporSolicitacao(argv: string[], cwd: string): Proposta {
  const acao = argv[0];
  if (acao === 'move-batch') return proporMoveEmLote(argv.slice(1), cwd);
  if (acao !== 'move' && acao !== 'cancel' && acao !== 'fire-job') throw new ErroFluigctl('uso: fluigctl propose request move|move-batch|cancel|fire-job <número> ...', 2);
  const { values, positionals } = parseArgs({ args: argv.slice(1), allowPositionals: true, options: { server: { type: 'string', short: 's' }, to: { type: 'string' }, from: { type: 'string' }, 'as-manager': { type: 'boolean', default: false }, comment: { type: 'string' }, motivo: { type: 'string' }, json: { type: 'boolean', default: false } } });
  const numero = inteiro(positionals[0], 'o número da solicitação');
  if (numero === undefined || positionals.length > 1 || !values.server) throw new ErroFluigctl(`uso: fluigctl propose request ${acao} <número> --server <nome> ...`, 2);
  resolveServer(loadConfig(), values.server);
  const comentario = values.comment?.trim();
  if (comentario && comentario.length > 500) throw new ErroFluigctl('--comment tem até 500 caracteres', 2);
  if (acao === 'cancel' && !comentario) throw new ErroFluigctl('cancelar exige --comment <motivo>: ele fica no histórico', 2);
  const para = inteiro(values.to, '--to');
  if (acao === 'fire-job' && (para !== undefined || comentario)) throw new ErroFluigctl('fire-job não leva --to nem --comment: redispara a service task onde a solicitação está', 2);
  if (acao === 'move' && para === undefined) throw new ErroFluigctl('mover exige --to <estado>', 2);
  const de = inteiro(values.from, '--from');
  const gestor = values['as-manager'];
  if (gestor && acao !== 'move') throw new ErroFluigctl('--as-manager é só para mover', 2);
  const motivo = validarMotivo(values.motivo);
  let projeto = cwd;
  try { projeto = raizDoRepositorio(cwd); } catch { /* fora de git: fica cwd */ }
  const pedido: PedidoDeSolicitacao = { acao: acao === 'move' ? 'mover' : acao === 'fire-job' ? 'disparar' : 'cancelar', numero, ...(para === undefined ? {} : { para }), ...(de === undefined ? {} : { de }), ...(comentario ? { comentario } : {}), ...(gestor ? { gestor } : {}) };
  return criarProposta({ ator: detectarAtor(), projeto, servidor: values.server, tipo: 'solicitacao', titulo: acao === 'move' ? `Mover${gestor ? ' como gestor' : ''} a solicitação ${numero} para a etapa ${para} em ${values.server}` : acao === 'fire-job' ? `Redisparar o job da service task${de === undefined ? '' : ` ${de}`} da solicitação ${numero} em ${values.server}` : `Cancelar a solicitação ${numero} em ${values.server}`, ...(motivo ? { motivo } : {}), pedido, digitais: {} });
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

const DATASET_ID = /^[\w.-]{1,100}$/;

function proporJob(argv: string[], cwd: string): Proposta {
  const acao = argv[0];
  if (acao !== 'add' && acao !== 'delete') throw new ErroFluigctl('uso: fluigctl propose job add|delete ...', 2);
  const { values, positionals } = parseArgs({ args: argv.slice(1), allowPositionals: true, options: { server: { type: 'string', short: 's' }, dataset: { type: 'string' }, cron: { type: 'string' }, description: { type: 'string' }, motivo: { type: 'string' }, json: { type: 'boolean', default: false } } });
  if (!values.server) throw new ErroFluigctl(`uso: fluigctl propose job ${acao} ... --server <nome>`, 2);
  if (values.dataset !== undefined && !DATASET_ID.test(values.dataset)) throw new ErroFluigctl(`--dataset "${values.dataset}": use o id do dataset (letras, números, _ . -)`, 2);
  resolveServer(loadConfig(), values.server);
  const motivo = validarMotivo(values.motivo);
  let projeto = cwd;
  try { projeto = raizDoRepositorio(cwd); } catch { /* fora de git */ }
  let pedido: PedidoDeJob, titulo: string;
  if (acao === 'add') {
    if (positionals.length || !values.dataset || !values.cron) throw new ErroFluigctl('uso: fluigctl propose job add --dataset <id> --cron "<expressão Quartz>" --server <nome> [--description D]', 2);
    const descricao = values.description?.trim();
    if (descricao && (descricao.length > 200 || /[\x00-\x1f\x7f]/.test(descricao))) throw new ErroFluigctl('--description tem até 200 caracteres, numa linha', 2);
    pedido = { acao: 'criar', datasetId: values.dataset, cron: conferirCron(values.cron), ...(descricao ? { descricao } : {}) };
    titulo = `Agendar a sincronização do dataset ${values.dataset} (${pedido.cron}) em ${values.server}`;
  } else {
    const jobId = positionals[0];
    if (values.cron !== undefined || values.description !== undefined) throw new ErroFluigctl('job delete não leva --cron nem --description', 2);
    if (positionals.length > 1 || (jobId === undefined) === (values.dataset === undefined)) throw new ErroFluigctl('uso: fluigctl propose job delete <jobId> | --dataset <id> --server <nome> (o id tem espaços: ponha entre aspas)', 2);
    if (jobId !== undefined && (!jobId.trim() || jobId.length > 200 || /[\x00-\x1f\x7f]/.test(jobId))) throw new ErroFluigctl('o id do job tem até 200 caracteres, numa linha', 2);
    pedido = jobId === undefined ? { acao: 'apagar', datasetId: values.dataset! } : { acao: 'apagar', jobId };
    titulo = jobId === undefined ? `Apagar o job de sincronização do dataset ${values.dataset} em ${values.server}` : `Apagar o job "${jobId}" em ${values.server}`;
  }
  return criarProposta({ ator: detectarAtor(), projeto, servidor: values.server, tipo: 'job', titulo, ...(motivo ? { motivo } : {}), pedido, digitais: {} });
}

export function proporViaArgs(argv: string[], cwd: string = process.cwd()): Proposta {
  if (argv[0] === 'push') return proporPublicacao(argv.slice(1), cwd);
  if (argv[0] === 'request') return proporSolicitacao(argv.slice(1), cwd);
  if (argv[0] === 'group') return proporGrupo(argv.slice(1), cwd);
  if (argv[0] === 'process') return proporProcesso(argv.slice(1), cwd);
  if (argv[0] === 'job') return proporJob(argv.slice(1), cwd);
  if (argv[0] === 'form') throw new ErroFluigctl('propose form records copy lê a origem: use propor() (assíncrono)', 2);
  throw new ErroFluigctl(`uso: fluigctl propose push|request|group|process|job|form records copy ...\n\n${USO_PROPOSE}`, 2);
}

export interface DepsDePropor {
  /** Para testes: como falar com um servidor (o padrão é a REST de verdade). */
  opcoesDe?: OpcoesDe;
}

/** Copiar registros: lê a origem agora e guarda o instantâneo (e a digital dele) na proposta. Só lê servidores. */
async function proporCopiaDeRegistros(argv: string[], cwd: string, deps: DepsDePropor): Promise<Proposta> {
  const uso = 'uso: fluigctl propose form records copy --from <servidor> --from-form <id|nome> --to <destino> --to-form <id|nome> [--where campo=valor]... [--key campo] [--motivo "..."]';
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { from: { type: 'string' }, 'from-form': { type: 'string' }, to: { type: 'string' }, 'to-form': { type: 'string' }, server: { type: 'string', short: 's' }, where: { type: 'string', multiple: true }, key: { type: 'string' }, motivo: { type: 'string' }, json: { type: 'boolean', default: false } },
  });
  if (values.to && values.server && values.to !== values.server) throw new ErroFluigctl(`--to ${values.to} e --server ${values.server} não combinam: o destino é um só`, 2);
  const destino = values.to ?? values.server;
  if (positionals.length || !values.from || !values['from-form'] || !destino || !values['to-form']) throw new ErroFluigctl(uso, 2);
  if (values.key !== undefined && !/^\w+$/.test(values.key)) throw new ErroFluigctl(`--key "${values.key}": use o nome de um campo do formulário`, 2);
  const where = values.where ?? [];
  if (where.length > 20 || where.some((w) => w.length > 200)) throw new ErroFluigctl('--where: até 20 filtros de até 200 caracteres', 2);
  const motivo = validarMotivo(values.motivo);
  const config = loadConfig();
  const deServidor = resolveServer(config, values.from);
  const paraServidor = resolveServer(config, destino);
  const opcoesDe: OpcoesDe = deps.opcoesDe ?? ((server, senha) => ({ server, senha, prompt: promptPassword }));
  const origem = opcoesDe(deServidor, resolvePassword(deServidor));
  const formOrigem = await resolverFormulario(origem, values['from-form']);
  // Pelo documentId não se fala com o destino; pelo nome, lê o catálogo dele (só leitura).
  const formDestino = /^\d+$/.test(values['to-form']) ? Number(values['to-form']) : await resolverFormulario(opcoesDe(paraServidor, resolvePassword(paraServidor)), values['to-form']);
  if (values.from === destino && formOrigem === formDestino) throw new ErroFluigctl('origem e destino são o mesmo formulário no mesmo servidor', 2);
  const registros = await lerParaCopia(origem, formOrigem, where);
  if (registros.length === 0) throw new ErroFluigctl(`nenhum registro no formulário ${formOrigem} de ${values.from}${where.length ? ' com esse filtro' : ''}: nada a propor`, 3);
  let projeto = cwd;
  try { projeto = raizDoRepositorio(cwd); } catch { /* fora de git */ }
  const pedido: PedidoDeCopiaDeRegistros = { acao: 'copiar', origem: values.from, formOrigem, formDestino, where, ...(values.key ? { chave: values.key } : {}), lidoEm: new Date().toISOString(), registros };
  return criarProposta({
    ator: detectarAtor(),
    projeto,
    servidor: destino,
    tipo: 'registros',
    titulo: `Copiar ${registros.length} registro(s) do formulário ${formOrigem} (${values.from}) para o formulário ${formDestino} em ${destino}`,
    ...(motivo ? { motivo } : {}),
    pedido,
    digitais: { registros: digitalDaCopia(registros) },
  });
}

/** Todas as propostas; as que leem um servidor ao propor (cópia de registros) são assíncronas. */
export async function propor(argv: string[], cwd: string = process.cwd(), deps: DepsDePropor = {}): Promise<Proposta> {
  if (argv[0] === 'form') {
    if (argv[1] !== 'records' || argv[2] !== 'copy') throw new ErroFluigctl('uso: fluigctl propose form records copy --from <servidor> --from-form <id|nome> --to <destino> --to-form <id|nome> ...', 2);
    return proporCopiaDeRegistros(argv.slice(3), cwd, deps);
  }
  return proporViaArgs(argv, cwd);
}

export async function comandoPropose(argv: string[], cwd: string = process.cwd(), deps: DepsDePropor = {}): Promise<void> {
  const json = argv.includes('--json');
  const p = await propor(argv, cwd, deps);
  if (json) { console.log(JSON.stringify(p, null, 2)); return; }
  console.log(`${mostrar(p)}\n\nQuem decide é a pessoa, no diálogo do cliente MCP: chame a ferramenta fluig_approve com o id ${p.id} (ela simula, mostra o resultado e a pessoa aprova ou recusa). Sem o MCP do fluigctl conectado, pare e peça para ela conectar (fluigctl mcp config).\nO fluig_approve devolve a decisão (aprovada, recusada ou nenhuma); se recusada, pergunte à pessoa no chat o que ajustar antes de propor de novo. Para acompanhar de outro processo: fluigctl proposals wait ${p.id} --timeout 3600; para só olhar: fluigctl proposals show ${p.id}\nNada foi enviado ao servidor.`);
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

