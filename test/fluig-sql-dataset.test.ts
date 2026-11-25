import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import { caminhoDoDataset, versaoDoScript } from '../src/fluig/consulta-sql.js';
import { validarSomenteConsulta } from '../src/rm/sentenca.js';

const script = readFileSync(caminhoDoDataset(), 'utf8');

/** Um JDBC de mentira que anota o que o script faz com a conexão. */
function ambiente(opcoes: { linhas?: unknown[][]; colunas?: Array<{ nome: string; tipo: number }>; falhaAoExecutar?: string; usuario?: string | null; admin?: boolean | string; grupos?: string[] } = {}) {
  const eventos: string[] = [];
  const leitores = { abertos: 0, fechados: 0 };
  const colunas = opcoes.colunas ?? [{ nome: 'A', tipo: 12 }];
  const linhas = opcoes.linhas ?? [['x']];
  const usuarioAtual = opcoes.usuario === undefined ? 'admin' : opcoes.usuario;
  const ehAdmin = opcoes.admin === undefined ? true : opcoes.admin;
  const grupos = opcoes.grupos ?? [];
  let cursor = -1;
  const resultado = {
    getMetaData: () => ({ getColumnCount: () => colunas.length, getColumnLabel: (i: number) => colunas[i - 1]!.nome, getColumnType: (i: number) => colunas[i - 1]!.tipo }),
    next: () => ++cursor < linhas.length,
    getString: (i: number) => { const v = linhas[cursor]![i - 1]; return v === null ? null : String(v); },
    getBytes: (i: number) => { const v = linhas[cursor]![i - 1]; return v === null ? null : Buffer.from(String(v)); },
    getCharacterStream: (i: number) => {
      const v = linhas[cursor]![i - 1];
      if (v === null) return null;
      const t = String(v);
      let pos = 0;
      leitores.abertos++;
      return { read: (buf: string[], off: number, len: number) => { if (pos >= t.length) return -1; const n = Math.min(len, t.length - pos, 4096); for (let k = 0; k < n; k++) buf[off + k] = t[pos + k]!; pos += n; return n; }, close: () => { leitores.fechados++; } };
    },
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
    getValue: (k: string) => (k === 'WKUser' ? usuarioAtual : null),
    ConstraintType: { MUST: 1 },
    DatasetFactory: {
      createConstraint: (fieldName: string, initialValue: string, finalValue: string, type: number) => ({ fieldName, initialValue, finalValue, type }),
      getDataset: (nome: string, _fields: unknown, constraints: Array<{ fieldName: string; initialValue: string }>) => {
        if (nome === 'colleague') {
          const id = constraints.find((c) => c.fieldName === 'colleaguePK.colleagueId')?.initialValue;
          if (!id || id !== usuarioAtual) return { rowsCount: 0, getValue: () => null };
          return { rowsCount: 1, getValue: (_i: number, c: string) => (c === 'adminUser' ? ehAdmin : null) };
        }
        if (nome === 'colleagueGroup') {
          const g = constraints.find((c) => c.fieldName === 'colleagueGroupPK.groupId')?.initialValue;
          return { rowsCount: g && grupos.includes(g) ? 1 : 0, getValue: () => null };
        }
        return { rowsCount: 0, getValue: () => null };
      },
    },
    DatasetBuilder: { newDataset: () => ({ addColumn: (c: string) => colunasDoDataset.push(c), addRow: (r: unknown[]) => linhasDoDataset.push(r) }) },
    java: {
      util: { Base64: { getDecoder: () => ({ decode: (b: string) => Buffer.from(b, 'base64') }) } },
      lang: {
        Character: { TYPE: 'char' },
        reflect: { Array: { newInstance: (_t: string, n: number) => new Array<string>(n) } },
        String: function (dados: Buffer | string[], de?: number, quantos?: number) { const texto = Array.isArray(dados) ? dados.slice(de ?? 0, (de ?? 0) + (quantos ?? dados.length)).join('') : Buffer.from(dados).toString('utf8'); return { toString: () => texto }; },
      },
    },
    javax: { naming: { InitialContext: function () { return { lookup: (nome: string) => { eventos.push(`jndi ${nome}`); return { getConnection: () => conexao }; } }; } } },
  };
  runInNewContext(script, contexto);
  const consultar = (restricoes: Record<string, string>) => {
    const constraints = Object.entries(restricoes).map(([fieldName, initialValue]) => ({ fieldName, initialValue }));
    const retorno = (contexto as unknown as { createDataset: (f: unknown, c: unknown, s: unknown) => unknown }).createDataset(null, constraints, null);
    // Os arrays nascem no contexto do vm: passa por JSON para comparar como valores.
    return { retorno, colunas: JSON.parse(JSON.stringify(colunasDoDataset)) as string[], linhas: JSON.parse(JSON.stringify(linhasDoDataset)) as unknown[][] };
  };
  return { eventos, consultar, leitores };
}
const b64 = (sql: string) => Buffer.from(sql, 'utf8').toString('base64');

