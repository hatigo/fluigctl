import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';

import type { Ator } from './diario.js';
import { ErroFluigctl } from './errors.js';
import { arquivarArquivos, gravarJsonAtomico, limparPresenca, pastaDeEstado, presencaAtiva, registrarPresenca } from './estado-local.js';

/**
 * Propostas: em produção o agente não escreve sozinho, ele **propõe** e a pessoa decide no diálogo do cliente MCP (`fluig_approve`). Uma
 * proposta guarda o que se quer fazer (publicar artefatos ou mover/cancelar uma solicitação) e, ao propor, uma impressão digital dos
 * arquivos: se o arquivo mudar depois, a aprovação é recusada, para a pessoa aprovar exatamente o que viu. A execução nunca acontece aqui:
 * é o `fluig_approve` que simula e, com a aprovação da pessoa, executa pelos mesmos caminhos de sempre (histórico, diário).
 *
 * Por usuário, em `$XDG_STATE_HOME/fluigctl/propostas/<id>.json` (arquivo 0600, pasta 0700). É um trilho para agentes que cooperam, não uma
 * barreira: quem tem acesso ao shell do usuário tem acesso a esta pasta.
 */
export type TipoDeProposta = 'publicar' | 'solicitacao' | 'solicitacoes' | 'grupo' | 'versao' | 'registros' | 'job';
/**
 * `ajuste`: a pessoa não recusou, pediu uma mudança (o texto está em `resultado`) e espera uma proposta nova. Só versões antigas do
 * diálogo gravavam esse estado (o diálogo de hoje só aprova ou recusa); continua aqui para as propostas antigas guardadas.
 */
export type EstadoDaProposta = 'pendente' | 'executada' | 'falhou' | 'recusada' | 'ajuste';

/**
 * Como publicar um item quando não basta o padrão: as mesmas opções do `push` direto, guardadas na proposta e executadas como estão.
 * Formulário: `criar` (--create) com `pastaPai` (--parent-id), `nomeDataset` (--dataset-name), `persistencia` (--persistence-type) e
 * `semTabela` (--sem-tabela); num que já existe, `documentId` (--document-id) e `versao` (--keep-version/--new-version). Dataset: `criar`
 * e `descricao` (--description). Mecanismo: `criar`, `nome` (--name) e `descricao`. Diagrama: `criar` (processo novo). `descricao` no
 * formulário é o nome dele no servidor.
 */
export interface OpcoesDePublicacao {
  criar?: boolean;
  pastaPai?: number;
  nomeDataset?: string;
  persistencia?: 'form' | 'list';
  semTabela?: boolean;
  documentId?: number;
  versao?: 'manter' | 'nova';
  descricao?: string;
  nome?: string;
}
export interface PedidoDePublicacao { itens: string[]; desde?: string; /** Item -> opções; sem entrada, o item segue o padrão. */ opcoes?: Record<string, OpcoesDePublicacao> }
export interface PedidoDeSolicitacao { /** `disparar` é o fire-job: redispara o job da service task em `de` (ou na única em que a solicitação está). */ acao: 'mover' | 'cancelar' | 'disparar'; numero: number; para?: number; de?: number; comentario?: string; /** Move como gestor (`--as-manager`): tira de uma service task parada. */ gestor?: boolean }
/**
 * Mover várias solicitações com uma aprovação só (`propose request move-batch`). Cada item tem a etapa de origem esperada (`de`): se a
 * solicitação já saiu dela, o item não move. `processo`, quando vem, também tem de bater. Cada item é um move comum, um depois do outro.
 */
export interface ItemDeMove { numero: number; de: number; para: number; processo?: string }
export interface PedidoDeMoveEmLote { acao: 'mover'; itens: ItemDeMove[]; comentario?: string }
export const MAX_ITENS_DO_LOTE = 200;
export interface PedidoDeGrupo { acao: 'criar' | 'adicionar-membro'; grupo: string; descricao?: string; login?: string }
export interface PedidoDeVersao { acao: 'liberar'; processId: string }
/**
 * O Agendador de Tarefas: `criar` agenda a sincronização de um dataset (jobType 23) e `apagar` tira um job, pelo id exato ou pelo único
 * job de sincronização do dataset. O job a apagar é resolvido de novo na simulação e na execução: o servidor é a fonte, não a proposta.
 */
