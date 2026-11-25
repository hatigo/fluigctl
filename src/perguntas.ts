import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { Ator } from './diario.js';
import { ErroFluigctl } from './errors.js';

/**
 * Perguntas: quando o agente precisa de uma decisão da pessoa no meio de um trabalho, ele **pergunta** (`fluigctl ask`) em vez de adivinhar,
 * e a pessoa responde na tela (aba Pendentes). A resposta é o que a pessoa digitou ou o botão que clicou: nunca autoriza escrever em
 * produção (isso continua só pela aprovação de uma proposta, com a senha digitada).
 *
 * Por usuário, em `$XDG_STATE_HOME/fluigctl/perguntas/<id>.json` (arquivo 0600, pasta 0700), no mesmo molde das propostas. É um trilho para
 * agentes que cooperam: quem roda como o usuário consegue ler e escrever aqui.
 */
export type EstadoDaPergunta = 'pendente' | 'respondida' | 'dispensada';

export interface Pergunta {
  id: string;
  criadaEm: string;
  ator: Ator;
  projeto: string;
  texto: string;
  /** Respostas prontas, como botões; a pessoa pode sempre escrever outra. */
  opcoes: string[];
  servidor?: string;
  estado: EstadoDaPergunta;
  respondidaEm?: string;
  resposta?: string;
}

export const MAX_TEXTO = 500, MAX_OPCOES = 6, MAX_OPCAO = 80;

export function pastaDasPerguntas(): string {
  const xdg = process.env['XDG_STATE_HOME'];
  return join(xdg && xdg.length > 0 ? xdg : join(homedir(), '.local', 'state'), 'fluigctl', 'perguntas');
}

const ID = /^[a-f0-9]{8}$/;
const MAX_GUARDADAS = 200;

function garantirPasta(): string {
  const pasta = pastaDasPerguntas();
  mkdirSync(pasta, { recursive: true, mode: 0o700 });
  const info = lstatSync(pasta);
  if (!info.isDirectory() || info.isSymbolicLink() || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))) throw new ErroFluigctl('a pasta das perguntas não é segura (dono ou permissão)', 3);
  return pasta;
}
const caminhoDe = (id: string): string => join(pastaDasPerguntas(), `${id}.json`);

function gravar(p: Pergunta): void {
  const pasta = garantirPasta();
  const alvo = join(pasta, `${p.id}.json`), temporario = `${alvo}.${process.pid}.tmp`;
  const fd = openSync(temporario, 'wx', 0o600);
  try { writeFileSync(fd, JSON.stringify(p, null, 2) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temporario, alvo);
  chmodSync(alvo, 0o600);
}

const limpar = (t: string): string => t.replace(/[\x00-\x08\x0a-\x1f\x7f]/g, ' ').trim();

const valida = (v: unknown): v is Pergunta => !!v && typeof v === 'object' && ID.test(String((v as Pergunta).id)) && typeof (v as Pergunta).texto === 'string' && Array.isArray((v as Pergunta).opcoes) && ['pendente', 'respondida', 'dispensada'].includes((v as Pergunta).estado);

export function lerPergunta(id: string): Pergunta | undefined {
  if (!ID.test(id)) return undefined;
  try { const v = JSON.parse(readFileSync(caminhoDe(id), 'utf8')) as unknown; return valida(v) ? v : undefined; } catch { return undefined; }
}

/** As perguntas, as pendentes primeiro e dentro de cada grupo a mais nova primeiro. */
export function listarPerguntas(): Pergunta[] {
  try {
    const todas = readdirSync(pastaDasPerguntas()).filter((n) => /^[a-f0-9]{8}\.json$/.test(n)).map((n) => lerPergunta(n.slice(0, 8))).filter((p): p is Pergunta => !!p);
    return todas.sort((a, b) => Number(b.estado === 'pendente') - Number(a.estado === 'pendente') || b.criadaEm.localeCompare(a.criadaEm));
  } catch { return []; }
}

export function criarPergunta(dados: { ator: Ator; projeto: string; texto: string; opcoes?: string[]; servidor?: string }): Pergunta {
  const texto = limpar(dados.texto);
  if (!texto || texto.length > MAX_TEXTO) throw new ErroFluigctl(`a pergunta tem de 1 a ${MAX_TEXTO} caracteres`, 2);
  const opcoes = (dados.opcoes ?? []).map(limpar).filter(Boolean);
  if (opcoes.length > MAX_OPCOES || opcoes.some((o) => o.length > MAX_OPCAO)) throw new ErroFluigctl(`até ${MAX_OPCOES} opções, de até ${MAX_OPCAO} caracteres`, 2);
  if (new Set(opcoes).size !== opcoes.length) throw new ErroFluigctl('as opções não podem se repetir', 2);
  const p: Pergunta = { id: randomBytes(4).toString('hex'), criadaEm: new Date().toISOString(), ator: dados.ator, projeto: dados.projeto, texto, opcoes, ...(dados.servidor ? { servidor: dados.servidor } : {}), estado: 'pendente' };
  gravar(p);
  for (const velha of listarPerguntas().filter((x) => x.estado !== 'pendente').slice(MAX_GUARDADAS)) { try { renameSync(caminhoDe(velha.id), `${caminhoDe(velha.id)}.removida`); } catch { /* melhor esforço */ } }
  return p;
}

/** Responde (ou dispensa) uma pergunta pendente; uma já decidida não se decide de novo. */
export function responderPergunta(id: string, estado: 'respondida' | 'dispensada', resposta: string): Pergunta {
  const p = lerPergunta(id);
  if (!p) throw new ErroFluigctl(`não achei a pergunta ${id}`, 3);
  if (p.estado !== 'pendente') throw new ErroFluigctl(`a pergunta ${id} já foi respondida (${p.estado})`, 6);
  const texto = limpar(resposta).slice(0, MAX_TEXTO);
  if (estado === 'respondida' && !texto) throw new ErroFluigctl('a resposta não pode ser vazia', 2);
  const nova: Pergunta = { ...p, estado, respondidaEm: new Date().toISOString(), ...(texto ? { resposta: texto } : {}) };
  gravar(nova);
  return nova;
}

/** Tira da lista as perguntas já respondidas ou dispensadas (ficam guardadas como `.removida`, fora da tela). Devolve quantas. */
export function arquivarPerguntasDecididas(): number {
  let n = 0;
  for (const p of listarPerguntas()) {
    if (p.estado === 'pendente') continue;
    try { renameSync(caminhoDe(p.id), `${caminhoDe(p.id)}.removida`); n++; } catch { /* melhor esforço */ }
  }
  return n;
}

/** O agente que espera a resposta (`ask --wait` / `questions wait`) toca `<id>.espera` para a tela avisar que ele está aguardando. */
export const ESPERA_PERGUNTA_VALE_MS = 8000;
const esperaDe = (id: string): string => join(pastaDasPerguntas(), `${id}.espera`);
export function registrarEsperaPergunta(id: string): void {
  if (!ID.test(id)) return;
  try { garantirPasta(); writeFileSync(esperaDe(id), String(Date.now()), { mode: 0o600 }); } catch { /* a espera funciona sem o sinal */ }
}
export function limparEsperaPergunta(id: string): void { try { unlinkSync(esperaDe(id)); } catch { /* já não existe */ } }
export function agenteEsperandoPergunta(id: string, agora: number = Date.now()): boolean {
  if (!ID.test(id)) return false;
  try { return agora - statSync(esperaDe(id)).mtimeMs < ESPERA_PERGUNTA_VALE_MS; } catch { return false; }
}