test('o script é ES5 puro e ASCII, e a versão dele é a que o fluigctl espera', () => {
  const semComentarios = script.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/mg, '');
  for (const [nome, re] of [['arrow', /=>/], ['let', /\blet\b/], ['const', /\bconst\b/], ['template', /`/], ['forEach', /\.forEach\(/], ['spread', /\.\.\./]] as const) {
    assert.ok(!re.test(semComentarios.replace(/'[^'\n]*'|"[^"\n]*"/g, '""')), `usa ${nome}`);
  }
  assert.ok(!/[^\x00-\x7f]/.test(script), 'comentários e textos do servidor em ASCII');
  assert.equal(versaoDoScript(script), '3');
  assert.match(script, /Controle de acesso:.*adminUser.*fluigctl/is, 'o cabeçalho documenta o controle de acesso');
});

test('OPERACAO=VERSAO devolve só a versão, sem tocar no banco', () => {
  const amb = ambiente({ usuario: null, admin: false });
  const r = amb.consultar({ OPERACAO: 'versao' });
  assert.deepEqual(r.colunas, ['VERSAO']);
  assert.deepEqual(r.linhas, [['3']]);
  assert.deepEqual(amb.eventos, []);
});

test('controle de acesso: libera administrador ou membro do grupo fluigctl e bloqueia o resto antes de tocar no banco', () => {
  const comum = ambiente({ usuario: 'joao', admin: false, grupos: ['outro'] });
  const negado = comum.consultar({ QUERY_B64: b64('SELECT 1') });
  assert.deepEqual(negado.colunas, ['STATUS', 'MESSAGE']);
  assert.match(String(negado.linhas[0]![1]), /Acesso negado para o usuario joao/);
  assert.ok(!comum.eventos.some((e) => e.startsWith('jndi') || e.startsWith('sql')), 'não abriu o banco');

  const semUser = ambiente({ usuario: null, admin: false });
  const negadoSemUser = semUser.consultar({ QUERY_B64: b64('SELECT 1') });
  assert.deepEqual(negadoSemUser.colunas, ['STATUS', 'MESSAGE']);
  assert.match(String(negadoSemUser.linhas[0]![1]), /WKUser vazio/);
  assert.ok(!semUser.eventos.some((e) => e.startsWith('jndi')));

  const grupo = ambiente({ usuario: 'suporte', admin: false, grupos: ['fluigctl'] });
  const okGrupo = grupo.consultar({ QUERY_B64: b64('SELECT 1') });
  assert.deepEqual(okGrupo.colunas, ['A']);
  assert.ok(grupo.eventos.includes('sql SELECT 1'));

  const adminTexto = ambiente({ usuario: 'adm', admin: 'true' });
  assert.deepEqual(adminTexto.consultar({ QUERY_B64: b64('SELECT 1') }).colunas, ['A']);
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

test('célula de texto grande é lida por fluxo, cortada em 100 mil caracteres e o fluxo é fechado; célula pequena passa inteira', () => {
  const amb = ambiente({ colunas: [{ nome: 'GRANDE', tipo: -1 }, { nome: 'PEQUENA', tipo: 12 }, { nome: 'NUM', tipo: 4 }], linhas: [['x'.repeat(150_000), 'ç ã', '7'], [null, 'b', null]] });
  const r = amb.consultar({ QUERY_B64: b64('SELECT 1') });
  assert.equal((r.linhas[0]![0] as string).length, 100_000 + ' [... cortado]'.length);
  assert.ok((r.linhas[0]![0] as string).endsWith(' [... cortado]'));
  assert.deepEqual(r.linhas[0]!.slice(1), ['ç ã', '7']);
  assert.deepEqual(r.linhas[1], ['', 'b', '']);
  assert.deepEqual(amb.leitores, { abertos: 3, fechados: 3 }, 'texto abre fluxo (nulo e número não); todo fluxo aberto é fechado');
  const exato = ambiente({ colunas: [{ nome: 'A', tipo: 12 }], linhas: [['y'.repeat(100_000)]] }).consultar({ QUERY_B64: b64('SELECT 1') });
  assert.equal((exato.linhas[0]![0] as string).length, 100_000, 'exatamente no limite não corta');
});

test('o resultado inteiro tem um teto de 8 milhões de caracteres: passou, vira a linha de erro e o banco é desfeito', () => {
  const grande = 'z'.repeat(90_000);
  const amb = ambiente({ colunas: [{ nome: 'A', tipo: 12 }], linhas: Array.from({ length: 100 }, () => [grande]) });
  const r = amb.consultar({ QUERY_B64: b64('SELECT 1') });
  assert.deepEqual(r.colunas.slice(-2), ['STATUS', 'MESSAGE']);
  assert.match(String(r.linhas[r.linhas.length - 1]![1]), /O resultado passa de 8000000 caracteres/);
  for (const e of ['rollback', 'conn.close']) assert.ok(amb.eventos.includes(e), e);
  assert.ok(!amb.eventos.includes('COMMIT'));
  const cabe = ambiente({ colunas: [{ nome: 'A', tipo: 12 }], linhas: Array.from({ length: 80 }, () => [grande]) }).consultar({ QUERY_B64: b64('SELECT 1') });
  assert.deepEqual(cabe.colunas, ['A'], '80 x 90 mil = 7,2 milhões cabe');
});