export type PedidoDeJob =
  | { acao: 'criar'; datasetId: string; cron: string; descricao?: string }
  | { acao: 'apagar'; jobId?: string; datasetId?: string };
/**
 * Copiar registros de formulário para o servidor da proposta. `registros` é o instantâneo lido na origem ao propor (campos sem os de
 * sistema e as linhas pai-filho por tabela): é isso que se escreve, e a impressão digital dele fica em `digitais.registros`.
 */
export interface PedidoDeCopiaDeRegistros {
  acao: 'copiar';
  origem: string;
  formOrigem: number;
  formDestino: number;
  where: string[];
  chave?: string;
  lidoEm: string;
  registros: Array<{ origem: number; campos: Record<string, string>; tabelas: Array<{ tableId: string; linhas: Array<Record<string, string>> }> }>;
}
export type PedidoDaProposta = PedidoDePublicacao | PedidoDeSolicitacao | PedidoDeMoveEmLote | PedidoDeGrupo | PedidoDeVersao | PedidoDeCopiaDeRegistros | PedidoDeJob;

export const MAX_MOTIVO = 500;

const inteiroPositivo = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 2_147_483_647;

/** Confere os itens de um move em lote (ao propor e de novo ao executar, pois o arquivo da proposta pode ter sido mexido). */
export function validarItensDeMove(itens: unknown): ItemDeMove[] {
  if (!Array.isArray(itens) || itens.length === 0) throw new ErroFluigctl('o lote precisa de ao menos uma solicitação', 2);
  if (itens.length > MAX_ITENS_DO_LOTE) throw new ErroFluigctl(`o lote tem ${itens.length} solicitações; o máximo é ${MAX_ITENS_DO_LOTE} por proposta`, 2);
  const vistos = new Set<number>();
  return itens.map((v, i) => {
    const item = v as Partial<ItemDeMove> | null;
    if (!item || typeof item !== 'object' || !inteiroPositivo(item.numero) || !inteiroPositivo(item.de) || !inteiroPositivo(item.para)) {
      throw new ErroFluigctl(`item ${i + 1} do lote: informe número, etapa de origem (de) e de destino (para), inteiros positivos`, 2);
    }
    if (item.processo !== undefined && (typeof item.processo !== 'string' || !/^[\w.-]{1,100}$/.test(item.processo))) throw new ErroFluigctl(`solicitação ${item.numero}: processo inválido`, 2);
    if (vistos.has(item.numero)) throw new ErroFluigctl(`a solicitação ${item.numero} aparece duas vezes no lote`, 2);
    vistos.add(item.numero);
    return { numero: item.numero, de: item.de, para: item.para, ...(item.processo ? { processo: item.processo } : {}) };
  });
}

export interface Proposta {
  id: string;
  criadaEm: string;
  ator: Ator;
  /** A pasta de onde foi proposta: a tela só executa quando o projeto aberto é este. */
  projeto: string;
  servidor: string;
  tipo: TipoDeProposta;
  /** Uma linha, para a lista: o que se quer fazer. */
  titulo: string;
  /** Por que o agente está propondo isto (mostrado no card para a pessoa revisar). */
  motivo?: string;
  pedido: PedidoDaProposta;
  /** Item -> impressão digital do que seria publicado, no momento da proposta. */
  digitais: Record<string, string>;
  estado: EstadoDaProposta;
  decididaEm?: string;
  /** A mensagem que o pedido de ajuste deixou na caixa de entrada do agente (para a tela saber se ele já leu). */
  tarefaDoAjuste?: string;
  /** O que aconteceu, em uma ou poucas linhas (ou o motivo da recusa). */
  resultado?: string;
}

export function pastaDasPropostas(): string {
  return pastaDeEstado('propostas');
}

const ID = /^[a-f0-9]{8}$/;
const MAX_PROPOSTAS = 200;

const caminhoDe = (id: string): string => join(pastaDasPropostas(), `${id}.json`);

function gravar(p: Proposta): void {
  gravarJsonAtomico(caminhoDe(p.id), p, { fsync: true, pastaSegura: 'das propostas' });
}

