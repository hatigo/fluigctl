import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

import { arquivoDeDados, normalizar } from './dados.js';

export interface ColunaFluig { name: string; type: string; purpose: string; values: string; confidence: string; semanticType: string }
export interface RelacaoFluig { toTable: string; fromCols: string[]; toCols: string[]; cardinality: string; kind: string; status: string; description: string }
export interface TabelaFluig {
  name: string; domain: string; purpose: string; keyNotes: string; notes: string;
  primaryKey: string[]; columns: ColunaFluig[]; relationships: RelacaoFluig[];
}

let cache: TabelaFluig[] | undefined;

/** O dicionário das tabelas do Fluig (`data/dicionario/fluig.json.gz`), lido uma vez por processo. */
export function carregarFluig(): TabelaFluig[] {
  cache ??= (JSON.parse(gunzipSync(readFileSync(arquivoDeDados('dicionario/fluig.json.gz'))).toString('utf8')) as TabelaFluig[])
    .map((t) => ({ ...t, relationships: t.relationships ?? [] }));
  return cache;
}

export function tabelaFluig(nome: string): TabelaFluig | undefined {
  const alvo = nome.trim().toUpperCase();
  return carregarFluig().find((t) => t.name.toUpperCase() === alvo);
}

export interface BuscaFluig {
  tabelas: Array<{ nome: string; dominio: string; descricao: string }>;
  colunas: Array<{ tabela: string; coluna: string; tipo: string; descricao: string }>;
}

/** Pontua o nome (exato > começa > contém) e, com menos peso, a descrição. */
function pontos(nome: string, descricao: string, termo: string): number {
  const n = normalizar(nome);
  if (n === termo) return 100;
  if (n.startsWith(termo)) return 60;
  if (n.includes(termo)) return 40;
  return normalizar(descricao).includes(termo) ? 10 : 0;
}

export function buscarFluig(texto: string, limite = 30, dominio?: string): BuscaFluig {
  const termo = normalizar(texto.trim());
  if (!termo) return { tabelas: [], colunas: [] };
  const tabelas = carregarFluig().filter((t) => dominio === undefined || t.domain === dominio);
  const porTabela = tabelas
    .map((t) => ({ t, p: pontos(t.name, t.purpose, termo) }))
    .filter((x) => x.p > 0)
    .sort((a, b) => b.p - a.p || a.t.name.localeCompare(b.t.name))
    .slice(0, limite)
    .map(({ t }) => ({ nome: t.name, dominio: t.domain, descricao: t.purpose }));
  const colunas = tabelas
    .flatMap((t) => t.columns.map((c) => ({ t, c, p: pontos(c.name, c.purpose, termo) })))
    .filter((x) => x.p > 0)
    .sort((a, b) => b.p - a.p || a.t.name.localeCompare(b.t.name) || a.c.name.localeCompare(b.c.name))
    .slice(0, limite)
    .map(({ t, c }) => ({ tabela: t.name, coluna: c.name, tipo: c.type, descricao: c.purpose }));
  return { tabelas: porTabela, colunas };
}

export function dominiosFluig(): Array<{ dominio: string; tabelas: number }> {
  const contagem = new Map<string, number>();
  for (const t of carregarFluig()) contagem.set(t.domain, (contagem.get(t.domain) ?? 0) + 1);
  return [...contagem].map(([dominio, tabelas]) => ({ dominio, tabelas })).sort((a, b) => b.tabelas - a.tabelas || a.dominio.localeCompare(b.dominio));
}

/** O dicionário em formato enxuto para a tela: nome, descrição e, por tabela, as colunas com tipo e significado. */
export function fluigParaTela(): Array<{ n: string; d: string; dom: string; pk: string[]; c: Array<[string, string, string]> }> {
  return carregarFluig().map((t) => ({ n: t.name, d: t.purpose, dom: t.domain, pk: t.primaryKey, c: t.columns.map((c): [string, string, string] => [c.name, c.type, c.purpose]) }));
}
