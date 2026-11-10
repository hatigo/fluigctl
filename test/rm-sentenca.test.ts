import test from 'node:test';
import assert from 'node:assert/strict';

import {
  diferencas,
  escreverArquivoSentenca,
  lerArquivoSentenca,
  montarXmlSentenca,
  parametrosNoSql,
  sentencasDoXml,
  type Sentenca,
} from '../src/rm/sentenca.js';

const ARQUIVO = `-- codigo: 00.00068.STG
-- titulo: Minutas - contrato criado por uma solicitacao do Fluig
-- coligada: 0
-- aplicacao: T
-- param: PAR_CODCOLIGADA System.Int16
-- param: PAR_IDPRJ System.Int32
-- param: PAR_PROCESSO System.Int32
-- campo: IDCNT System.Int32
-- campo: NUMCNT System.String

SELECT IDCNT, NUMCNT
FROM MCNT (NOLOCK)
WHERE CODCOLIGADA = :PAR_CODCOLIGADA
  AND IDPRJ = :PAR_IDPRJ
  AND COMENTARIO LIKE 'Fluig ' + CAST(:PAR_PROCESSO AS varchar(20)) + ' | %'
`;

function exemplo(): Sentenca {
  return lerArquivoSentenca(ARQUIVO);
}

test('o arquivo .sql é lido com cabeçalho, parâmetros, campos e SQL', () => {
  const s = exemplo();
  assert.equal(s.codigo, '00.00068.STG');
  assert.equal(s.coligada, 0);
  assert.equal(s.aplicacao, 'T');
  assert.deepEqual(s.params.map((p) => `${p.nome}:${p.tipo}`), ['PAR_CODCOLIGADA:System.Int16', 'PAR_IDPRJ:System.Int32', 'PAR_PROCESSO:System.Int32']);
  assert.deepEqual(s.campos.map((c) => c.nome), ['IDCNT', 'NUMCNT']);
  assert.match(s.sql, /^SELECT IDCNT, NUMCNT\nFROM MCNT/);
  assert.doesNotMatch(s.sql, /^--/m);
});

test('escrever e ler de novo devolve a mesma sentença', () => {
  const s = exemplo();
  assert.deepEqual(diferencas(s, lerArquivoSentenca(escreverArquivoSentenca(s))), []);
  assert.equal(escreverArquivoSentenca(lerArquivoSentenca(escreverArquivoSentenca(s))), escreverArquivoSentenca(s));
});

test('coligada e aplicação têm padrão 0 e T', () => {
  const s = lerArquivoSentenca('-- codigo: X.1\n-- titulo: t\n\nSELECT 1');
  assert.equal(s.coligada, 0);
  assert.equal(s.aplicacao, 'T');
});

test('dois pontos dentro de texto entre aspas não são parâmetro', () => {
  assert.deepEqual(parametrosNoSql("SELECT * FROM T WHERE H = '12:30' AND A = :PAR_A AND B = ':NAO' AND C = :PAR_A"), ['PAR_A']);
});

test('parâmetro usado e não declarado, ou declarado e não usado, é recusado', () => {
  assert.throws(() => lerArquivoSentenca('-- codigo: X.1\n-- titulo: t\n\nSELECT 1 WHERE A = :PAR_A'), /usa :PAR_A.*não está declarado/);
  assert.throws(() => lerArquivoSentenca('-- codigo: X.1\n-- titulo: t\n-- param: PAR_A System.Int32\n\nSELECT 1'), /PAR_A está declarado, mas o SQL não o usa/);
  assert.throws(() => lerArquivoSentenca('-- codigo: X.1\n-- titulo: t\n-- param: PAR_A System.Int32\n-- param: par_a System.Int32\n\nSELECT :PAR_A'), /declarado duas vezes/);
});

