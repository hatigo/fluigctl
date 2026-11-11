import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import type { IndiceLocal } from './plano.js';

const IGNORADAS = new Set(['node_modules', 'dist', 'target']);

/** O que o repositório tem de código publicável: datasets, eventos, mecanismos, scripts de workflow e diagramas. Pastas ocultas ficam de fora. */
export function indexarLocal(raiz: string): IndiceLocal {
  const indice: IndiceLocal = { datasets: new Map(), eventos: new Map(), mecanismos: new Map(), scripts: new Map(), diagramas: new Map() };
  const soma = (m: Map<string, string[]>, nome: string, caminho: string): void => { m.set(nome, [...(m.get(nome) ?? []), caminho]); };
  const ande = (dir: string): void => {
    let entradas;
    try { entradas = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entradas) {
      if (e.name.startsWith('.') || IGNORADAS.has(e.name)) continue;
      const abs = join(dir, e.name);
      if (e.isDirectory()) { ande(abs); continue; }
      const partes = relative(raiz, abs).split(sep);
      const caminho = partes.join('/');
      const pai = partes[partes.length - 2], avo = partes[partes.length - 3];
      if (/\.process$/i.test(e.name)) {
        let id: string | undefined;
        try { id = /<bpmn2:BpmnProcess id="([^"]*)"/.exec(readFileSync(abs, 'latin1'))?.[1]; } catch { id = undefined; }
        if (id) indice.diagramas.set(id, caminho);
        continue;
      }
      if (!/\.js$/i.test(e.name)) continue;
      const stem = e.name.replace(/\.js$/i, '');
      if (pai === 'scripts' && avo === 'workflow') indice.scripts.set(stem, caminho);
      else if (partes.includes('forms') || partes.includes('wcm')) continue;
      else if (partes.slice(0, -1).includes('datasets')) soma(indice.datasets, stem, caminho);
      else if (pai === 'events') soma(indice.eventos, stem, caminho);
      else if (pai === 'mechanisms') soma(indice.mecanismos, stem, caminho);
    }
  };
  ande(raiz);
  return indice;
}

export const lerArquivoLocal = (raiz: string) => (caminho: string): string | undefined => { try { return readFileSync(join(raiz, ...caminho.split('/')), 'utf8'); } catch { return undefined; } };
