import { parseArgs } from 'node:util';

import { buscarFluig, dominiosFluig, tabelaFluig, type TabelaFluig } from '../dicionario/fluig.js';
import { buscarRm, ligacoesRm, tabelaRm } from '../dicionario/rm.js';
import { ErroFluigctl } from '../errors.js';
import { paraJson, paraTexto, type Tabela } from '../rm/tabela.js';

export const USO_DB = `  fluigctl db fluig search <texto> [--limit N] [--domain D] [--json]
  fluigctl db fluig table <TABELA> [--json]
  fluigctl db fluig domains [--json]
  fluigctl db rm search <texto> [--limit N] [--json]
  fluigctl db rm table <TABELA> [--json]
      dicionário offline do banco do Fluig (333 tabelas) e do RM (GDIC e GLINKSREL): procura tabelas e
      colunas por nome ou descrição, e mostra uma tabela com colunas, chaves e relações. Não fala com
      servidor nenhum. A origem dos dados está em data/dicionario/ORIGEM.md`;

const uso = 'uso: fluigctl db <fluig|rm> <search|table|domains> ...';

function tabela(colunas: string[], linhas: Array<Record<string, unknown>>): string {
  return paraTexto({ colunas, linhas } satisfies Tabela, 70);
}

function descreverFluig(t: TabelaFluig): string {
  const partes = [
    `${t.name}  (${t.domain})`,
    t.purpose,
    `Chave primária: ${t.primaryKey.join(', ') || '(não informada)'}`,
    ...(t.keyNotes ? [`Chaves: ${t.keyNotes}`] : []),
    ...(t.notes ? [`Observações: ${t.notes}`] : []),
    '',
    tabela(['COLUNA', 'TIPO', 'SIGNIFICADO'], t.columns.map((c) => ({ COLUNA: c.name, TIPO: c.type, SIGNIFICADO: c.purpose + (c.values ? ` [${c.values}]` : '') }))),
  ];
  if (t.relationships.length > 0) {
    partes.push('Relações:', tabela(['PARA', 'DE', 'ATÉ', 'CARD.', 'STATUS'], t.relationships.map((r) => ({ PARA: r.toTable, DE: r.fromCols.join(','), ATÉ: r.toCols.join(','), 'CARD.': r.cardinality, STATUS: r.status }))));
  }
  return partes.join('\n');
}

export async function comandoDb(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { limit: { type: 'string' }, domain: { type: 'string' }, json: { type: 'boolean', default: false } },
  });
  const [base, acao, ...resto] = positionals;
  if ((base !== 'fluig' && base !== 'rm') || !acao) throw new ErroFluigctl(uso, 2);
  const limite = values.limit === undefined ? 30 : Number(values.limit);
  if (!Number.isInteger(limite) || limite < 1 || limite > 500) throw new ErroFluigctl('--limit tem que ser um número inteiro de 1 a 500.', 2);
  if (values.domain !== undefined && base !== 'fluig') throw new ErroFluigctl('--domain só existe no dicionário do Fluig.', 2);
  const texto = resto.join(' ').trim();

  if (acao === 'domains') {
    if (base !== 'fluig') throw new ErroFluigctl('domains só existe no dicionário do Fluig.', 2);
    const linhas = dominiosFluig().map((d) => ({ DOMINIO: d.dominio, TABELAS: d.tabelas }));
    console.log(values.json ? paraJson({ colunas: ['DOMINIO', 'TABELAS'], linhas }).trimEnd() : tabela(['DOMINIO', 'TABELAS'], linhas).trimEnd());
    return;
  }

  if (acao === 'search') {
    if (!texto) throw new ErroFluigctl('uso: fluigctl db <fluig|rm> search <texto>', 2);
    const r = base === 'fluig' ? buscarFluig(texto, limite, values.domain) : await buscarRm(texto, limite);
    if (values.json) { console.log(JSON.stringify(r, null, 2)); return; }
    if (r.tabelas.length + r.colunas.length === 0) { console.log(`Nada encontrado para "${texto}".`); return; }
    if (r.tabelas.length > 0) console.log(`Tabelas\n${tabela(['TABELA', 'DESCRIÇÃO'], r.tabelas.map((t) => ({ TABELA: t.nome, DESCRIÇÃO: t.descricao }))).trimEnd()}\n`);
    if (r.colunas.length > 0) console.log(`Colunas\n${tabela(['TABELA', 'COLUNA', 'DESCRIÇÃO'], r.colunas.map((c) => ({ TABELA: c.tabela, COLUNA: c.coluna, DESCRIÇÃO: c.descricao }))).trimEnd()}`);
    return;
  }

  if (acao === 'table') {
    if (!texto || /\s/.test(texto)) throw new ErroFluigctl('uso: fluigctl db <fluig|rm> table <TABELA>', 2);
    if (base === 'fluig') {
      const t = tabelaFluig(texto);
      if (!t) throw new ErroFluigctl(`a tabela ${texto} não está no dicionário do Fluig. Procure com: fluigctl db fluig search ${texto}`, 6);
      console.log(values.json ? JSON.stringify(t, null, 2) : descreverFluig(t).trimEnd());
      return;
    }
    const t = await tabelaRm(texto);
    if (!t) throw new ErroFluigctl(`a tabela ${texto} não está no dicionário do RM. Procure com: fluigctl db rm search ${texto}`, 6);
    const ligacoes = await ligacoesRm(t.tabela);
    if (values.json) { console.log(JSON.stringify({ ...t, ligacoes }, null, 2)); return; }
    console.log([
      `${t.tabela}  ${t.descricao}`, '',
      tabela(['COLUNA', 'DESCRIÇÃO'], t.colunas.map((c) => ({ COLUNA: c.coluna, DESCRIÇÃO: c.descricao }))).trimEnd(),
      ...(ligacoes.length > 0 ? ['', 'Ligações (mestre → filha):', tabela(['MESTRE', 'FILHA', 'CAMPOS (MESTRE)', 'CAMPOS (FILHA)'], ligacoes.map((l) => ({ MESTRE: l.mestre, FILHA: l.filha, 'CAMPOS (MESTRE)': l.camposMestre.join(','), 'CAMPOS (FILHA)': l.camposFilha.join(',') }))).trimEnd()] : []),
    ].join('\n'));
    return;
  }
  throw new ErroFluigctl(uso, 2);
}
