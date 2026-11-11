import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import { caminhoDoDataset, versaoDoScript } from '../src/fluig/consulta-sql.js';
import { validarSomenteConsulta } from '../src/rm/sentenca.js';

const script = readFileSync(caminhoDoDataset(), 'utf8');

/** Um JDBC de mentira que anota o que o script faz com a conexão. */
function ambiente(opcoes: { linhas?: unknown[][]; colunas?: Array<{ nome: string; tipo: number }>; falhaAoExecutar?: string } = {}) {
  const eventos: string[] = [];
  const colunas = opcoes.colunas ?? [{ nome: 'A', tipo: 12 }];
  const linhas = opcoes.linhas ?? [['x']];
  let cursor = -1;
  const resultado = {
    getMetaData: () => ({ getColumnCount: () => colunas.length, getColumnLabel: (i: number) => colunas[i - 1]!.nome, getColumnType: (i: number) => colunas[i - 1]!.tipo }),
    next: () => ++cursor < linhas.length,
    getString: (i: number) => { const v = linhas[cursor]![i - 1]; return v === null ? null : String(v); },
    getBytes: (i: number) => { const v = linhas[cursor]![i - 1]; return v === null ? null : Buffer.from(String(v)); },
    close: () => eventos.push('rs.close'),
  };
  const comando = {
    setQueryTimeout: (n: number) => eventos.push(`timeout ${n}`),
    setMaxRows: (n: number) => eventos.push(`maxRows ${n}`),
    executeQuery: (sql: string) => { eventos.push(`sql ${sql}`); if (opcoes.falhaAoExecutar) throw opcoes.falhaAoExecutar; return resultado; },
    close: () => eventos.push('st.close'),
  };
  const conexao = {
    getAutoCommit: () => true,
    setAutoCommit: (v: boolean) => eventos.push(`autoCommit ${v}`),
    setReadOnly: (v: boolean) => eventos.push(`readOnly ${v}`),
    createStatement: () => comando,
    rollback: () => eventos.push('rollback'),
    commit: () => eventos.push('COMMIT'),
    close: () => eventos.push('conn.close'),
  };
  const linhasDoDataset: unknown[][] = [], colunasDoDataset: string[] = [];
  const contexto = {
    log: { info: () => undefined, error: (m: string) => eventos.push(`log.error ${m}`) },
    DatasetBuilder: { newDataset: () => ({ addColumn: (c: string) => colunasDoDataset.push(c), addRow: (r: unknown[]) => linhasDoDataset.push(r) }) },
    java: { util: { Base64: { getDecoder: () => ({ decode: (b: string) => Buffer.from(b, 'base64') }) } }, lang: { String: function (bytes: Buffer) { const texto = Buffer.from(bytes).toString('utf8'); return { toString: () => texto }; } } },
    javax: { naming: { InitialContext: function () { return { lookup: (nome: string) => { eventos.push(`jndi ${nome}`); return { getConnection: () => conexao }; } }; } } },
  };
  runInNewContext(script, contexto);
  const consultar = (restricoes: Record<string, string>) => {
    const constraints = Object.entries(restricoes).map(([fieldName, initialValue]) => ({ fieldName, initialValue }));
    const retorno = (contexto as unknown as { createDataset: (f: unknown, c: unknown, s: unknown) => unknown }).createDataset(null, constraints, null);
    // Os arrays nascem no contexto do vm: passa por JSON para comparar como valores.
    return { retorno, colunas: JSON.parse(JSON.stringify(colunasDoDataset)) as string[], linhas: JSON.parse(JSON.stringify(linhasDoDataset)) as unknown[][] };
  };
  return { eventos, consultar };
}
const b64 = (sql: string) => Buffer.from(sql, 'utf8').toString('base64');

