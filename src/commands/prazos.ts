import { emitirJson, saidaJson } from '../saida-json.js';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';

import { configPath } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { semControle } from '../saida-segura.js';
import { paraMs } from './request-fila.js';

export const USO_PRAZOS = `  fluigctl request prazos [list [--json]] | set <processo|*> [--automatica 10m] [--humana 3d] [--server <nome>] | unset <processo|*> [--server <nome>]
      os prazos que o suporte usa para dizer "parada": quanto tempo uma service task pode esperar o job (padrão 10m) e uma tarefa humana
      ou de pool pode esperar alguém (padrão 3d). Ficam em prazos.json, ao lado do servers.json, e valem para o request stuck e o
      request diagnose (e para a aba Diagnóstico). Chave: <servidor>:<processo> (só naquele servidor), <processo>, ou * (todos); a mais
      específica ganha. --parada-ha do request stuck, quando dado, vale para a tarefa humana de todos os processos. Não altera nada no servidor`;

export interface Prazos { automaticaMs: number; humanaMs: number }
export const PRAZOS_PADRAO: Prazos = { automaticaMs: 10 * 60_000, humanaMs: 3 * 86_400_000 };
export interface PrazoConfigurado { automatica?: string; humana?: string }
export interface ArquivoDePrazos { version: 1; prazos: Record<string, PrazoConfigurado> }

export const arquivoDePrazos = (diretorio: string = dirname(configPath())): string => join(diretorio, 'prazos.json');

const CHAVE = /^(\*|[\w.-]{1,100}|[\w.-]{1,80}:[\w.-]{1,100})$/;

/** Lê o arquivo; ausente é vazio. Arquivo estragado é recusado com a razão, sem adivinhar. */
export function lerArquivoDePrazos(arquivo: string): ArquivoDePrazos {
  if (!existsSync(arquivo)) return { version: 1, prazos: {} };
  let bruto: unknown;
  try { bruto = JSON.parse(readFileSync(arquivo, 'utf8')); } catch { throw new ErroFluigctl(`${arquivo} não é um JSON válido`, 2); }
  const prazos = (bruto as { prazos?: unknown } | null)?.prazos;
  if (!prazos || typeof prazos !== 'object' || Array.isArray(prazos)) throw new ErroFluigctl(`${arquivo}: falta o objeto "prazos"`, 2);
  const saida: Record<string, PrazoConfigurado> = {};
  for (const [chave, v] of Object.entries(prazos as Record<string, unknown>)) {
    if (!CHAVE.test(chave)) throw new ErroFluigctl(`${arquivo}: chave inválida "${semControle(chave)}" (use *, processo ou servidor:processo)`, 2);
    const o = v as PrazoConfigurado | null;
    if (!o || typeof o !== 'object') throw new ErroFluigctl(`${arquivo}: o prazo de "${chave}" deve ser um objeto`, 2);
    const item: PrazoConfigurado = {};
    for (const campo of ['automatica', 'humana'] as const) {
      const valor = o[campo];
      if (valor === undefined) continue;
      if (typeof valor !== 'string') throw new ErroFluigctl(`${arquivo}: "${chave}.${campo}" deve ser um texto como 10m, 12h ou 3d`, 2);
      paraMs(valor);
      item[campo] = valor;
    }
    saida[chave] = item;
  }
  return { version: 1, prazos: saida };
}

/** Os prazos de um processo num servidor: servidor:processo, depois processo, depois *, campo a campo, depois o padrão. */
export function prazosDe(arquivo: ArquivoDePrazos, servidor: string, processId: string): Prazos {
  const camadas = [arquivo.prazos[`${servidor}:${processId}`], arquivo.prazos[processId], arquivo.prazos[`${servidor}:*`], arquivo.prazos['*']];
  const acha = (campo: 'automatica' | 'humana'): string | undefined => camadas.find((c) => c?.[campo] !== undefined)?.[campo];
  const automatica = acha('automatica'), humana = acha('humana');
  return { automaticaMs: automatica === undefined ? PRAZOS_PADRAO.automaticaMs : paraMs(automatica), humanaMs: humana === undefined ? PRAZOS_PADRAO.humanaMs : paraMs(humana) };
}