const valida = (v: unknown): v is Proposta => !!v && typeof v === 'object' && ID.test(String((v as Proposta).id)) && ['publicar', 'solicitacao', 'solicitacoes', 'grupo', 'versao', 'registros', 'job'].includes((v as Proposta).tipo) && ['pendente', 'executada', 'falhou', 'recusada', 'ajuste'].includes((v as Proposta).estado) && typeof (v as Proposta).servidor === 'string' && typeof (v as Proposta).titulo === 'string' && !!(v as Proposta).pedido && typeof (v as Proposta).pedido === 'object';

export function lerProposta(id: string): Proposta | undefined {
  if (!ID.test(id)) return undefined;
  try { const v = JSON.parse(readFileSync(caminhoDe(id), 'utf8')) as unknown; return valida(v) ? v : undefined; } catch { return undefined; }
}

/** As propostas, as pendentes primeiro e dentro de cada grupo a mais nova primeiro. */
export function listarPropostas(): Proposta[] {
  try {
    const todas = readdirSync(pastaDasPropostas()).filter((n) => /^[a-f0-9]{8}\.json$/.test(n)).map((n) => lerProposta(n.slice(0, 8))).filter((p): p is Proposta => !!p);
    return todas.sort((a, b) => Number(b.estado === 'pendente') - Number(a.estado === 'pendente') || b.criadaEm.localeCompare(a.criadaEm));
  } catch { return []; }
}

export function criarProposta(dados: Omit<Proposta, 'id' | 'criadaEm' | 'estado'>): Proposta {
  const motivo = dados.motivo?.replace(/[\x00-\x08\x0a-\x1f\x7f]/g, ' ').trim().slice(0, MAX_MOTIVO);
  const { motivo: _m, ...resto } = dados;
  const p: Proposta = { ...resto, ...(motivo ? { motivo } : {}), id: randomBytes(4).toString('hex'), criadaEm: new Date().toISOString(), estado: 'pendente' };
  gravar(p);
  // Poucas e recentes: as decididas mais velhas saem quando passa do limite.
  arquivarArquivos(listarPropostas().filter((x) => x.estado !== 'pendente').slice(MAX_PROPOSTAS).map((x) => caminhoDe(x.id)));
  return p;
}

/** Muda o estado de uma proposta pendente; uma já decidida não se decide de novo. */
export function decidirProposta(id: string, estado: Exclude<EstadoDaProposta, 'pendente'>, resultado: string): Proposta {
  const p = lerProposta(id);
  if (!p) throw new ErroFluigctl(`não achei a proposta ${id}`, 3);
  if (p.estado !== 'pendente') throw new ErroFluigctl(`a proposta ${id} já foi decidida (${p.estado})`, 6);
  const nova: Proposta = { ...p, estado, decididaEm: new Date().toISOString(), resultado: resultado.replace(/[\x00-\x08\x0a-\x1f\x7f]/g, ' ').slice(0, 600) };
  gravar(nova);
  return nova;
}

/** Liga a proposta à mensagem que o pedido de ajuste deixou para o agente; vale mesmo com a proposta já decidida. */
export function vincularTarefaDoAjuste(id: string, tarefaId: string): void {
  const p = lerProposta(id);
  if (p) gravar({ ...p, tarefaDoAjuste: tarefaId });
}

/**
 * O agente que espera a decisão (`proposals wait`) avisa que está vivo tocando `<id>.espera` a cada poucos segundos; a tela lê isso para
 * dizer se o pedido de ajuste vai chegar na hora ou se é preciso levá-lo ao agente. Some sozinho: um arquivo velho não conta.
 */
export const ESPERA_VALE_MS = 8000;
const esperaDe = (id: string): string => join(pastaDasPropostas(), `${id}.espera`);
export function registrarEspera(id: string): void {
  if (ID.test(id)) registrarPresenca(esperaDe(id), 'das propostas');
}
export function limparEspera(id: string): void { limparPresenca(esperaDe(id)); }
export function agenteEsperando(id: string, agora: number = Date.now()): boolean {
  return ID.test(id) && presencaAtiva(esperaDe(id), ESPERA_VALE_MS, agora);
}

/** Tira da lista as propostas já decididas (ficam guardadas como `.removida`, fora da tela). Devolve quantas. */
export function arquivarDecididas(): number {
  return arquivarArquivos(listarPropostas().filter((p) => p.estado !== 'pendente').map((p) => caminhoDe(p.id)));
}

