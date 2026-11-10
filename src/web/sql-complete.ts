/**
 * Autocomplete da consulta SQL: puro (sem Node nem DOM), roda no navegador e nos testes. `analisar` diz
 * o que está sendo digitado no cursor (uma tabela depois de FROM/JOIN, uma coluna depois de `alias.`, ou
 * uma coluna/palavra solta) e quais tabelas a consulta cita; `sugerir` monta a lista a partir do dicionário.
 */
export interface TabelaDicionario { nome: string; descricao: string }
export interface ColunaDicionario { nome: string; tipo?: string; descricao: string }

export interface TabelaCitada { alias: string; tabela: string }
export type TipoContexto = 'tabela' | 'coluna' | 'palavra' | 'nenhum';
export interface ContextoSql {
  tipo: TipoContexto;
  /** O que já foi digitado da palavra atual. */
  prefixo: string;
  /** Posição onde o prefixo começa: a sugestão substitui de aqui até o cursor. */
  inicio: number;
  /** Em `alias.` o alias (ou nome de tabela) antes do ponto. */
  qualificador?: string;
  tabelas: TabelaCitada[];
}

export interface Sugestao { texto: string; detalhe: string; tipo: 'tabela' | 'coluna' | 'palavra' }

const PALAVRAS = [
  'SELECT', 'DISTINCT', 'TOP', 'FROM', 'WHERE', 'AND', 'OR', 'NOT', 'IN', 'EXISTS', 'BETWEEN', 'LIKE', 'IS NULL', 'IS NOT NULL',
  'INNER JOIN', 'LEFT JOIN', 'RIGHT JOIN', 'FULL JOIN', 'CROSS JOIN', 'ON', 'AS', 'GROUP BY', 'ORDER BY', 'HAVING', 'ASC', 'DESC',
  'UNION', 'UNION ALL', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'COUNT', 'SUM', 'MIN', 'MAX', 'AVG', 'COALESCE', 'ISNULL', 'CAST', 'CONVERT',
  'WITH', 'OVER', 'PARTITION BY', 'ROW_NUMBER', 'NOLOCK',
];
const RESERVADAS = new Set(['where', 'on', 'inner', 'left', 'right', 'full', 'cross', 'join', 'group', 'order', 'having', 'union', 'with', 'set', 'select', 'from', 'outer', 'natural', 'limit', 'offset', 'fetch', 'for', 'option', 'nolock', 'using']);
const CARACTER_DE_NOME = /[A-Za-z0-9_$#]/;

interface Token { tipo: 'palavra' | 'simbolo'; texto: string; inicio: number; fim: number }

/** Quebra o SQL em palavras e símbolos, ignorando comentários e textos entre aspas. */
function tokens(sql: string): Token[] {
  const lista: Token[] = [];
  let i = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    if (c === '-' && sql[i + 1] === '-') { while (i < sql.length && sql[i] !== '\n') i++; continue; }
    if (c === '/' && sql[i + 1] === '*') { const f = sql.indexOf('*/', i + 2); i = f < 0 ? sql.length : f + 2; continue; }
    if (c === "'") { i++; while (i < sql.length) { if (sql[i] === "'") { if (sql[i + 1] === "'") { i += 2; continue; } break; } i++; } i++; lista.push({ tipo: 'simbolo', texto: "''", inicio: i, fim: i }); continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (CARACTER_DE_NOME.test(c)) {
      const inicio = i;
      while (i < sql.length && CARACTER_DE_NOME.test(sql[i]!)) i++;
      lista.push({ tipo: 'palavra', texto: sql.slice(inicio, i), inicio, fim: i });
      continue;
    }
    if (c === '[' || c === '"') { // identificador entre colchetes ou aspas
      const fecha = c === '[' ? ']' : '"';
      const f = sql.indexOf(fecha, i + 1);
      const fim = f < 0 ? sql.length : f + 1;
      lista.push({ tipo: 'palavra', texto: sql.slice(i + 1, f < 0 ? sql.length : f), inicio: i, fim });
      i = fim;
      continue;
    }
    lista.push({ tipo: 'simbolo', texto: c, inicio: i, fim: i + 1 });
    i++;
  }
  return lista;
}

/** Dentro de um comentário ou de um texto entre aspas no cursor? Aí não se sugere nada. */
function dentroDeLiteral(sql: string, cursor: number): boolean {
  let i = 0;
  while (i < cursor) {
    const c = sql[i]!;
    if (c === '-' && sql[i + 1] === '-') { const f = sql.indexOf('\n', i); if (f < 0 || f >= cursor) return true; i = f + 1; continue; }
    if (c === '/' && sql[i + 1] === '*') { const f = sql.indexOf('*/', i + 2); if (f < 0 || f + 2 > cursor) return true; i = f + 2; continue; }
    if (c === "'") { i++; while (i < cursor) { if (sql[i] === "'") { if (sql[i + 1] === "'") { i += 2; continue; } break; } i++; } if (i >= cursor) return true; i++; continue; }
    i++;
  }
  return false;
}

const ultimoNome = (texto: string): string => texto.split('.').pop()!.toUpperCase();

/** As tabelas que a consulta cita em FROM e JOIN, com o alias de cada uma (sem alias, o próprio nome). */
export function tabelasCitadas(sql: string): TabelaCitada[] {
  const t = tokens(sql);
  const achadas: TabelaCitada[] = [];
  const ehPalavra = (x: Token | undefined, texto?: string): boolean => !!x && x.tipo === 'palavra' && (texto === undefined || x.texto.toLowerCase() === texto);
  for (let i = 0; i < t.length; i++) {
    if (!(ehPalavra(t[i], 'from') || ehPalavra(t[i], 'join'))) continue;
    let j = i + 1;
    for (;;) {
      // nome da tabela: dbo.TABELA, db.dbo.TABELA ou só TABELA
      if (!ehPalavra(t[j])) break;
      let nome = t[j]!.texto; j++;
      while (t[j]?.texto === '.' && ehPalavra(t[j + 1])) { nome = t[j + 1]!.texto; j += 2; }
      if (RESERVADAS.has(nome.toLowerCase())) break;
      let alias = nome;
      if (ehPalavra(t[j], 'as') && ehPalavra(t[j + 1])) { alias = t[j + 1]!.texto; j += 2; }
      else if (ehPalavra(t[j]) && !RESERVADAS.has(t[j]!.texto.toLowerCase())) { alias = t[j]!.texto; j++; }
      achadas.push({ alias: alias.toUpperCase(), tabela: nome.toUpperCase() });
      // FROM A, B: a vírgula continua a lista; depois de JOIN ela não
      if (ehPalavra(t[i], 'from') && t[j]?.texto === ',') { j++; continue; }
      break;
    }
  }
  return achadas;
}

export function analisar(sql: string, cursor: number): ContextoSql {
  const tabelas = tabelasCitadas(sql);
  let inicio = cursor;
  while (inicio > 0 && CARACTER_DE_NOME.test(sql[inicio - 1]!)) inicio--;
  const base: ContextoSql = { tipo: 'nenhum', prefixo: sql.slice(inicio, cursor), inicio, tabelas };
  if (dentroDeLiteral(sql, cursor)) return base;

  // alias.coluna
  if (sql[inicio - 1] === '.') {
    let f = inicio - 1;
    let i = f;
    while (i > 0 && CARACTER_DE_NOME.test(sql[i - 1]!)) i--;
    const qualificador = sql.slice(i, f);
    if (qualificador) return { ...base, tipo: 'coluna', qualificador };
    return base;
  }

  // o que vem antes da palavra atual
  const antes = tokens(sql.slice(0, inicio));
  const anterior = antes[antes.length - 1];
  const palavraAnterior = anterior?.tipo === 'palavra' ? anterior.texto.toLowerCase() : undefined;
  if (palavraAnterior === 'from' || palavraAnterior === 'join') return { ...base, tipo: 'tabela' };
  if (anterior?.texto === ',') {
    // vírgula: lista de FROM se a última cláusula foi FROM
    for (let k = antes.length - 1; k >= 0; k--) {
      const p = antes[k]!;
      if (p.tipo !== 'palavra') continue;
      const w = p.texto.toLowerCase();
      if (['select', 'where', 'on', 'group', 'order', 'having', 'set'].includes(w)) break;
      if (w === 'from') return { ...base, tipo: 'tabela' };
    }
  }
  return { ...base, tipo: base.prefixo === '' ? 'nenhum' : 'palavra' };
}

export interface FonteDeDados {
  tabelas(): TabelaDicionario[];
  /** Colunas já carregadas da tabela, ou `undefined` se ainda não vieram. */
  colunas(tabela: string): ColunaDicionario[] | undefined;
}

function ordenar<T>(itens: T[], nome: (x: T) => string, descricao: (x: T) => string, prefixo: string): T[] {
  const p = semAcento(prefixo);
  const pontos = (x: T): number => {
    const n = semAcento(nome(x));
    if (n === p) return 100;
    if (n.startsWith(p)) return 60;
    if (n.includes(p)) return 40;
    return semAcento(descricao(x)).includes(p) ? 10 : 0;
  };
  return itens.map((x) => ({ x, p: pontos(x) })).filter((y) => y.p > 0).sort((a, b) => b.p - a.p || nome(a.x).localeCompare(nome(b.x))).map((y) => y.x);
}
const semAcento = (t: string): string => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function sugerir(contexto: ContextoSql, fonte: FonteDeDados, limite = 12): Sugestao[] {
  if (contexto.tipo === 'nenhum') return [];
  if (contexto.tipo === 'tabela') {
    return ordenar(fonte.tabelas(), (t) => t.nome, (t) => t.descricao, contexto.prefixo).slice(0, limite).map((t) => ({ texto: t.nome, detalhe: t.descricao, tipo: 'tabela' }));
  }
  const colunasDe = (tabelas: string[]): Array<Sugestao> =>
    tabelas.flatMap((t) => (fonte.colunas(t) ?? []).map((c): Sugestao => ({ texto: c.nome, detalhe: [tabelas.length > 1 ? t : '', c.tipo ?? '', c.descricao].filter(Boolean).join(' · '), tipo: 'coluna' })));
  if (contexto.tipo === 'coluna') {
    const q = (contexto.qualificador ?? '').toUpperCase();
    const citada = contexto.tabelas.find((t) => t.alias === q) ?? contexto.tabelas.find((t) => t.tabela === q);
    const colunas = colunasDe([citada?.tabela ?? ultimoNome(q)]);
    return ordenar(colunas, (c) => c.texto, (c) => c.detalhe, contexto.prefixo).slice(0, limite);
  }
  // palavra solta: colunas das tabelas citadas e palavras da linguagem
  const unicas = [...new Set(contexto.tabelas.map((t) => t.tabela))];
  const colunas = colunasDe(unicas);
  const palavras = PALAVRAS.map((p): Sugestao => ({ texto: p, detalhe: 'palavra do SQL', tipo: 'palavra' }));
  return [...ordenar(colunas, (c) => c.texto, (c) => c.detalhe, contexto.prefixo), ...ordenar(palavras, (c) => c.texto, () => '', contexto.prefixo)]
    .filter((s) => semAcento(s.texto) !== semAcento(contexto.prefixo))
    .slice(0, limite);
}

/** Aplica a sugestão: troca o prefixo digitado e devolve o novo texto e a posição do cursor. */
export function aplicar(sql: string, cursor: number, contexto: ContextoSql, sugestao: Sugestao): { texto: string; cursor: number } {
  const texto = `${sql.slice(0, contexto.inicio)}${sugestao.texto}${sql.slice(cursor)}`;
  return { texto, cursor: contexto.inicio + sugestao.texto.length };
}
