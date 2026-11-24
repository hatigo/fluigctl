import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { configPath, loadConfig, resolveServer } from './config.js';
import { ErroFluigctl } from './errors.js';
import { loadRmConfig, resolveRm } from './rm/config.js';

/**
 * A política da pessoa para o que um agente pode fazer sozinho, em `policy.json` ao lado do `servers.json`:
 *
 * - `aprovacao: "producao"` (o padrão): em servidor de produção um agente não escreve, propõe (`fluigctl propose`) e a pessoa aprova na tela
 *   com a senha digitada; nos outros servidores escreve como sempre.
 * - `aprovacao: "todas"`: um agente não escreve em nenhum servidor; propõe sempre.
 * - `aprovacao: "nenhuma"`: sem proposta; em produção o agente só recebe a recusa do portão (que exige a senha digitada).
 *
 * É um trilho para agentes que cooperam, não uma barreira de segurança: quem roda como o usuário pode editar este arquivo.
 */
export type Aprovacao = 'nenhuma' | 'producao' | 'todas';
export interface Politica { aprovacao: Aprovacao }

export const POLITICA_PADRAO: Politica = { aprovacao: 'producao' };

export const arquivoDaPolitica = (): string => join(dirname(configPath()), 'policy.json');

export function lerPolitica(arquivo: string = arquivoDaPolitica()): Politica {
  if (!existsSync(arquivo)) return POLITICA_PADRAO;
  try {
    const v = JSON.parse(readFileSync(arquivo, 'utf8')) as { aprovacao?: unknown };
    return { aprovacao: v.aprovacao === 'todas' ? 'todas' : v.aprovacao === 'nenhuma' ? 'nenhuma' : 'producao' };
  } catch {
    // Arquivo estragado: o lado seguro é exigir aprovação, e não abrir mão dela.
    return { aprovacao: 'todas' };
  }
}

export function gravarPolitica(p: Politica, arquivo: string = arquivoDaPolitica()): void {
  if (!['nenhuma', 'producao', 'todas'].includes(p.aprovacao)) throw new ErroFluigctl('aprovacao é "nenhuma", "producao" ou "todas"', 2);
  mkdirSync(dirname(arquivo), { recursive: true, mode: 0o700 });
  const temporario = `${arquivo}.${process.pid}.tmp`;
  writeFileSync(temporario, JSON.stringify({ aprovacao: p.aprovacao }, null, 2) + '\n', { mode: 0o600 });
  renameSync(temporario, arquivo);
  chmodSync(arquivo, 0o600);
}

/** O servidor Fluig ou o RM cadastrado com esse nome é de produção? (Um nome que não existe não é: o comando falha por conta própria.) */
export function servidorEhProducao(nome: string | undefined): boolean {
  if (!nome) return false;
  // Um nome pode existir nos dois cadastros: basta um ser produção para o lado seguro valer.
  try { if (resolveServer(loadConfig(), nome).prod) return true; } catch { /* talvez seja só um RM */ }
  try { return !!resolveRm(loadRmConfig(), nome).prod; } catch { return false; }
}