/** As flags do `push` direto que cada opção representa (para as mensagens). */
export const FLAG_DA_OPCAO: Record<keyof OpcoesDePublicacao, string> = {
  criar: '--create', pastaPai: '--parent-id', nomeDataset: '--dataset-name', persistencia: '--persistence-type', semTabela: '--sem-tabela',
  documentId: '--document-id', versao: '--keep-version/--new-version', descricao: '--description', nome: '--name',
};
const OPCOES_DO_TIPO: Record<string, ReadonlyArray<keyof OpcoesDePublicacao>> = {
  form: ['criar', 'pastaPai', 'nomeDataset', 'persistencia', 'semTabela', 'documentId', 'versao', 'descricao'],
  dataset: ['criar', 'descricao'],
  mechanism: ['criar', 'nome', 'descricao'],
  diagram: ['criar'],
};
const SO_NA_CRIACAO: ReadonlyArray<keyof OpcoesDePublicacao> = ['pastaPai', 'nomeDataset', 'persistencia', 'semTabela'];
const INTEIRO_MAX = 2_147_483_647;
const textoLimpo = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max && !/[\x00-\x1f\x7f]/.test(v);

/**
 * Confere as opções de um item (`tipo:caminho`) com as mesmas regras do `push` direto e devolve só o que vale. Recusa (código 2) opção que
 * o tipo não tem, opção de criação sem `criar`, versão ou documentId na criação e persistência `form` sem `semTabela` explícito.
 */
export function validarOpcoesDePublicacao(item: string, valor: unknown): OpcoesDePublicacao {
  const tipo = item.slice(0, Math.max(0, item.indexOf(':')));
  const permitidas = OPCOES_DO_TIPO[tipo];
  const recusa = (msg: string): never => { throw new ErroFluigctl(`${item.replace(/^[a-z]+:/, '')}: ${msg}`, 2); };
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) return recusa('opções inválidas');
  const o = valor as Record<string, unknown>;
  const chaves = Object.keys(o).filter((k) => o[k] !== undefined);
  if (!permitidas) return chaves.length ? recusa(`${tipo || 'este tipo'} não aceita opções de criação ou versão na proposta (só form, dataset, mechanism e diagram)`) : {};
  const estranha = chaves.find((k) => !(permitidas as readonly string[]).includes(k));
  if (estranha) return recusa(`${FLAG_DA_OPCAO[estranha as keyof OpcoesDePublicacao] ?? estranha} não vale para ${tipo}`);
  const r: OpcoesDePublicacao = {};
  if (o['criar'] !== undefined) { if (typeof o['criar'] !== 'boolean') recusa('criar é verdadeiro ou falso'); if (o['criar']) r.criar = true; }
  for (const k of ['pastaPai', 'documentId'] as const) {
    if (o[k] === undefined) continue;
    const n = o[k];
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > INTEIRO_MAX) recusa(`${FLAG_DA_OPCAO[k]} é um número inteiro positivo`);
    r[k] = n as number;
  }
  if (o['nomeDataset'] !== undefined) {
    if (typeof o['nomeDataset'] !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(o['nomeDataset'])) recusa('--dataset-name: use letras, números e _, sem espaço');
    r.nomeDataset = o['nomeDataset'] as string;
  }
  if (o['persistencia'] !== undefined) {
    if (o['persistencia'] !== 'form' && o['persistencia'] !== 'list') recusa('--persistence-type aceita "form" ou "list"');
    r.persistencia = o['persistencia'] as 'form' | 'list';
  }
  if (o['semTabela'] !== undefined) { if (typeof o['semTabela'] !== 'boolean') recusa('semTabela é verdadeiro ou falso'); if (o['semTabela']) r.semTabela = true; }
  if (o['versao'] !== undefined) {
    if (o['versao'] !== 'manter' && o['versao'] !== 'nova') recusa('versão é "manter" (--keep-version) ou "nova" (--new-version)');
    r.versao = o['versao'] as 'manter' | 'nova';
  }
  if (o['descricao'] !== undefined) { if (!textoLimpo(o['descricao'], 200)) recusa('--description tem de 1 a 200 caracteres, numa linha'); r.descricao = (o['descricao'] as string).trim(); }
  if (o['nome'] !== undefined) { if (!textoLimpo(o['nome'], 120)) recusa('--name tem de 1 a 120 caracteres, numa linha'); r.nome = (o['nome'] as string).trim(); }

  if (tipo === 'form') {
    if (r.criar) {
      if (r.versao) recusa('na criação de um formulário não se escolhe versão: --keep-version e --new-version só valem para atualizar');
      if (r.documentId !== undefined) recusa('--document-id é de um formulário que já existe; não combina com --create');
      if (r.persistencia === 'form' && !r.semTabela) {
        recusa('--persistence-type form recusado: o formulário ficaria sem tabela no banco e as consultas por documentid e tablename deixariam de funcionar. Use o padrão (list, com tabela) ou, se é isso mesmo, confirme com --sem-tabela');
      }
      if (r.semTabela && r.persistencia !== 'form') recusa('--sem-tabela só confirma --persistence-type form');
    } else {
      const deCriacao = SO_NA_CRIACAO.find((k) => r[k] !== undefined);
      if (deCriacao) recusa(`${FLAG_DA_OPCAO[deCriacao]} só vale na criação: junte --create`);
    }
  }
  return r;
}

