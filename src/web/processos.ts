import type { openProject } from './project.js';

type Projeto = ReturnType<typeof openProject>;
export interface ArquivoDoProcesso { path: string; nome: string; tipo: 'diagrama' | 'script' }
export interface ProcessoDaTela { chave: string; id: string; nome: string; temDiagrama: boolean; arquivos: ArquivoDoProcesso[] }
export interface ProcessosDaTela { processos: ProcessoDaTela[]; truncado: boolean }

const entidades = (texto: string): string =>
  texto.replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Id e nome do processo, lidos da linha BpmnProcess do `.process` (sem interpretar o resto do XML). */
function identificar(projeto: Projeto, caminho: string): { id: string; nome: string } | undefined {
  try {
    const arquivo = projeto.diagramFile(caminho);
    if (arquivo.kind !== 'text') return undefined;
    const tag = /<bpmn2:BpmnProcess\b[^>]*>/.exec(arquivo.content)?.[0];
    if (!tag) return undefined;
    const attr = (n: string) => new RegExp(`\\s${n}="([^"]*)"`).exec(tag)?.[1];
    return { id: entidades(attr('id') ?? ''), nome: entidades(attr('name') ?? '') };
  } catch { return undefined; }
}

const listar = (projeto: Projeto, pasta: string) => {
  try { return projeto.tree(pasta); } catch { return { entries: [], truncated: false }; }
};

/**
 * Os arquivos de cada processo, só para a tela agrupar o que já existe no disco: o diagrama `workflow/diagrams/<nome>.process` e os
 * scripts `workflow/scripts/<nome>.<evento>.js` (o prefixo é o nome do arquivo do diagrama, como o Studio e o push usam). Nada é movido
 * nem lido além do cabeçalho do diagrama; scripts sem diagrama viram um processo à parte, para não sumirem. O formulário não entra: o
 * `.process` só guarda o número dele no servidor, e a pasta local não diz a qual processo pertence.
 */
export function processosDoProjeto(projeto: Projeto): ProcessosDaTela {
  const diagramas = listar(projeto, 'workflow/diagrams'), scripts = listar(projeto, 'workflow/scripts');
  const porChave = new Map<string, ProcessoDaTela>();
  for (const e of diagramas.entries) {
    if (e.kind !== 'file' || !e.name.endsWith('.process')) continue;
    const chave = e.name.slice(0, -'.process'.length), info = identificar(projeto, e.path);
    porChave.set(chave, { chave, id: info?.id || chave, nome: info?.nome || '', temDiagrama: true, arquivos: [{ path: e.path, nome: e.name, tipo: 'diagrama' }] });
  }
  const chaves = [...porChave.keys()].sort((a, b) => b.length - a.length);
  for (const e of scripts.entries) {
    if (e.kind !== 'file' || !e.name.endsWith('.js')) continue;
    // O prefixo mais longo vence: "a.b" e "a" podem coexistir.
    const dono = chaves.find((c) => e.name.startsWith(`${c}.`)) ?? e.name.slice(0, -'.js'.length).replace(/\.[^.]*$/, '');
    if (!dono) continue;
    let processo = porChave.get(dono);
    if (!processo) { processo = { chave: dono, id: dono, nome: '', temDiagrama: false, arquivos: [] }; porChave.set(dono, processo); }
    processo.arquivos.push({ path: e.path, nome: e.name.slice(dono.length + 1, -'.js'.length), tipo: 'script' });
  }
  const processos = [...porChave.values()].sort((a, b) => a.chave.localeCompare(b.chave, 'pt-BR'));
  for (const p of processos) p.arquivos.sort((a, b) => (a.tipo === b.tipo ? a.nome.localeCompare(b.nome, 'pt-BR') : a.tipo === 'diagrama' ? -1 : 1));
  return { processos, truncado: diagramas.truncated || scripts.truncated };
}
