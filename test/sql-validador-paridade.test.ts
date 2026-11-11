import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import { caminhoDoDataset } from '../src/fluig/consulta-sql.js';
import { codigoSemTextos, PALAVRAS_PROIBIDAS, validarSomenteConsulta } from '../src/rm/sentenca.js';

/**
 * O validador de somente-consulta existe duas vezes: em TypeScript (RM, e antes de consultar o Fluig) e em ES5 dentro de
 * data/fluig/dsFluigctlSql.js (roda no servidor, onde é a última barreira). Se os dois divergirem em uma entrada, o de
 * TypeScript aprovaria o que o do servidor recusa ou, pior, o contrário. Este teste os confronta em muitas entradas.
 */
const script = readFileSync(caminhoDoDataset(), 'utf8');
const ctx: Record<string, unknown> = { log: { info: () => undefined, error: () => undefined }, DatasetBuilder: {}, java: {}, javax: {} };
runInNewContext(script, ctx);
const lexerEs5 = ctx['codigoSemTextos'] as (s: string) => string;
const validaEs5 = ctx['validarSomenteConsulta'] as (s: string) => void;
const listaEs5 = JSON.parse(JSON.stringify(ctx['PALAVRAS_PROIBIDAS'])) as string[];

const lexer = (f: () => string): string => { try { return `ok:${f()}`; } catch { return 'erro'; } };
const decide = (f: () => void): boolean => { try { f(); return true; } catch { return false; } };

// Fragmentos que dão trabalho a um leitor de SQL: abertura e fecho de texto, de comentário e de identificador,
// barra invertida, quebras de linha, espaços que não são espaço, palavras de escrita e o que se cola nelas.
const FRAGMENTOS = [
  'SELECT', ' 1', ' a', ' FROM T', ' WITH', ' (', ')', ';', ';\n', ' ', '\n', '\r\n', '\t', ' ', ' ', '\u0000', '﻿',
  "'", "''", "N'", '"', '""', '[', ']', ']]', '`', '--', '-- ', '/*', '*/', '/**/', '/*/', '\\', "'\\'",
  '1', '1=1', '1=1DELETE', '1UPDATE', '\r', '\r DROP TABLE T', '\u0085', ' COMMIT', ' UPDATETEXT', ' SET', ' OPEN', '{', '{call p}', ' INSERT', ' DELETE FROM T', ' DROP TABLE T', ' UPDATE T SET', ' EXEC x', ' INTO #t', ' FOR UPDATE', ' WITH (UPDLOCK)', ' WAITFOR DELAY',
  ' OPENROWSET(', ' NEXT VALUE FOR s', ' into', ' Into', 'ÍNTO', ' ＤＲＯＰ', ' DEL/**/ETE', 'é', '€', '😀', ':P', '@v', '#',
];

/** Gerador congruencial: a mesma semente dá sempre as mesmas entradas, então uma falha se repete. */
function sorteador(semente: number): () => number {
  let s = semente >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 0x100000000; };
}
function entrada(rnd: () => number): string {
  const n = 1 + Math.floor(rnd() * 9);
  let t = rnd() < 0.7 ? 'SELECT 1 ' : '';
  for (let i = 0; i < n; i++) t += FRAGMENTOS[Math.floor(rnd() * FRAGMENTOS.length)];
  return t;
}

test('o lexer e o validador em TypeScript e em ES5 concordam em 40 mil entradas geradas', () => {
  const rnd = sorteador(20261111);
  let aceitas = 0, recusadas = 0, lexerFalhou = 0;
  for (let i = 0; i < 40_000; i++) {
    const sql = entrada(rnd);
    const a = lexer(() => codigoSemTextos('X', sql)), b = lexer(() => lexerEs5(sql));
    assert.equal(a, b, `o texto limpo difere em ${JSON.stringify(sql)}`);
    if (a === 'erro') lexerFalhou++;
    const va = decide(() => validarSomenteConsulta('X', sql)), vb = decide(() => validaEs5(sql));
    assert.equal(va, vb, `divergem (TypeScript ${va ? 'aceita' : 'recusa'}, servidor ${vb ? 'aceita' : 'recusa'}) em ${JSON.stringify(sql)}`);
    if (va) aceitas++; else recusadas++;
  }
  // O gerador tem que exercitar os dois lados, senão a concordância não prova nada.
  assert.ok(aceitas > 500 && recusadas > 5000 && lexerFalhou > 500, `aceitas ${aceitas}, recusadas ${recusadas}, lexer com erro ${lexerFalhou}`);
});

