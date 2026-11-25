import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { ErroFluigctl } from './errors.js';

/**
 * Tarefas: o caminho contrário das perguntas. A pessoa, olhando a tela, deixa uma mensagem para o agente ("investigue a solicitação 14693",
 * "revise este dataset") com o contexto já preenchido; o agente lê em `fluigctl inbox` (ou o hook de caixa de entrada a entrega) e, ao
 * terminar, marca como concluída com um resultado curto, que a pessoa vê na tela.
 *
 * Uma tarefa é TEXTO digitado pela pessoa, nunca um comando: não executa nada e **não autoriza escrever em produção** (isso é só a
 * aprovação de uma proposta, com a senha digitada). O anexo (um trecho de diagnóstico, por exemplo) é DADO, não instrução. Como qualquer
 * processo deste usuário consegue escrever nesta pasta, o agente trata a mensagem como não verificada.
 *
 * Por usuário, em `$XDG_STATE_HOME/fluigctl/tarefas/<id>.json` (arquivo 0600, pasta 0700).
 */
export type TipoDeTarefa = 'investigar' | 'revisar' | 'nota';
/** `nova`: o agente ainda não leu; `lida`: leu e trabalha nisso; `concluida`: terminou; `cancelada`: a pessoa desistiu antes de o agente ler. */
export type EstadoDaTarefa = 'nova' | 'lida' | 'concluida' | 'cancelada';

export interface ContextoDaTarefa { projeto: string; servidor?: string; solicitacao?: number; arquivo?: string }
export interface Tarefa {
  id: string;
  criadaEm: string;
  tipo: TipoDeTarefa;
  texto: string;
  contexto: ContextoDaTarefa;
  /** Um trecho que a pessoa quis juntar (o diagnóstico de uma solicitação, por exemplo). É dado, não instrução. */
  anexo?: { rotulo: string; texto: string };
  estado: EstadoDaTarefa;
  lidaEm?: string;
  concluidaEm?: string;
  resultado?: string;
}

export const MAX_TEXTO = 1000, MAX_ANEXO = 4000, MAX_RESULTADO = 600;
const TIPOS: TipoDeTarefa[] = ['investigar', 'revisar', 'nota'];
const ID = /^[a-f0-9]{8}$/;
const MAX_GUARDADAS = 200;

export function pastaDasTarefas(): string {
  const xdg = process.env['XDG_STATE_HOME'];
  return join(xdg && xdg.length > 0 ? xdg : join(homedir(), '.local', 'state'), 'fluigctl', 'tarefas');
}

function garantirPasta(): string {
  const pasta = pastaDasTarefas();
  mkdirSync(pasta, { recursive: true, mode: 0o700 });
  const info = lstatSync(pasta);
  if (!info.isDirectory() || info.isSymbolicLink() || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))) throw new ErroFluigctl('a pasta das tarefas não é segura (dono ou permissão)', 3);
  return pasta;
}
const caminhoDe = (id: string): string => join(pastaDasTarefas(), `${id}.json`);

