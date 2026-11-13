import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { configPath } from './config.js';
import { ErroFluigctl } from './errors.js';

/**
 * A política da pessoa para o que um agente pode fazer sozinho, em `policy.json` ao lado do `servers.json`:
 *
 * - `aprovacao: "nenhuma"` (o padrão): um agente escreve em servidor que não é de produção como sempre; produção já é só da pessoa.
 * - `aprovacao: "todas"`: um agente não escreve em nenhum servidor; ele propõe (`fluigctl propose`) e a pessoa aprova na tela.
 *
 * É um trilho para agentes que cooperam, não uma barreira de segurança: quem roda como o usuário pode editar este arquivo.
 */
export type Aprovacao = 'nenhuma' | 'todas';
export interface Politica { aprovacao: Aprovacao }

export const POLITICA_PADRAO: Politica = { aprovacao: 'nenhuma' };

export const arquivoDaPolitica = (): string => join(dirname(configPath()), 'policy.json');

export function lerPolitica(arquivo: string = arquivoDaPolitica()): Politica {
  if (!existsSync(arquivo)) return POLITICA_PADRAO;
  try {
    const v = JSON.parse(readFileSync(arquivo, 'utf8')) as { aprovacao?: unknown };
    return { aprovacao: v.aprovacao === 'todas' ? 'todas' : 'nenhuma' };
  } catch {
    // Arquivo estragado: o lado seguro é exigir aprovação, e não abrir mão dela.
    return { aprovacao: 'todas' };
  }
}

export function gravarPolitica(p: Politica, arquivo: string = arquivoDaPolitica()): void {
  if (p.aprovacao !== 'nenhuma' && p.aprovacao !== 'todas') throw new ErroFluigctl('aprovacao é "nenhuma" ou "todas"', 2);
  mkdirSync(dirname(arquivo), { recursive: true, mode: 0o700 });
  const temporario = `${arquivo}.${process.pid}.tmp`;
  writeFileSync(temporario, JSON.stringify({ aprovacao: p.aprovacao }, null, 2) + '\n', { mode: 0o600 });
  renameSync(temporario, arquivo);
  chmodSync(arquivo, 0o600);
}