function gravar(arquivo: string, dados: ArquivoDePrazos): void {
  mkdirSync(dirname(arquivo), { recursive: true });
  const temp = `${arquivo}.tmp`;
  writeFileSync(temp, `${JSON.stringify(dados, null, 2)}\n`);
  try { chmodSync(temp, 0o600); } catch { /* sistema sem permissão de arquivo */ }
  renameSync(temp, arquivo);
}

export function definirPrazo(arquivo: string, chave: string, prazo: PrazoConfigurado): ArquivoDePrazos {
  if (!CHAVE.test(chave)) throw new ErroFluigctl('o processo é um id (letras, números, ponto, hífen, sublinhado), * ou servidor:processo', 2);
  if (prazo.automatica === undefined && prazo.humana === undefined) throw new ErroFluigctl('informe --automatica e/ou --humana (30m, 12h, 3d)', 2);
  for (const v of [prazo.automatica, prazo.humana]) if (v !== undefined) paraMs(v);
  const atual = lerArquivoDePrazos(arquivo);
  atual.prazos[chave] = { ...atual.prazos[chave], ...prazo };
  gravar(arquivo, atual);
  return atual;
}

export function removerPrazo(arquivo: string, chave: string): boolean {
  const atual = lerArquivoDePrazos(arquivo);
  if (!(chave in atual.prazos)) return false;
  delete atual.prazos[chave];
  gravar(arquivo, atual);
  return true;
}

export function formatarPrazos(a: ArquivoDePrazos): string {
  const l = [`padrão: service task ${PRAZOS_PADRAO.automaticaMs / 60_000}m · tarefa humana ${PRAZOS_PADRAO.humanaMs / 86_400_000}d`];
  const chaves = Object.keys(a.prazos).sort();
  if (!chaves.length) l.push('nenhum prazo configurado');
  for (const c of chaves) l.push(`  ${semControle(c).padEnd(34)} service task ${a.prazos[c]!.automatica ?? '(padrão)'} · humana ${a.prazos[c]!.humana ?? '(padrão)'}`);
  return l.join('\n');
}

export async function comandoPrazos(argv: string[], deps: { arquivo?: string } = {}): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { server: { type: 'string', short: 's' }, automatica: { type: 'string' }, humana: { type: 'string' } } });
  const arquivo = deps.arquivo ?? arquivoDePrazos();
  const [acao = 'list', alvo, ...resto] = positionals;
  if (resto.length) throw new ErroFluigctl(`uso:\n${USO_PRAZOS}`, 2);
  const chave = alvo === undefined ? undefined : values.server ? `${values.server}:${alvo}` : alvo;
  if (acao === 'list' && alvo === undefined) { if (saidaJson()) { emitirJson(lerArquivoDePrazos(arquivo)); return; } console.log(formatarPrazos(lerArquivoDePrazos(arquivo))); return; }
  if (acao === 'set' && chave) {
    definirPrazo(arquivo, chave, { ...(values.automatica === undefined ? {} : { automatica: values.automatica }), ...(values.humana === undefined ? {} : { humana: values.humana }) });
    console.log(formatarPrazos(lerArquivoDePrazos(arquivo)));
    return;
  }
  if (acao === 'unset' && chave) {
    if (!removerPrazo(arquivo, chave)) throw new ErroFluigctl(`não há prazo configurado para ${semControle(chave)}`, 3);
    console.log(formatarPrazos(lerArquivoDePrazos(arquivo)));
    return;
  }
  throw new ErroFluigctl(`uso:\n${USO_PRAZOS}`, 2);
}
