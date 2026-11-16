import { createHash } from 'node:crypto';

import type { openProject } from './project.js';

type Projeto = ReturnType<typeof openProject>;
export interface Alteracao { path: string; estado: 'novo' | 'alterado' | 'removido'; sig: string }
export interface Alteracoes { assinatura: string; desde: string; truncado: boolean; mudancas: Alteracao[] }

/**
 * O que mudou no disco desde que a tela abriu o projeto, venha a mudança do agente, do editor ou de um git checkout. A base é a primeira
 * foto de cada projeto aberto; cada consulta compara a foto de agora com ela (mtime e tamanho, sem ler conteúdo). A `assinatura` muda
 * quando qualquer coisa muda, e é o que a tela compara para saber se precisa reler a árvore.
 */
const bases = new WeakMap<Projeto, { desde: string; files: Map<string, string> }>();

export function alteracoes(project: Projeto): Alteracoes {
  const agora = project.snapshot();
  let base = bases.get(project);
  if (!base) { base = { desde: new Date().toISOString(), files: agora.files }; bases.set(project, base); }
  const mudancas: Alteracao[] = [];
  for (const [path, sig] of agora.files) {
    const antes = base.files.get(path);
    if (antes === undefined) mudancas.push({ path, estado: 'novo', sig });
    else if (antes !== sig) mudancas.push({ path, estado: 'alterado', sig });
  }
  if (!agora.truncated) for (const [path, sig] of base.files) if (!agora.files.has(path)) mudancas.push({ path, estado: 'removido', sig });
  mudancas.sort((a, b) => a.path.localeCompare(b.path));
  const h = createHash('sha256');
  for (const [path, sig] of [...agora.files].sort(([a], [b]) => a.localeCompare(b))) h.update(`${path}\0${sig}\0`);
  return { assinatura: h.digest('hex').slice(0, 16), desde: base.desde, truncado: agora.truncated, mudancas: mudancas.slice(0, 200) };
}