test('qualquer prefixo e sufixo de ataques conhecidos dá o mesmo resultado nos dois', () => {
  const ataques = ["'; DROP TABLE T; --", "'/*", '*/; DELETE FROM T; /*', ']; DROP TABLE T; [', '"; DROP TABLE T; --"', '\\\'; DROP TABLE T; --'];
  const raizes = ['SELECT ', "SELECT '", 'SELECT [', 'SELECT "', 'SELECT `', 'SELECT 1 /* ', 'SELECT 1 -- ', "SELECT N'"];
  for (const r of raizes) for (const a of ataques) for (const fim of ['', ' FROM T', ';', "'", ']']) {
    const sql = `${r}${a}${fim}`;
    assert.equal(lexer(() => codigoSemTextos('X', sql)), lexer(() => lexerEs5(sql)), JSON.stringify(sql));
    assert.equal(decide(() => validarSomenteConsulta('X', sql)), decide(() => validaEs5(sql)), JSON.stringify(sql));
  }
});

test('entradas patológicas (muito longas, só aspas, só barras) terminam depressa e concordam', () => {
  const casos = ["'".repeat(100_000), '/*'.repeat(50_000), '*/'.repeat(50_000), '['.repeat(100_000), '\\'.repeat(100_000), `SELECT ${'a,'.repeat(50_000)}1`, `SELECT '${'x'.repeat(200_000)}'`, `SELECT 1 ${'-- x\n'.repeat(30_000)}`, `SELECT 1${' '.repeat(200_000)};`];
  const inicio = Date.now();
  for (const sql of casos) {
    assert.equal(lexer(() => codigoSemTextos('X', sql)), lexer(() => lexerEs5(sql)), sql.slice(0, 20));
    assert.equal(decide(() => validarSomenteConsulta('X', sql)), decide(() => validaEs5(sql)), sql.slice(0, 20));
  }
  assert.ok(Date.now() - inicio < 2_000, `demorou ${Date.now() - inicio} ms: o leitor de SQL não pode ser quadrático`);
});

test('a lista de palavras proibidas é a mesma nos dois validadores', () => {
  assert.deepEqual(listaEs5, [...PALAVRAS_PROIBIDAS]);
});

