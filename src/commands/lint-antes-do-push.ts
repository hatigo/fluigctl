import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { conferirCamposNoDisco } from '../lint/campos-disco.js';
import { lintarArquivo, type Achado, type Classe } from '../lint/lint.js';
import { raizDoRepositorio } from './changed.js';
import { prefixoDosScripts } from '../push/process-source.js';

/**
 * O `lint` como aviso antes de publicar: confere só os arquivos que o `push` vai enviar e mostra o que achou, sem bloquear
 * (o código antigo tem milhares de erros de ES5; bloquear tornaria o push inutilizável). O erro de ES5 só aparece quando o
 * Fluig executa o script, e um interruptor de teste ligado já desligou validações em homologação: ver antes custa nada.
 */
export interface Conferencia { conferidos: number; achados: Achado[] }
const MAX_MOSTRADOS = 10;

type Entrada = { arquivo: string; classe: Classe };

const OPCOES = {
  server: { type: 'string', short: 's' }, workflow: { type: 'string' }, description: { type: 'string' }, 'document-id': { type: 'string' },
  'parent-id': { type: 'string' }, 'dataset-name': { type: 'string' }, 'persistence-type': { type: 'string' }, 'sem-tabela': { type: 'boolean' }, 'description-field': { type: 'string' },
  principal: { type: 'string' }, 'save-export': { type: 'string' }, base: { type: 'string' }, 'save-xml': { type: 'string' }, name: { type: 'string' },
  'dry-run': { type: 'boolean' }, create: { type: 'boolean' }, 'no-release': { type: 'boolean' }, 'new-version': { type: 'boolean' }, 'keep-version': { type: 'boolean' },
} as const;

function arquivosDaPasta(pasta: string): string[] {
  const saida: string[] = [];
  for (const e of readdirSync(pasta, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const caminho = join(pasta, e.name);
    if (e.isDirectory()) saida.push(...arquivosDaPasta(caminho));
    else if (/\.(js|html?)$/i.test(e.name) && !/\.min\.js$/i.test(e.name)) saida.push(caminho);
  }
  return saida;
}

/** Os scripts de um processo: `<pasta>/scripts/<prefixo>.<evento>.js`. */
function scriptsDe(pastaScripts: string, prefixo: string): Entrada[] {
  if (!existsSync(pastaScripts)) return [];
  return readdirSync(pastaScripts).filter((n) => n.startsWith(`${prefixo}.`) && n.endsWith('.js')).sort().map((n) => ({ arquivo: join(pastaScripts, n), classe: 'rhino' as const }));
}

/** Os arquivos que o `push <tipo>` vai publicar e como conferir cada um. Tipo sem código a conferir (widget, layout, sentença) devolve vazio. */
export async function arquivosDoPush(tipo: string, argv: string[]): Promise<Entrada[]> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, strict: false, options: OPCOES });
  const alvo = positionals[0];
  if (!alvo) return [];
  if (tipo === 'dataset' || tipo === 'event' || tipo === 'mechanism') {
    return existsSync(alvo) && statSync(alvo).isFile() ? [{ arquivo: alvo, classe: 'rhino' }] : [];
  }
  if (tipo === 'process') {
    const workflow = typeof values.workflow === 'string' ? values.workflow : 'workflow';
    const { prefixo } = await prefixoDosScripts(workflow, alvo);
    return scriptsDe(join(workflow, 'scripts'), prefixo);
  }
  if (tipo === 'diagram') {
    if (!existsSync(alvo)) return [];
    const abs = resolve(alvo);
    return [{ arquivo: alvo, classe: 'diagrama' }, ...scriptsDe(join(dirname(dirname(abs)), 'scripts'), basename(abs).replace(/\.process$/i, ''))];
  }
  if (tipo === 'form') {
    if (!existsSync(alvo) || !statSync(alvo).isDirectory()) return [];
    return arquivosDaPasta(alvo).map((arquivo) => {
      const rel = relative(alvo, arquivo).split(sep);
      return { arquivo, classe: /\.html?$/i.test(arquivo) ? 'html' : rel.length > 1 && rel[rel.length - 2] === 'events' ? 'rhino' : 'cliente' } satisfies Entrada;
    });
  }
  return [];
}

export function conferir(entradas: readonly Entrada[]): Conferencia {
  const achados: Achado[] = [];
  for (const { arquivo, classe } of entradas) {
    for (const a of lintarArquivo(arquivo, readFileSync(arquivo, 'utf8'), classe)) achados.push({ ...a, arquivo });
  }
  return { conferidos: entradas.length, achados };
}

/** Mostra o que achou (no erro padrão, para não sujar a saída do push) e devolve a conferência. Nunca bloqueia nem lança. */
export async function lintAntesDoPush(tipo: string, argv: string[], escrever: (linha: string) => void = (l) => { console.error(l); }): Promise<Conferencia> {
  let c: Conferencia;
  try {
    const entradas = await arquivosDoPush(tipo, argv);
    c = conferir(entradas);
    // O que cruza arquivos: o campo que um script usa contra o formulário do processo, só nos processos que este push toca.
    let raiz = process.cwd();
    try { raiz = raizDoRepositorio(raiz); } catch { /* fora de um repositório git: a pasta atual */ }
    const escopo = new Set(entradas.map((e) => resolve(e.arquivo)));
    for (const a of conferirCamposNoDisco(raiz, escopo).achados) c.achados.push({ arquivo: relative(process.cwd(), a.arquivo).split(sep).join('/'), linha: a.linha, coluna: a.coluna, regra: a.regra, severidade: a.severidade, mensagem: a.mensagem });
  } catch { return { conferidos: 0, achados: [] }; }
  if (c.achados.length === 0) return c;
  const erros = c.achados.filter((a) => a.severidade === 'erro').length;
  // Só cabem 10 linhas: os erros vão primeiro, senão uma dezena de avisos de const os esconderia.
  const ordenados = [...c.achados.filter((a) => a.severidade === 'erro'), ...c.achados.filter((a) => a.severidade !== 'erro')];
  escrever(`lint: ${erros} erro(s) e ${c.achados.length - erros} aviso(s) em ${c.conferidos} arquivo(s) que vão ser publicados. Não bloqueia; confira (--no-lint para não conferir):`);
  for (const a of ordenados.slice(0, MAX_MOSTRADOS)) escrever(`  ${a.arquivo}:${a.linha}:${a.coluna}  ${a.severidade}  ${a.regra}  ${a.mensagem}`);
  if (c.achados.length > MAX_MOSTRADOS) escrever(`  ... mais ${c.achados.length - MAX_MOSTRADOS}: rode fluigctl lint <arquivo> para ver todos`);
  return c;
}