test('só consulta: SQL que não começa com SELECT ou WITH é recusado', () => {
  for (const sql of ['DELETE FROM MCNT', 'UPDATE MCNT SET X = 1', 'EXEC sp_who', '-- SELECT\nDROP TABLE X']) {
    assert.throws(() => lerArquivoSentenca(`-- codigo: X.1\n-- titulo: t\n\n${sql}`), /deve começar com SELECT/, sql);
  }
  assert.throws(() => lerArquivoSentenca('-- codigo: X.1\n-- titulo: t\n\nSELECT 1; DROP TABLE X'), /mais de um comando/);
  assert.throws(() => lerArquivoSentenca('-- codigo: X.1\n-- titulo: t\n\nSELECT 1 FROM T WHERE X IN (SELECT 1) UPDATE T SET A = 1'), /usa UPDATE/);
  assert.doesNotThrow(() => lerArquivoSentenca("-- codigo: X.1\n-- titulo: t\n\nSELECT 'delete; drop' AS X"));
  assert.doesNotThrow(() => lerArquivoSentenca('-- codigo: X.1\n-- titulo: t\n\n/* nota */ WITH A AS (SELECT 1 AS N) SELECT N FROM A'));
});

test('cabeçalho incompleto ou inválido diz o que falta', () => {
  assert.throws(() => lerArquivoSentenca('-- titulo: t\n\nSELECT 1', 'a.sql'), /a\.sql: falta o cabeçalho "-- codigo:/);
  assert.throws(() => lerArquivoSentenca('-- codigo: X.1\n\nSELECT 1'), /falta o cabeçalho "-- titulo:/);
  assert.throws(() => lerArquivoSentenca('-- codigo: com espaco\n-- titulo: t\n\nSELECT 1'), /código de sentença inválido/);
  assert.throws(() => lerArquivoSentenca('-- codigo: 0123456789.STG.XXXX\n-- titulo: t\n\nSELECT 1'), /código de sentença inválido/);
  assert.throws(() => lerArquivoSentenca('-- codigo: X.1\n-- titulo: t\n-- param: PAR_A\n\nSELECT :PAR_A'), /deve ser "-- param: NOME System\.Tipo"/);
  assert.throws(() => lerArquivoSentenca('-- codigo: X.1\n-- titulo: t\n-- param: PAR_A int\n\nSELECT :PAR_A'), /tipo do parâmetro PAR_A inválido/);
  assert.throws(() => lerArquivoSentenca('-- codigo: X.1\n-- codigo: X.2\n-- titulo: t\n\nSELECT 1'), /"-- codigo:" aparece mais de uma vez/);
  assert.throws(() => lerArquivoSentenca('-- codigo: X.1\n-- titulo: t\n-- disponivel: 2\n\nSELECT 1'), /aceita 0 ou 1/);
});

test('o XML do SaveRecord traz a consulta, os parâmetros na ordem do SQL e os campos', () => {
  const xml = montarXmlSentenca(exemplo(), false);
  assert.match(xml, /^<GlbConsSql>\n {2}<GConsSql>/);
  assert.match(xml, /<CODSENTENCA>00\.00068\.STG<\/CODSENTENCA>/);
  assert.match(xml, /<DISPONIVEL>0<\/DISPONIVEL>[\s\S]*<DISPONIVELFILTRO>1<\/DISPONIVELFILTRO>/);
  const nomes = [...xml.matchAll(/<NOME>(\w+)<\/NOME>/g)].map((m) => m[1]);
  assert.deepEqual(nomes, ['PAR_CODCOLIGADA', 'PAR_IDPRJ', 'PAR_PROCESSO']);
  assert.equal([...xml.matchAll(/<GConsSqlCampos>/g)].length, 2);
  assert.doesNotMatch(xml, /<GConsSqlParams \/>/);
});

test('a ordem dos parâmetros no XML é a do SQL, não a do cabeçalho', () => {
  const s = lerArquivoSentenca('-- codigo: X.1\n-- titulo: t\n-- param: PAR_B System.Int32\n-- param: PAR_A System.Int32\n\nSELECT :PAR_A, :PAR_B');
  const nomes = [...montarXmlSentenca(s, false).matchAll(/<NOME>(\w+)<\/NOME>/g)].map((m) => m[1]);
  assert.deepEqual(nomes, ['PAR_A', 'PAR_B']);
});

test('na edição, sem parâmetros o XML manda a tabela vazia para limpar as antigas; sem campos, não manda lista e o RM deduz', () => {
  const s = lerArquivoSentenca('-- codigo: X.1\n-- titulo: t\n\nSELECT 1');
  const edicao = montarXmlSentenca(s, true);
  assert.match(edicao, /<GConsSqlParams \/>/);
  assert.doesNotMatch(edicao, /GConsSqlCampos/);
  assert.doesNotMatch(montarXmlSentenca(s, false), /<GConsSqlParams \/>/);
});

test('o SQL vai escapado no XML e volta igual na leitura', () => {
  const s = lerArquivoSentenca("-- codigo: X.1\n-- titulo: a & b <c>\n\nSELECT 'a&b' AS X FROM T WHERE N < 3 AND M > 1");
  const xml = montarXmlSentenca(s, false);
  assert.match(xml, /a &amp; b &lt;c&gt;/);
  assert.match(xml, /N &lt; 3 AND M &gt; 1/);
  const volta = sentencasDoXml(xml)[0]!;
  assert.equal(volta.titulo, 'a & b <c>');
  assert.equal(volta.sql, s.sql);
});

test('campos que o fluigctl não edita são preservados no XML quando vêm do RM', () => {
  const s: Sentenca = { ...exemplo(), extras: { IDGRUPO: '5', CONTROLE: '123' } };
  const xml = montarXmlSentenca(s, true);
  assert.match(xml, /<IDGRUPO>5<\/IDGRUPO>/);
  assert.match(xml, /<CONTROLE>123<\/CONTROLE>/);
  assert.doesNotMatch(montarXmlSentenca(exemplo(), false), /IDGRUPO|CONTROLE/);
});

test('a comparação ignora ordem de parâmetros e espaços no fim das linhas, e vê o que mudou', () => {
  const a = exemplo();
  const b: Sentenca = { ...a, params: [...a.params].reverse(), sql: a.sql.replace(/\n/g, '  \n') };
  assert.deepEqual(diferencas(a, b), []);
  assert.deepEqual(diferencas(a, { ...a, titulo: 'outro' }), ['título']);
  assert.deepEqual(diferencas(a, { ...a, sql: a.sql + ' ' + 'AND 1 = 1' }), ['SQL']);
  assert.deepEqual(diferencas(a, { ...a, params: a.params.slice(1) }), ['parâmetros']);
  assert.deepEqual(diferencas(a, { ...a, opcoes: { ...a.opcoes, DISPONIVELMENU: '1' } }), ['disponivelmenu']);
});

test('arquivo sem campos deixa os campos seguirem o SELECT: não contam e não vão no XML, nem no update', () => {
  const comCampos: Sentenca = { ...exemplo(), campos: [{ nome: 'CODCOLIGADA', tipo: 'System.Int16' }] };
  const semCampos: Sentenca = { ...comCampos, campos: [] };
  assert.deepEqual(diferencas(semCampos, comCampos), [], 'o RM deduz os campos do SELECT');
  assert.deepEqual(diferencas(comCampos, semCampos), ['campos']);
  assert.deepEqual(diferencas(comCampos, { ...comCampos, campos: [{ nome: 'OUTRO', tipo: 'System.String' }] }), ['campos']);
  assert.doesNotMatch(montarXmlSentenca(semCampos, true), /GConsSqlCampos/, 'update sem campos não manda lista vazia (que apagaria os do RM)');
  assert.match(montarXmlSentenca(comCampos, true), /<GConsSqlCampos>/);
});

test('opções fora do padrão aparecem no arquivo e voltam na leitura', () => {
  const s = lerArquivoSentenca('-- codigo: X.1\n-- titulo: t\n-- disponivelmenu: 1\n\nSELECT 1');
  assert.equal(s.opcoes.DISPONIVELMENU, '1');
  const texto = escreverArquivoSentenca(s);
  assert.match(texto, /-- disponivelmenu: 1/);
  assert.doesNotMatch(texto, /-- disponivelfiltro/);
});