/** O nome do artefato a partir do id do item (para as mensagens). */
function nomeDoItem(item: string): { tipo: string; nome: string } {
  const tipo = item.slice(0, Math.max(0, item.indexOf(':')));
  const caminho = item.slice(tipo.length + 1).replace(/\/+$/, '');
  return { tipo, nome: (caminho.split('/').pop() ?? caminho).replace(/\.(js|process)$/i, '') };
}

/**
 * Em uma linha, o que a proposta vai fazer com o item segundo as opções guardadas (para o `proposals show` e o diálogo do
 * `fluig_approve`). `undefined` quando o item segue o padrão.
 */
export function descreverOpcoes(item: string, o: OpcoesDePublicacao | undefined): string | undefined {
  if (!o || Object.keys(o).length === 0) return undefined;
  const { tipo, nome } = nomeDoItem(item);
  const desc = o.descricao ? `descrição "${o.descricao}"` : '';
  const juntar = (partes: string[]) => partes.filter(Boolean).join(', ');
  if (tipo === 'form') {
    if (o.criar) {
      return juntar([
        `CRIAR formulário ${nome} ${o.pastaPai === undefined ? 'na pasta dos formulários do servidor (sem --parent-id: só se forem todos numa pasta)' : `na pasta ${o.pastaPai}`}`,
        `dataset ${o.nomeDataset ?? `ds${nome} (padrão)`}`,
        o.persistencia === 'form' ? 'persistência form (SEM tabela no banco, --sem-tabela)' : `persistência list${o.persistencia ? '' : ' (padrão)'}, com tabela`,
        o.descricao ? `nome "${o.descricao}"` : '',
      ]);
    }
    return juntar([
      `atualizar formulário ${nome}${o.documentId === undefined ? '' : ` (documentId ${o.documentId})`}`,
      o.versao === 'nova' ? 'versão nova (--new-version)' : o.versao === 'manter' ? 'mantendo a versão ativa (--keep-version)' : 'versão decidida pela simulação (campo novo = versão nova)',
      o.descricao ? `nome "${o.descricao}"` : '',
    ]);
  }
  if (tipo === 'dataset') return juntar([`${o.criar ? 'CRIAR' : 'atualizar'} dataset ${nome}`, desc]);
  if (tipo === 'mechanism') return juntar([`${o.criar ? 'CRIAR (se não existir)' : 'atualizar'} mecanismo ${nome}`, o.nome ? `nome "${o.nome}"` : '', desc]);
  if (tipo === 'diagram') return o.criar ? `CRIAR processo novo a partir de ${nome}.process (o formulário é procurado pelo nome no servidor)` : undefined;
  return undefined;
}

