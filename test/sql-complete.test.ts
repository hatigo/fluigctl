import assert from 'node:assert/strict';
import test from 'node:test';
import { analisar, aplicar, sugerir, tabelasCitadas, type ColunaDicionario, type FonteDeDados } from '../src/web/sql-complete.js';

const fonte: FonteDeDados = {
  tabelas: () => [
    { nome: 'FLAN', descricao: 'Lançamentos' }, { nome: 'FLANBAIXA', descricao: 'Baixas de lançamento' },
    { nome: 'GCOLIGADA', descricao: 'Coligadas' }, { nome: 'PFUNC', descricao: 'Funcionários' },
  ],
  colunas: (t) => ({
    FLAN: [{ nome: 'IDLAN', descricao: 'Id do lançamento' }, { nome: 'CODCOLIGADA', descricao: 'Coligada' }, { nome: 'VALOR', tipo: 'money', descricao: 'Valor original' }],
    GCOLIGADA: [{ nome: 'CODCOLIGADA', descricao: 'Código' }, { nome: 'NOMEFANTASIA', descricao: 'Nome fantasia' }],
  } as Record<string, ColunaDicionario[]>)[t],
};
const ctx = (sql: string) => { const c = sql.indexOf('|'); const texto = sql.replace('|', ''); return { texto, cursor: c, contexto: analisar(texto, c) }; };
const nomes = (sql: string) => { const { contexto } = ctx(sql); return sugerir(contexto, fonte).map((s) => s.texto); };

test('tabelas citadas: alias com e sem AS, esquema, JOIN, lista com vírgula e identificador entre colchetes', () => {
  assert.deepEqual(tabelasCitadas('select 1 from FLAN a, PFUNC inner join dbo.GCOLIGADA as g on a.x = g.x where 1=1'),
    [{ alias: 'A', tabela: 'FLAN' }, { alias: 'PFUNC', tabela: 'PFUNC' }, { alias: 'G', tabela: 'GCOLIGADA' }]);
  assert.deepEqual(tabelasCitadas('select * from [FLAN] (nolock) where 1=1'), [{ alias: 'FLAN', tabela: 'FLAN' }]);
  assert.deepEqual(tabelasCitadas("select * from FLAN -- from GCOLIGADA\n where x = 'from PFUNC'"), [{ alias: 'FLAN', tabela: 'FLAN' }]);
  assert.deepEqual(tabelasCitadas('select * from FLAN left join GCOLIGADA on 1=1 where 1=1'), [{ alias: 'FLAN', tabela: 'FLAN' }, { alias: 'GCOLIGADA', tabela: 'GCOLIGADA' }]);
  assert.deepEqual(tabelasCitadas('select 1'), []);
});

test('depois de FROM e JOIN sugere tabelas, pelo começo do nome e depois pela descrição', () => {
  assert.equal(ctx('select * from FL|').contexto.tipo, 'tabela');
  assert.deepEqual(nomes('select * from FL|'), ['FLAN', 'FLANBAIXA']);
  assert.deepEqual(nomes('select * from FLAN a join GC|'), ['GCOLIGADA']);
  assert.deepEqual(nomes('select * from funcion|'), ['PFUNC'], 'pela descrição, sem acento');
  assert.deepEqual(nomes('select * from FLAN a, GC|'), ['GCOLIGADA'], 'vírgula na lista do FROM');
  assert.equal(ctx('select * from |').contexto.tipo, 'tabela');
  assert.ok(nomes('select * from |').length > 0, 'sem prefixo, lista as primeiras');
});

test('alias. sugere as colunas daquela tabela; nome de tabela também serve de qualificador', () => {
  assert.deepEqual(nomes('select a.ID| from FLAN a'), ['IDLAN']);
  assert.deepEqual(nomes('select g.| from FLAN a join GCOLIGADA g on 1=1'), ['CODCOLIGADA', 'NOMEFANTASIA']);
  assert.deepEqual(nomes('select FLAN.VA| from FLAN'), ['VALOR']);
  assert.deepEqual(nomes('select x.| from FLAN a'), [], 'alias desconhecido, sem dicionário carregado para X');
  assert.equal(ctx('select a.| from FLAN a').contexto.qualificador, 'a');
});

test('palavra solta: colunas das tabelas citadas (com a tabela quando há mais de uma) e palavras do SQL', () => {
  assert.deepEqual(nomes('select VAL| from FLAN'), ['VALOR']);
  const s = sugerir(ctx('select CODCOL| from FLAN a join GCOLIGADA g on 1=1').contexto, fonte);
  assert.deepEqual(s.map((x) => [x.texto, x.detalhe]), [['CODCOLIGADA', 'FLAN · Coligada'], ['CODCOLIGADA', 'GCOLIGADA · Código']]);
  assert.ok(nomes('select * from FLAN where 1=1 ORD|').includes('ORDER BY'));
  assert.ok(nomes('select * from FLAN gr|').includes('GROUP BY'));
  assert.deepEqual(nomes('select * from FLAN where 1=1 |'), [], 'sem prefixo não sugere palavra');
});

test('não sugere dentro de comentário nem de texto entre aspas', () => {
  for (const sql of ["select * from FLAN where x = 'FL|", '-- from FL|', '/* from FL| */', "select 'it''s FL|"]) assert.equal(ctx(sql).contexto.tipo, 'nenhum', sql);
  assert.equal(ctx("select 'a' from FL|").contexto.tipo, 'tabela', 'texto fechado antes não atrapalha');
  assert.equal(ctx('-- c\nselect * from FL|').contexto.tipo, 'tabela');
});

test('aplicar troca só o prefixo digitado e põe o cursor depois da sugestão', () => {
  const { texto, cursor, contexto } = ctx('select * from FL| where 1=1');
  assert.deepEqual(aplicar(texto, cursor, contexto, { texto: 'FLAN', detalhe: '', tipo: 'tabela' }), { texto: 'select * from FLAN where 1=1', cursor: 18 });
  const q = ctx('select a.ID| from FLAN a');
  assert.equal(aplicar(q.texto, q.cursor, q.contexto, { texto: 'IDLAN', detalhe: '', tipo: 'coluna' }).texto, 'select a.IDLAN from FLAN a');
});
