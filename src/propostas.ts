import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, openSync, closeSync, fsyncSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';

import type { Ator } from './diario.js';
import { ErroFluigctl } from './errors.js';

/**
 * Propostas: o agente não escreve sozinho, ele **propõe** e a pessoa aprova na tela (`fluigctl ui`, aba Pendentes). Uma proposta guarda o que
 * se quer fazer (publicar artefatos ou mover/cancelar uma solicitação) e, ao propor, uma impressão digital dos arquivos: se o arquivo mudar
 * depois, a aprovação é recusada, para a pessoa aprovar exatamente o que viu. A execução nunca acontece aqui: é a tela que executa, pelos
 * mesmos caminhos de sempre (simular, senha digitada em produção, histórico).
 *
 * Por usuário, em `$XDG_STATE_HOME/fluigctl/propostas/<id>.json` (arquivo 0600, pasta 0700). É um trilho para agentes que cooperam, não uma
 * barreira: quem tem acesso ao shell do usuário tem acesso a esta pasta.
 */
export type TipoDeProposta = 'publicar' | 'solicitacao' | 'grupo' | 'versao';
/** `ajuste`: a pessoa não recusou, pediu uma mudança (o texto está em `resultado`) e espera uma proposta nova. */
export type EstadoDaProposta = 'pendente' | 'executada' | 'falhou' | 'recusada' | 'ajuste';

export interface PedidoDePublicacao { itens: string[]; desde?: string }
export interface PedidoDeSolicitacao { acao: 'mover' | 'cancelar'; numero: number; para?: number; de?: number; comentario?: string }
export interface PedidoDeGrupo { acao: 'criar' | 'adicionar-membro'; grupo: string; descricao?: string; login?: string }
export interface PedidoDeVersao { acao: 'liberar'; processId: string }
export type PedidoDaProposta = PedidoDePublicacao | PedidoDeSolicitacao | PedidoDeGrupo | PedidoDeVersao;

export const MAX_MOTIVO = 500;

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
  const xdg = process.env['XDG_STATE_HOME'];
  return join(xdg && xdg.length > 0 ? xdg : join(homedir(), '.local', 'state'), 'fluigctl', 'propostas');
}

const ID = /^[a-f0-9]{8}$/;
const MAX_PROPOSTAS = 200;

function garantirPasta(): string {
  const pasta = pastaDasPropostas();
  mkdirSync(pasta, { recursive: true, mode: 0o700 });
  const info = lstatSync(pasta);
  if (!info.isDirectory() || info.isSymbolicLink() || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))) throw new ErroFluigctl('a pasta das propostas não é segura (dono ou permissão)', 3);
  return pasta;
}

const caminhoDe = (id: string): string => join(pastaDasPropostas(), `${id}.json`);

function gravar(p: Proposta): void {
  const pasta = garantirPasta();
  const alvo = join(pasta, `${p.id}.json`), temporario = `${alvo}.${process.pid}.tmp`;
  const fd = openSync(temporario, 'wx', 0o600);
  try { writeFileSync(fd, JSON.stringify(p, null, 2) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temporario, alvo);
  chmodSync(alvo, 0o600);
}

const valida = (v: unknown): v is Proposta => !!v && typeof v === 'object' && ID.test(String((v as Proposta).id)) && ['publicar', 'solicitacao', 'grupo', 'versao'].includes((v as Proposta).tipo) && ['pendente', 'executada', 'falhou', 'recusada', 'ajuste'].includes((v as Proposta).estado) && typeof (v as Proposta).servidor === 'string' && typeof (v as Proposta).titulo === 'string' && !!(v as Proposta).pedido && typeof (v as Proposta).pedido === 'object';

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
  const todas = listarPropostas();
  for (const velha of todas.filter((x) => x.estado !== 'pendente').slice(MAX_PROPOSTAS)) { try { renameSync(caminhoDe(velha.id), `${caminhoDe(velha.id)}.removida`); } catch { /* melhor esforço */ } }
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
  if (!ID.test(id)) return;
  try { garantirPasta(); writeFileSync(esperaDe(id), String(Date.now()), { mode: 0o600 }); } catch { /* a espera funciona sem o sinal */ }
}
export function limparEspera(id: string): void { try { unlinkSync(esperaDe(id)); } catch { /* já não existe */ } }
export function agenteEsperando(id: string, agora: number = Date.now()): boolean {
  if (!ID.test(id)) return false;
  try { return agora - statSync(esperaDe(id)).mtimeMs < ESPERA_VALE_MS; } catch { return false; }
}

/** Tira da lista as propostas já decididas (ficam guardadas como `.removida`, fora da tela). Devolve quantas. */
export function arquivarDecididas(): number {
  let n = 0;
  for (const p of listarPropostas()) {
    if (p.estado === 'pendente') continue;
    try { renameSync(caminhoDe(p.id), `${caminhoDe(p.id)}.removida`); n++; } catch { /* melhor esforço */ }
  }
  return n;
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
