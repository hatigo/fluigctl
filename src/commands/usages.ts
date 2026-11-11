import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { ErroFluigctl } from '../errors.js';
import { categoriaDoArquivo, IndiceDoProjeto, usosEmArvore, type ArquivoLido, type NoDeUso, type Uso } from '../usages/usos.js';

export const USO_USAGES = `  fluigctl usages <nome> [pasta] [--indireto] [--so-codigo] [--json]
      onde um dataset, uma sentença do RM (pelo código), um mecanismo ou um processo é usado no código do projeto:
      datasets, formulários, scripts de workflow, eventos, diagramas e widgets. No JS, o nome numa chamada
      getDataset("...") é "chamada", dentro de log.* ou throw é "mensagem" (cita, não usa) e num comentário é
      "comentario"; o resto é busca de texto. --so-codigo esconde mensagens e comentários. --indireto
      segue quem usa os datasets que usam o nome (o que quebra se a sentença mudar). Só lê o repositório local;
      um nome montado por concatenação ou guardado em variável não é visto`;

const EXTENSOES = /\.(js|html?|process|sql|xml|json|ftl)$/i;
const IGNORADAS = new Set(['node_modules', 'dist', 'target']);
const MAX_BYTES = 2 * 1024 * 1024;
const PROFUNDIDADE_INDIRETA = 4;

function listar(pasta: string): string[] {
  const saida: string[] = [];
  for (const e of readdirSync(pasta, { withFileTypes: true })) {
    if (IGNORADAS.has(e.name) || e.name.startsWith('.')) continue;
    const caminho = join(pasta, e.name);
    if (e.isDirectory()) saida.push(...listar(caminho));
    else if (EXTENSOES.test(e.name) && !/\.min\.js$/i.test(e.name)) saida.push(caminho);
  }
  return saida;
}

/** Lê os arquivos de texto do projeto. O diagrama do Studio é latin1; o resto, UTF-8. */
export function lerProjeto(raiz: string): { arquivos: ArquivoLido[]; ignorados: number } {
  const arquivos: ArquivoLido[] = [];
  let ignorados = 0;
  for (const caminho of listar(raiz)) {
    if (statSync(caminho).size > MAX_BYTES) { ignorados++; continue; }
    const bruto = readFileSync(caminho);
    if (bruto.includes(0)) { ignorados++; continue; }
    arquivos.push({ caminho: relative(raiz, caminho).split(sep).join('/'), texto: bruto.toString(/\.process$/i.test(caminho) ? 'latin1' : 'utf8') });
  }
  return { arquivos, ignorados };
}

const RUIDO = new Set(['mensagem', 'comentario']);

function imprimirUsos(usos: Uso[], recuo: string, soCodigo: boolean): void {
  const porCategoria = new Map<string, Uso[]>();
  for (const u of usos) {
    if (soCodigo && RUIDO.has(u.tipo)) continue;
    const c = categoriaDoArquivo(u.arquivo);
    porCategoria.set(c, [...(porCategoria.get(c) ?? []), u]);
  }
  for (const [categoria, lista] of [...porCategoria].sort((a, b) => a[0].localeCompare(b[0]))) {
    console.log(`${recuo}${categoria}`);
    for (const u of lista) console.log(`${recuo}  ${u.arquivo}:${u.linha}  ${u.tipo.padEnd(10)} ${u.trecho}`);
  }
}

function resumo(usos: Uso[]): string {
  const conta = (t: string): number => usos.filter((u) => u.tipo === t).length;
  const partes = [['chamada', 'chamadas'], ['texto', 'textos'], ['mensagem', 'mensagens de log ou erro'], ['comentario', 'comentários']] as const;
  return partes.filter(([t]) => conta(t) > 0).map(([t, rotulo]) => `${conta(t)} ${t === 'chamada' && conta(t) === 1 ? 'chamada' : rotulo}`).join(', ');
}

function imprimirNo(no: NoDeUso, nivel: number, soCodigo: boolean): void {
  const recuo = '  '.repeat(nivel);
  const visiveis = no.usos.filter((u) => !(soCodigo && RUIDO.has(u.tipo)));
  const arquivos = new Set(visiveis.map((u) => u.arquivo)).size;
  console.log(`${nivel === 0 ? '' : '\n'}${recuo}${nivel === 0 ? '' : 'por meio de '}${no.nome}${no.definidoEm.length ? `  (definido em ${no.definidoEm.join(', ')})` : ''}`);
  console.log(`${recuo}  ${visiveis.length === 0 ? 'nenhum uso' : `${resumo(visiveis)} em ${arquivos} arquivo(s)`}`);
  imprimirUsos(no.usos, `${recuo}  `, soCodigo);
  for (const i of no.indiretos) imprimirNo(i, nivel + 1, soCodigo);
}

export function comandoUsages(argv: string[]): void {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { indireto: { type: 'boolean', default: false }, 'so-codigo': { type: 'boolean', default: false }, json: { type: 'boolean', default: false } } });
  const [nome, pasta] = positionals;
  if (!nome || positionals.length > 2) throw new ErroFluigctl(`uso: fluigctl usages <nome> [pasta] [--indireto] [--so-codigo] [--json]`, 2);
  if (/\s/.test(nome) || nome.length > 200) throw new ErroFluigctl('o nome é um dataset, um código de sentença, um mecanismo ou um processo: sem espaços', 2);
  const raiz = resolve(pasta ?? '.');
  try { if (!statSync(raiz).isDirectory()) throw new Error(); } catch { throw new ErroFluigctl(`não encontrei a pasta ${pasta ?? '.'}`, 3); }
  const { arquivos, ignorados } = lerProjeto(raiz);
  const indice = new IndiceDoProjeto(arquivos);
  const arvore = usosEmArvore(indice, nome, values.indireto ? PROFUNDIDADE_INDIRETA : 1);
  const dinamicas = indice.dinamicas();
  if (values.json) {
    console.log(JSON.stringify({ ...arvore, arquivosLidos: arquivos.length, chamadasDinamicas: dinamicas }, null, 2));
    return;
  }
  imprimirNo(arvore, 0, values['so-codigo']);
  if (arvore.usos.length === 0 && arvore.definidoEm.length === 0) {
    console.log(`\nnenhum uso de "${nome}" em ${arquivos.length} arquivo(s). Confira o nome (é sensível a maiúsculas).`);
  }
  if (dinamicas.length > 0) {
    const mostra = dinamicas.slice(0, 5).map((d) => `${d.arquivo}:${d.linha}`).join(', ');
    console.log(`\naviso: ${dinamicas.length} chamada(s) de getDataset com o nome em variável (não dá para saber qual dataset): ${mostra}${dinamicas.length > 5 ? ', ...' : ''}. Um uso por aí não aparece acima.`);
  }
  console.error(`${arquivos.length} arquivo(s) lido(s)${ignorados ? `, ${ignorados} ignorado(s) (binário ou maior que 2 MB)` : ''}`);
}
