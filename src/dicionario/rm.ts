import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { ErroFluigctl } from '../errors.js';
import { arquivoDeDados, normalizar } from './dados.js';

export interface ColunaRm { coluna: string; descricao: string }
export interface TabelaRm { tabela: string; descricao: string; colunas: ColunaRm[] }
export interface LigacaoRm { mestre: string; filha: string; camposMestre: string[]; camposFilha: string[] }

/** Estrutura mínima do que usamos do node:sqlite, para não puxar o módulo na carga do CLI. */
interface Banco {
  prepare(sql: string): { all(...p: unknown[]): unknown[] };
}

let banco: Banco | undefined;

/**
 * Abre o dicionário do RM. O SQLite do repositório vai comprimido; na primeira vez é descomprimido para
 * `$XDG_STATE_HOME/fluigctl/dicionario/rm-<hash>.db` (~20 MB), onde fica para as próximas consultas.
 */
async function abrir(): Promise<Banco> {
  if (banco) return banco;
  const compactado = readFileSync(arquivoDeDados('dicionario/rm.db.gz'));
  const hash = createHash('sha256').update(compactado).digest('hex').slice(0, 12);
  const estado = process.env['XDG_STATE_HOME'] || join(homedir(), '.local', 'state');
  const pasta = join(estado, 'fluigctl', 'dicionario');
  const arquivo = join(pasta, `rm-${hash}.db`);
  if (!existsSync(arquivo)) {
    mkdirSync(pasta, { recursive: true });
    const temporario = `${arquivo}.${process.pid}.tmp`;
    writeFileSync(temporario, gunzipSync(compactado));
    renameSync(temporario, arquivo);
  }
  let sqlite: typeof import('node:sqlite');
  try {
    sqlite = await import('node:sqlite');
  } catch {
    throw new ErroFluigctl('o dicionário do RM precisa do módulo node:sqlite (Node 22.13 ou mais novo).', 2);
  }
  banco = new sqlite.DatabaseSync(arquivo, { readOnly: true }) as unknown as Banco;
  return banco;
}

const lista = (campos: string | null): string[] => (campos ?? '').split(',').map((c) => c.trim()).filter(Boolean);

export async function tabelaRm(nome: string): Promise<TabelaRm | undefined> {
  const linhas = (await abrir()).prepare('SELECT TABELA, COLUNA, DESCRICAO FROM GDIC WHERE TABELA = ? ORDER BY COLUNA').all(nome.trim().toUpperCase()) as Array<{ TABELA: string; COLUNA: string; DESCRICAO: string | null }>;
  if (linhas.length === 0) return undefined;
  return {
    tabela: linhas[0]!.TABELA,
    descricao: linhas.find((l) => l.COLUNA === '#')?.DESCRICAO ?? '',
    colunas: linhas.filter((l) => l.COLUNA !== '#').map((l) => ({ coluna: l.COLUNA, descricao: l.DESCRICAO ?? '' })),
  };
}

/** Ligações em que a tabela é mestre ou filha. */
export async function ligacoesRm(nome: string): Promise<LigacaoRm[]> {
  const t = nome.trim().toUpperCase();
  const linhas = (await abrir()).prepare('SELECT MASTERTABLE, CHILDTABLE, MASTERFIELD, CHILDFIELD FROM GLINKSREL WHERE MASTERTABLE = ? OR CHILDTABLE = ? ORDER BY MASTERTABLE, CHILDTABLE').all(t, t) as Array<{ MASTERTABLE: string; CHILDTABLE: string; MASTERFIELD: string | null; CHILDFIELD: string | null }>;
  return linhas
    .filter((l) => l.MASTERTABLE && l.CHILDTABLE)
    .map((l) => ({ mestre: l.MASTERTABLE, filha: l.CHILDTABLE, camposMestre: lista(l.MASTERFIELD), camposFilha: lista(l.CHILDFIELD) }));
}

export interface BuscaRm {
  tabelas: Array<{ nome: string; descricao: string }>;
  colunas: Array<{ tabela: string; coluna: string; descricao: string }>;
}

export async function buscarRm(texto: string, limite = 30): Promise<BuscaRm> {
  const termo = normalizar(texto.trim());
  if (!termo) return { tabelas: [], colunas: [] };
  const db = await abrir();
  const linhas = db.prepare('SELECT TABELA, COLUNA, DESCRICAO FROM GDIC').all() as Array<{ TABELA: string; COLUNA: string; DESCRICAO: string | null }>;
  const pontos = (nome: string, descricao: string): number => {
    const n = normalizar(nome);
    if (n === termo) return 100;
    if (n.startsWith(termo)) return 60;
    if (n.includes(termo)) return 40;
    return normalizar(descricao).includes(termo) ? 10 : 0;
  };
  const tabelas: Array<{ p: number; nome: string; descricao: string }> = [];
  const colunas: Array<{ p: number; tabela: string; coluna: string; descricao: string }> = [];
  for (const l of linhas) {
    const descricao = l.DESCRICAO ?? '';
    if (l.COLUNA === '#') {
      const p = pontos(l.TABELA, descricao);
      if (p > 0) tabelas.push({ p, nome: l.TABELA, descricao });
    } else {
      const p = pontos(l.COLUNA, descricao);
      if (p > 0) colunas.push({ p, tabela: l.TABELA, coluna: l.COLUNA, descricao });
    }
  }
  tabelas.sort((a, b) => b.p - a.p || a.nome.localeCompare(b.nome));
  colunas.sort((a, b) => b.p - a.p || a.tabela.localeCompare(b.tabela) || a.coluna.localeCompare(b.coluna));
  return {
    tabelas: tabelas.slice(0, limite).map(({ nome, descricao }) => ({ nome, descricao })),
    colunas: colunas.slice(0, limite).map(({ tabela, coluna, descricao }) => ({ tabela, coluna, descricao })),
  };
}

/** Todas as tabelas do dicionário, com a descrição (a linha `#`): a lista que a tela guarda para o autocomplete. */
export async function listarTabelasRm(): Promise<Array<{ nome: string; descricao: string }>> {
  const linhas = (await abrir()).prepare("SELECT TABELA, MAX(CASE WHEN COLUNA = '#' THEN DESCRICAO END) AS DESCRICAO FROM GDIC GROUP BY TABELA ORDER BY TABELA").all() as Array<{ TABELA: string; DESCRICAO: string | null }>;
  return linhas.map((l) => ({ nome: l.TABELA, descricao: l.DESCRICAO ?? '' }));
}