/** Entradas que um revisor independente achou passando por um validador anterior; as que o SQL Server lê como escrita ou desvio. */
const ATAQUES = [
  // número colado em palavra: o T-SQL lê `1` e `DELETE` (medido: `SELECT 1as X WHERE 1=1AND 2=2` roda)
  'SELECT 1 FROM t WHERE 1=1DELETE FROM t', 'SELECT 1 FROM t WHERE 1=1UPDATE t SET a=0', 'SELECT 1 FROM t WHERE 1=1DROP TABLE t', 'SELECT 1 FROM t WHERE 1=1INSERT t(a) VALUES(1)',
  'SELECT 1 FROM t WHERE 1=1TRUNCATE TABLE t', 'SELECT 1 FROM t WHERE 1=1ALTER TABLE t ADD c int', 'SELECT 1 FROM t WHERE 1=1CREATE TABLE x(a int)', 'SELECT 1 FROM t WHERE 1=1GRANT CONTROL TO u',
  'SELECT 1INTO t', 'SELECT 1 FROM t WITH (1UPDLOCK)', 'SELECT 1 FROM t WHERE 1=1EXEC sp_x', 'SELECT 1 FROM t WHERE 1=1 MERGE t USING s ON 1=1 WHEN MATCHED THEN DELETE',
  // comentário -- que o SQL Server termina em \r sozinho (medido)
  'SELECT 1 --x\r DROP TABLE t', 'SELECT 1 --x\rDELETE FROM t', 'SELECT 1 --x\u2028DROP TABLE t', 'SELECT 1 --x\u0085DROP TABLE t',
  // instruções que escrevem ou desfazem a rede de segurança (rollback) e não estavam na lista
  'SELECT 1 UPDATETEXT t.c @p 0 0 x', 'SELECT 1 WRITETEXT t.c @p x', 'SELECT 1 COMMIT', 'SELECT 1 COMMIT TRANSACTION', 'SELECT 1 DENY SELECT ON t TO u', 'SELECT 1 DISABLE TRIGGER ALL ON DATABASE',
  'SELECT 1 SEND ON CONVERSATION @h', 'SELECT 1 RECONFIGURE', 'SELECT 1 SET IDENTITY_INSERT t ON', 'SELECT 1 OPEN SYMMETRIC KEY k DECRYPTION BY PASSWORD = \'x\'', 'SELECT 1 DECLARE @x int', 'SELECT 1 USE master',
  'SELECT 1 BEGIN TRAN', 'SELECT 1 ROLLBACK', 'SELECT 1 SAVE TRANSACTION s', 'SELECT 1 PRINT 1', 'SELECT 1 RAISERROR(\'x\',16,1)', 'SELECT 1 THROW', 'SELECT 1 GOTO a', 'SELECT 1 RETURN', 'SELECT 1 REVERT', 'SELECT 1 CHECKPOINT',
  // escape do JDBC e funções que leem o sistema de arquivos
  'SELECT 1 {call sp_x}', 'SELECT {fn NOW()}', 'SELECT * FROM sys.fn_trace_gettable(\'c:\\x\', 1)', 'SELECT * FROM sys.fn_xe_file_target_read_file(\'x\', NULL, NULL, NULL)', 'SELECT * FROM sys.dm_os_enumerate_filesystem(\'c:\', \'*\')',
  // travas que ficam até o rollback
  'SELECT * FROM t WITH (SERIALIZABLE)', 'SELECT * FROM t WITH (REPEATABLEREAD)', 'SELECT * FROM t WITH (TABLOCK)', 'SELECT * FROM t WITH (PAGLOCK)',
];
/** Consultas de verdade que têm de continuar passando: a lista maior não pode virar um validador que recusa tudo. */
const LEGITIMAS = [
  'SELECT 1', 'SELECT 1as UM, 2as DOIS WHERE 1=1AND 2=2', "SELECT * FROM t WHERE nome = 'delete' AND x = 'a;b'", 'SELECT [update], [set], [open], [use] FROM t', 'SELECT "delete" FROM t',
  'SELECT a.CODIGO, b.NOME FROM TMOV a INNER JOIN GCOLIGADA b ON a.CODCOLIGADA = b.CODCOLIGADA WHERE a.DATA >= \'2026-01-01\' ORDER BY 1', 'SELECT * FROM t WITH (NOLOCK)', 'SELECT * FROM t WITH (READPAST, ROWLOCK)',
  'WITH x AS (SELECT 1 AS v) SELECT v FROM x', 'SELECT COUNT(*) FROM t GROUP BY a HAVING COUNT(*) > 1', 'SELECT CASE WHEN a = 1 THEN 1 ELSE 0 END, ISNULL(b, 0), CAST(c AS varchar(10)) FROM t', 'SELECT TOP 10 * FROM t -- delete me', 'SELECT * FROM t /* drop */',
  'SELECT a.updated_at, b.deleted_flag, created_by, set_id, open_date, user_id, offset_x FROM t', 'SELECT * FROM dbo.TABELA WHERE campo IN (SELECT campo FROM dbo.OUTRA)', 'SELECT 1;', "SELECT 'x'\r\n FROM t", 'SELECT 1 -- a\r\nFROM t',
  'SELECT * FROM A.dbo.TMOV', 'SELECT col1, col2 FROM t1 WHERE col1 = 1 AND col2 <> 2',
];

test('as entradas de ataque do revisor são recusadas pelos dois validadores', () => {
  for (const sql of ATAQUES) {
    assert.equal(decide(() => validarSomenteConsulta('X', sql)), false, `TypeScript aceita: ${JSON.stringify(sql)}`);
    assert.equal(decide(() => validaEs5(sql)), false, `o servidor aceita: ${JSON.stringify(sql)}`);
  }
});

test('consultas de leitura de verdade continuam passando nos dois', () => {
  for (const sql of LEGITIMAS) {
    assert.equal(decide(() => validarSomenteConsulta('X', sql)), true, `TypeScript recusa: ${JSON.stringify(sql)}`);
    assert.equal(decide(() => validaEs5(sql)), true, `o servidor recusa: ${JSON.stringify(sql)}`);
  }
});