test('o script é ES5 puro e ASCII, e a versão dele é a que o fluigctl espera', () => {
  const semComentarios = script.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/mg, '');
  for (const [nome, re] of [['arrow', /=>/], ['let', /\blet\b/], ['const', /\bconst\b/], ['template', /`/], ['forEach', /\.forEach\(/], ['spread', /\.\.\./]] as const) {
    assert.ok(!re.test(semComentarios.replace(/'[^'\n]*'|"[^"\n]*"/g, '""')), `usa ${nome}`);
  }
  assert.ok(!/[^\x00-\x7f]/.test(script), 'comentários e textos do servidor em ASCII');
  assert.equal(versaoDoScript(script), '1');
  assert.match(script, /sem chave nem restricao de usuario/i, 'o aviso de que não há proteção está no topo');
});

test('OPERACAO=VERSAO devolve só a versão, sem tocar no banco', () => {
  const amb = ambiente();
  const r = amb.consultar({ OPERACAO: 'versao' });
  assert.deepEqual(r.colunas, ['VERSAO']);
  assert.deepEqual(r.linhas, [['1']]);
  assert.deepEqual(amb.eventos, []);
});

test('executa o SQL com a conexão só leitura, sem commit, com limite e tempo, e sempre desfaz e fecha', () => {
  const amb = ambiente({ colunas: [{ nome: 'ID', tipo: 4 }, { nome: 'NOME', tipo: 12 }, { nome: 'ARQ', tipo: 2004 }], linhas: [['1', 'ç', 'bin'], [null, null, null]] });
  const r = amb.consultar({ QUERY_B64: b64("SELECT ID, NOME, ARQ FROM T WHERE X = 'ç'"), LIMIT: '50' });
  assert.deepEqual(r.colunas, ['ID', 'NOME', 'ARQ']);
  assert.deepEqual(r.linhas, [['1', 'ç', '[binario 3 bytes]'], ['', '', '']]);
  assert.deepEqual(amb.eventos, [
    'jndi java:/jdbc/AppDS', 'readOnly true', 'autoCommit false', 'timeout 60', 'maxRows 50', "sql SELECT ID, NOME, ARQ FROM T WHERE X = 'ç'",
    'rollback', 'autoCommit true', 'readOnly false', 'rs.close', 'st.close', 'conn.close',
  ]);
  assert.ok(!amb.eventos.includes('COMMIT'));
});

test('limite: padrão 5000, máximo 20000, valor ruim volta ao padrão', () => {
  const maxRows = (limit?: string) => { const amb = ambiente(); amb.consultar({ QUERY_B64: b64('SELECT 1'), ...(limit === undefined ? {} : { LIMIT: limit }) }); return amb.eventos.find((e) => e.startsWith('maxRows')); };
  assert.equal(maxRows(), 'maxRows 5000');
  assert.equal(maxRows('99999'), 'maxRows 20000');
  assert.equal(maxRows('abc'), 'maxRows 5000');
  assert.equal(maxRows('0'), 'maxRows 5000');
});

test('colunas repetidas ganham sufixo e coluna sem nome ganha um', () => {
  const amb = ambiente({ colunas: [{ nome: 'A', tipo: 12 }, { nome: 'a', tipo: 12 }, { nome: '', tipo: 12 }, { nome: 'A', tipo: 12 }], linhas: [['1', '2', '3', '4']] });
  assert.deepEqual(amb.consultar({ QUERY_B64: b64('SELECT 1') }).colunas, ['A', 'a_2', 'COLUNA3', 'A_3']);
});

test('erro vira a linha STATUS/MESSAGE e o banco é desfeito e fechado; SQL recusado nem chega ao banco', () => {
  const falha = ambiente({ falhaAoExecutar: 'Invalid object name T' });
  const r = falha.consultar({ QUERY_B64: b64('SELECT * FROM T') });
  assert.deepEqual(r.colunas, ['STATUS', 'MESSAGE']);
  assert.deepEqual(r.linhas, [['ERROR', 'Invalid object name T']]);
  assert.ok(['rollback', 'rs.close', 'st.close', 'conn.close'].filter((e) => e !== 'rs.close').every((e) => falha.eventos.includes(e)));

  for (const q of ['', 'INSERT INTO T VALUES (1)', "SELECT '--' AS A; DROP TABLE T"]) {
    const amb = ambiente();
    const res = amb.consultar(q === '' ? {} : { QUERY_B64: b64(q) });
    assert.deepEqual(res.colunas, ['STATUS', 'MESSAGE'], q);
    assert.ok(!amb.eventos.some((e) => e.startsWith('jndi') || e.startsWith('sql')), `não abriu o banco: ${q}`);
  }
});

test('o validador do script e o do fluigctl concordam em aceitar ou recusar', () => {
  const casos = [
    'SELECT 1', 'WITH a AS (SELECT 1 AS v) SELECT v FROM a', "SELECT 'a''b' AS X FROM T", 'SELECT [into] FROM T', 'SELECT "from" FROM T', 'SELECT 1 /* a /* b */ c */',
    "SELECT '--' AS A, '/*' AS B", 'SELECT 1 -- ; drop table t', "SELECT 'é;ã'",
    'SELECT * INTO T FROM X', 'SELECT * FROM T FOR UPDATE', 'SELECT * FROM T WITH (UPDLOCK)', 'SELECT NEXT VALUE FOR S', 'DELETE FROM T', 'SELECT 1; DROP TABLE T', 'EXEC sp_x', '',
    "SELECT '--' AS A; DROP TABLE T", "SELECT '/*' AS A; DELETE FROM T; SELECT '*/'", "SELECT [a'b] FROM T WHERE X = 1; DROP TABLE T -- '", 'SELECT `a\'b` FROM T; DELETE FROM T -- \'',
    "SELECT 'a\\' AS A; DROP TABLE T; SELECT '", "SELECT 'sem fim", 'SELECT [sem fim', 'SELECT 1 /* sem fim', 'SELECT * FROM OPENROWSET(1,2,3)', 'SELECT 1 WAITFOR DELAY 0', 'SELECT 1 DBCC X',
  ];
  const ctx: Record<string, unknown> = { log: { info: () => undefined, error: () => undefined }, DatasetBuilder: {}, java: {}, javax: {} };
  runInNewContext(script, ctx);
  const noScript = (sql: string) => { try { (ctx['validarSomenteConsulta'] as (s: string) => void)(sql); return true; } catch { return false; } };
  const noFluigctl = (sql: string) => { try { validarSomenteConsulta('X', sql); return true; } catch { return false; } };
  for (const sql of casos) assert.equal(noScript(sql), noFluigctl(sql), `divergem em: ${sql}`);
  assert.ok(casos.filter(noFluigctl).length >= 9 && casos.filter((s) => !noFluigctl(s)).length >= 15, 'o conjunto tem aceitos e recusados');
});