/** Uma linha por item com opções, do que está guardado (e é o que o `fluig_approve` executa). */
export function comoPublicar(p: Proposta): string[] {
  if (p.tipo === 'registros') {
    const c = p.pedido as PedidoDeCopiaDeRegistros;
    const linhas = c.registros.reduce((n, r) => n + r.tabelas.reduce((m, t) => m + t.linhas.length, 0), 0);
    return [
      `copiar ${c.registros.length} registro(s) com ${linhas} linha(s) pai-filho do formulário ${c.formOrigem} de ${c.origem} (lidos em ${c.lidoEm}${c.where.length ? `, filtro ${c.where.join(' e ')}` : ''}) para o formulário ${c.formDestino}${c.chave ? `, pulando os de ${c.chave} que já existe no destino` : ''}`,
    ];
  }
  if (p.tipo === 'job') {
    const j = p.pedido as PedidoDeJob;
    if (j.acao === 'criar') return [`agendar a sincronização (jobType 23) de ${j.datasetId} com o cron "${j.cron}"${j.descricao ? `, descrição "${j.descricao}"` : ''}`];
    return [`apagar ${j.jobId === undefined ? `o único job de sincronização de ${j.datasetId}` : `o job "${j.jobId}"`}`];
  }
  if (p.tipo === 'solicitacoes') {
    const l = p.pedido as PedidoDeMoveEmLote;
    return [`mover ${l.itens.length} solicitação(ões), uma por vez, cada uma só se ainda estiver na etapa de origem; tarefa de pool é assumida antes; uma falha não para as outras${l.comentario ? `; comentário "${l.comentario}"` : ''}`];
  }
  if (p.tipo !== 'publicar') return [];
  const pedido = p.pedido as PedidoDePublicacao;
  return pedido.itens.map((item) => descreverOpcoes(item, pedido.opcoes?.[item])).filter((x): x is string => !!x);
}

/** O prefixo dos scripts em `workflow/scripts/` para um `processId`: o nome do `.process` com esse id, ou o próprio id. */
function prefixoDeScripts(raizProjeto: string, processId: string): string {
  const pasta = join(raizProjeto, 'workflow', 'diagrams');
  if (!existsSync(pasta)) return processId;
  const achados: string[] = [];
  for (const n of readdirSync(pasta).sort()) {
    if (!n.endsWith('.process')) continue;
    try {
      const id = /<bpmn2:BpmnProcess id="([^"]*)"/.exec(readFileSync(join(pasta, n), 'latin1'))?.[1];
      if (id === processId) achados.push(basename(n, '.process'));
    } catch { /* ignora arquivo ilegível */ }
  }
  return achados.length === 1 ? achados[0]! : processId;
}

/**
 * Impressão digital do que um item publicaria: o conteúdo (e os nomes) dos arquivos. `raizGit` é a raiz do repositório (os ids de item
 * são relativos a ela) e `raizProjeto` a pasta do projeto (os scripts de um processo moram em `workflow/scripts/`).
 */
export function digitalDoItem(raizGit: string, raizProjeto: string, id: string): string {
  const [tipo, ...resto] = id.split(':');
  const alvo = resto.join(':');
  const arquivos: string[] = [];
  const coletar = (caminho: string): void => {
    if (!existsSync(caminho)) return;
    if (statSync(caminho).isDirectory()) { for (const n of readdirSync(caminho).sort()) if (n !== 'node_modules' && n !== '.git') coletar(join(caminho, n)); } else arquivos.push(caminho);
  };
  const coletarScripts = (pasta: string, prefixo: string): void => {
    if (!existsSync(pasta)) return;
    for (const n of readdirSync(pasta).sort()) if (n.startsWith(`${prefixo}.`) && n.endsWith('.js')) arquivos.push(join(pasta, n));
  };
  if (tipo === 'process') {
    coletarScripts(join(raizProjeto, 'workflow', 'scripts'), prefixoDeScripts(raizProjeto, alvo));
  } else if (tipo === 'diagram') {
    const caminhoDiagrama = join(raizGit, alvo);
    coletar(caminhoDiagrama);
    // push diagram publica o .process e os scripts do mesmo prefixo juntos: ambos entram na impressão digital.
    if (arquivos.length > 0) coletarScripts(join(dirname(dirname(caminhoDiagrama)), 'scripts'), basename(caminhoDiagrama).replace(/\.process$/i, ''));
  } else coletar(join(raizGit, alvo));
  arquivos.sort((a, b) => relative(raizGit, a).localeCompare(relative(raizGit, b)));
  const h = createHash('sha256');
  for (const a of arquivos) { h.update(relative(raizGit, a)); h.update('\0'); h.update(readFileSync(a)); h.update('\0'); }
  return arquivos.length ? h.digest('hex') : 'ausente';
}