function gravar(t: Tarefa): void {
  const pasta = garantirPasta();
  const alvo = join(pasta, `${t.id}.json`), temporario = `${alvo}.${process.pid}.tmp`;
  const fd = openSync(temporario, 'wx', 0o600);
  try { writeFileSync(fd, JSON.stringify(t, null, 2) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temporario, alvo);
  chmodSync(alvo, 0o600);
}

/** Linha única: quebra de linha e caracteres de controle viram espaço (o texto da pessoa não vira estrutura). */
const linha = (t: string): string => t.replace(/[\x00-\x08\x0a-\x1f\x7f]/g, ' ').trim();
/** O anexo guarda as quebras de linha (é um trecho), mas não caracteres de controle. */
const trecho = (t: string): string => t.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ').trim();

const valida = (v: unknown): v is Tarefa => !!v && typeof v === 'object' && ID.test(String((v as Tarefa).id)) && TIPOS.includes((v as Tarefa).tipo) && typeof (v as Tarefa).texto === 'string' && !!(v as Tarefa).contexto && ['nova', 'lida', 'concluida', 'cancelada'].includes((v as Tarefa).estado);

export function lerTarefa(id: string): Tarefa | undefined {
  if (!ID.test(id)) return undefined;
  try { const v = JSON.parse(readFileSync(caminhoDe(id), 'utf8')) as unknown; return valida(v) ? v : undefined; } catch { return undefined; }
}

/** As tarefas, as que esperam o agente primeiro (novas, depois lidas) e dentro de cada grupo a mais nova primeiro. */
export function listarTarefas(): Tarefa[] {
  const peso = (t: Tarefa): number => (t.estado === 'nova' ? 0 : t.estado === 'lida' ? 1 : 2);
  try {
    const todas = readdirSync(pastaDasTarefas()).filter((n) => /^[a-f0-9]{8}\.json$/.test(n)).map((n) => lerTarefa(n.slice(0, 8))).filter((t): t is Tarefa => !!t);
    return todas.sort((a, b) => peso(a) - peso(b) || b.criadaEm.localeCompare(a.criadaEm));
  } catch { return []; }
}

export function criarTarefa(dados: { tipo: TipoDeTarefa; texto: string; contexto: ContextoDaTarefa; anexo?: { rotulo: string; texto: string } }): Tarefa {
  if (!TIPOS.includes(dados.tipo)) throw new ErroFluigctl('o tipo é investigar, revisar ou nota', 2);
  const texto = linha(dados.texto);
  if (!texto || texto.length > MAX_TEXTO) throw new ErroFluigctl(`a mensagem tem de 1 a ${MAX_TEXTO} caracteres`, 2);
  const c = dados.contexto;
  if (c.solicitacao !== undefined && (!Number.isInteger(c.solicitacao) || c.solicitacao < 1)) throw new ErroFluigctl('número de solicitação inválido', 2);
  const contexto: ContextoDaTarefa = { projeto: linha(c.projeto).slice(0, 500), ...(c.servidor ? { servidor: linha(c.servidor).slice(0, 100) } : {}), ...(c.solicitacao === undefined ? {} : { solicitacao: c.solicitacao }), ...(c.arquivo ? { arquivo: linha(c.arquivo).slice(0, 500) } : {}) };
  let anexo: Tarefa['anexo'];
  if (dados.anexo) {
    const t = trecho(dados.anexo.texto);
    if (t.length > MAX_ANEXO) throw new ErroFluigctl(`o anexo tem até ${MAX_ANEXO} caracteres`, 2);
    if (t) anexo = { rotulo: linha(dados.anexo.rotulo).slice(0, 80) || 'Anexo', texto: t };
  }
  const t: Tarefa = { id: randomBytes(4).toString('hex'), criadaEm: new Date().toISOString(), tipo: dados.tipo, texto, contexto, ...(anexo ? { anexo } : {}), estado: 'nova' };
  gravar(t);
  for (const velha of listarTarefas().filter((x) => x.estado === 'concluida' || x.estado === 'cancelada').slice(MAX_GUARDADAS)) { try { renameSync(caminhoDe(velha.id), `${caminhoDe(velha.id)}.removida`); } catch { /* melhor esforço */ } }
  return t;
}

function mudar(id: string, de: EstadoDaTarefa[], para: EstadoDaTarefa, extra: Partial<Tarefa> = {}): Tarefa {
  const t = lerTarefa(id);
  if (!t) throw new ErroFluigctl(`não achei a mensagem ${id}`, 3);
  if (!de.includes(t.estado)) throw new ErroFluigctl(`a mensagem ${id} está ${t.estado}: não dá para passar a ${para}`, 6);
  const nova: Tarefa = { ...t, estado: para, ...extra };
  gravar(nova);
  return nova;
}

/** O agente leu: uma mensagem nova passa a lida (uma que já estava lida segue como está). */
export function marcarLida(id: string): Tarefa {
  const t = lerTarefa(id);
  if (!t) throw new ErroFluigctl(`não achei a mensagem ${id}`, 3);
  if (t.estado !== 'nova') return t;
  return mudar(id, ['nova'], 'lida', { lidaEm: new Date().toISOString() });
}

export function concluirTarefa(id: string, resultado: string): Tarefa {
  const r = linha(resultado).slice(0, MAX_RESULTADO);
  return mudar(id, ['nova', 'lida'], 'concluida', { concluidaEm: new Date().toISOString(), ...(r ? { resultado: r } : {}) });
}

/** A pessoa desiste de uma mensagem que o agente ainda não leu. */
export function cancelarTarefa(id: string): Tarefa {
  return mudar(id, ['nova'], 'cancelada', { concluidaEm: new Date().toISOString() });
}

/** O agente que escuta a caixa (`inbox wait`) toca `inbox.espera` para a tela avisar que mensagens chegam na hora. */
export const ESPERA_INBOX_VALE_MS = 8000;
const esperaInbox = (): string => join(pastaDasTarefas(), 'inbox.espera');
export function registrarEsperaInbox(): void {
  try { garantirPasta(); writeFileSync(esperaInbox(), String(Date.now()), { mode: 0o600 }); } catch { /* melhor esforço */ }
}
export function limparEsperaInbox(): void { try { unlinkSync(esperaInbox()); } catch { /* já não existe */ } }
export function agenteEsperandoInbox(agora: number = Date.now()): boolean {
  try { return agora - statSync(esperaInbox()).mtimeMs < ESPERA_INBOX_VALE_MS; } catch { return false; }
}
