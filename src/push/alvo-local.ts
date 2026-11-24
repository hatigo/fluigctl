import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { idDoProcesso } from '../commands/changed.js';

/**
 * O artefato que um arquivo do projeto publica, para quem trabalha arquivo a arquivo (`watch`, `diff`). Cobre o que
 * se publica sem criar versão de nada além do próprio artefato: datasets, eventos globais, mecanismos, formulários e os
 * scripts de processo. Caminhos relativos à raiz do projeto, com `/`.
 */
export type AlvoLocal =
  | { tipo: 'dataset'; nome: string; arquivo: string }
  | { tipo: 'event'; nome: string; arquivo: string }
  | { tipo: 'mechanism'; nome: string; arquivo: string }
  /** `pasta`: `forms/<nome>`; o formulário inteiro é a unidade. */
  | { tipo: 'form'; nome: string; pasta: string }
  /** `nome`: o id do processo; `prefixo`: o nome do `.process` (o dos scripts, como no Studio). */
  | { tipo: 'process'; nome: string; prefixo: string };

/** As pastas de convenção que o `watch` observa e o `diff` varre quando não recebe caminho. */
export const PASTAS_DE_CODIGO = ['datasets', 'events', 'mechanisms', 'forms', 'workflow/scripts'] as const;

export const chaveDoAlvo = (a: AlvoLocal): string => `${a.tipo}:${a.nome}`;

/** O caminho que um alvo mostra numa linha: o arquivo, a pasta do formulário ou os scripts do processo. */
export const caminhoDoAlvo = (a: AlvoLocal): string =>
  a.tipo === 'form' ? `${a.pasta}/` : a.tipo === 'process' ? `workflow/scripts/${a.prefixo}.*.js` : a.arquivo;

/**
 * O alvo de um arquivo, ou `undefined` para o que não se publica: fora das pastas de convenção, dotfile (o `.metadata`
 * do Studio, o arquivo temporário do editor), `node_modules`, cópia de editor (`~`, `.swp`).
 */
export function alvoDoArquivo(raiz: string, rel: string): AlvoLocal | undefined {
  const partes = rel.split('/');
  if (partes.some((p) => p.startsWith('.') || p === 'node_modules' || p === '')) return undefined;
  const ultimo = partes.at(-1)!;
  if (/~$|\.swp$|\.tmp$/i.test(ultimo)) return undefined;
  const js = ultimo.endsWith('.js') ? ultimo.slice(0, -3) : undefined;

  if (partes[0] === 'datasets' && js) return { tipo: 'dataset', nome: js, arquivo: rel };
  if (partes[0] === 'events' && js) return { tipo: 'event', nome: js, arquivo: rel };
  if (partes[0] === 'mechanisms' && js) return { tipo: 'mechanism', nome: js, arquivo: rel };
  if (partes[0] === 'forms' && partes.length >= 3) return { tipo: 'form', nome: partes[1]!, pasta: `forms/${partes[1]}` };
  if (partes[0] === 'workflow' && partes[1] === 'scripts' && partes.length === 3) {
    const m = /^(.+)\.([^.]+)\.js$/.exec(ultimo);
    if (m) return { tipo: 'process', nome: idDoProcesso(raiz, m[1]!), prefixo: m[1]! };
  }
  return undefined;
}

/** Os arquivos sob uma pasta, sem dotfiles nem `node_modules` (o que o `alvoDoArquivo` descartaria). Caminhos absolutos se a pasta for. */
export function arquivosSob(pasta: string): string[] {
  const saida: string[] = [];
  let entradas;
  try { entradas = readdirSync(pasta, { withFileTypes: true }); } catch { return saida; }
  for (const e of entradas) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const caminho = join(pasta, e.name);
    if (e.isDirectory()) saida.push(...arquivosSob(caminho));
    else if (e.isFile()) saida.push(caminho);
  }
  return saida.sort();
}
