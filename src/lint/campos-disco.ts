import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

import { conferirProcesso, type AchadoDeCampo, type Leitor } from './campos.js';

/** Um leitor sobre o disco, a partir da raiz do projeto, com cache: cada processo olha as mesmas pastas de formulário. */
export function leitorDeDisco(raiz: string): Leitor {
  const textos = new Map<string, string | undefined>(), bytes = new Map<string, Buffer | undefined>(), pastas = new Map<string, string[]>();
  const abs = (c: string): string => join(raiz, ...c.split('/'));
  return {
    texto(c) { if (!textos.has(c)) { try { textos.set(c, readFileSync(abs(c), 'utf8')); } catch { textos.set(c, undefined); } } return textos.get(c); },
    bytes(c) { if (!bytes.has(c)) { try { bytes.set(c, readFileSync(abs(c))); } catch { bytes.set(c, undefined); } } return bytes.get(c); },
    listar(p) { if (!pastas.has(p)) { try { pastas.set(p, readdirSync(abs(p))); } catch { pastas.set(p, []); } } return pastas.get(p)!; },
  };
}

const IGNORADAS = new Set(['node_modules', 'dist', 'target']);

/** Os `.process` do projeto (caminhos relativos à raiz, com `/`), sem pastas ocultas. */
export function processosDoProjeto(raiz: string): string[] {
  const saida: string[] = [];
  const ande = (dir: string): void => {
    let entradas;
    try { entradas = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entradas) {
      if (e.name.startsWith('.') || IGNORADAS.has(e.name)) continue;
      const caminho = join(dir, e.name);
      if (e.isDirectory()) ande(caminho);
      else if (/\.process$/i.test(e.name)) saida.push(relative(raiz, caminho).split(sep).join('/'));
    }
  };
  if (existsSync(raiz)) ande(raiz);
  return saida.sort();
}

/**
 * Confere os campos dos processos do projeto. Só entram os processos que o escopo toca: o `.process`, um de seus scripts ou um arquivo
 * da pasta do formulário dele (sem escopo, todos). Os achados voltam com o caminho absoluto do script.
 */
export function conferirCamposNoDisco(raiz: string, escopo?: ReadonlySet<string>): { achados: AchadoDeCampo[]; processos: number } {
  const leitor = leitorDeDisco(raiz);
  const dentro = (c: string): boolean => escopo === undefined || escopo.has(resolve(raiz, c));
  const achados: AchadoDeCampo[] = [];
  let processos = 0;
  for (const processo of processosDoProjeto(raiz)) {
    const r = conferirProcesso(leitor, processo);
    const base = /^(.*?)workflow\//.exec(processo)?.[1] ?? '';
    const tocaForm = r.pastaDoForm !== undefined && escopo !== undefined && [...escopo].some((a) => a.startsWith(resolve(raiz, `${base}forms/${r.pastaDoForm}`) + sep));
    if (!(dentro(processo) || r.scripts.some(dentro) || tocaForm)) continue;
    if (r.pastaDoForm !== undefined) processos++;
    for (const a of r.achados) achados.push({ ...a, arquivo: resolve(raiz, a.arquivo) });
  }
  return { achados, processos };
}
