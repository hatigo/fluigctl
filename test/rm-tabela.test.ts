import assert from 'node:assert/strict';
import test from 'node:test';
import { celula, paraCsv, paraJson, paraTexto } from '../src/rm/tabela.js';

const tabela = {
  colunas: ['CODIGO', 'NOME', 'VALOR'],
  linhas: [
    { CODIGO: 1, NOME: 'Ana, "a Grande"', VALOR: 10.5 },
    { CODIGO: 2, NOME: 'linha\nquebrada', VALOR: null },
    { CODIGO: 3, NOME: 'ç ã é', VALOR: -7 },
  ],
};

test('celula: nulo vira vazio, objeto vira JSON, o resto vira texto', () => {
  assert.equal(celula(null), '');
  assert.equal(celula(undefined), '');
  assert.equal(celula(0), '0');
  assert.equal(celula(false), 'false');
  assert.equal(celula({ a: 1 }), '{"a":1}');
  assert.equal(celula('x'), 'x');
});

test('CSV: aspas e separador entre aspas, quebra de linha preservada, CRLF no fim e números intactos', () => {
  assert.equal(
    paraCsv(tabela),
    'CODIGO,NOME,VALOR\r\n1,"Ana, ""a Grande""",10.5\r\n2,"linha\nquebrada",\r\n3,ç ã é,-7\r\n',
  );
});

test('CSV para o Excel: separador ; e marca UTF-8', () => {
  const csv = paraCsv(tabela, { separador: ';', bom: true });
  assert.ok(csv.startsWith('﻿CODIGO;NOME;VALOR\r\n'));
  assert.match(csv, /1;"Ana, ""a Grande""";10\.5\r\n/);
  assert.match(csv, /3;ç ã é;-7\r\n/, 'a vírgula já não exige aspas');
});

test('CSV protege texto que viraria fórmula, sem mexer em número, nulo nem texto comum', () => {
  const t = { colunas: ['A'], linhas: [{ A: '=HYPERLINK("http://x")' }, { A: '+1' }, { A: '-1' }, { A: '@SOMA(1)' }, { A: '\tx' }, { A: 5 }, { A: -5 }, { A: null }, { A: 'normal' }] };
  const linhas = paraCsv(t).split('\r\n');
  assert.deepEqual(linhas.slice(1, 10), [`"'=HYPERLINK(""http://x"")"`, "'+1", "'-1", "'@SOMA(1)", "'\tx", '5', '-5', '', 'normal']);
  assert.match(paraCsv(t, { protegerFormulas: false }), /^=HYPERLINK|\r\n"?=HYPERLINK/m, 'dá para desligar');
});

test('CSV: o nome da coluna também é protegido', () => {
  assert.equal(paraCsv({ colunas: ['=A'], linhas: [] }), "'=A\r\n");
});

test('JSON: lista de objetos com todas as colunas na ordem, nulo onde faltou', () => {
  const objetos = JSON.parse(paraJson({ colunas: ['B', 'A'], linhas: [{ A: 1 }, { B: 'x', A: 2 }] }));
  assert.deepEqual(objetos, [{ B: null, A: 1 }, { B: 'x', A: 2 }]);
  assert.deepEqual(Object.keys(objetos[0]!), ['B', 'A']);
  assert.equal(paraJson({ colunas: ['A'], linhas: [] }), '[]\n');
});

test('texto: colunas alinhadas, quebra vira espaço e texto longo é cortado', () => {
  assert.equal(
    paraTexto({ colunas: ['ID', 'NOME'], linhas: [{ ID: 1, NOME: 'a\nb' }, { ID: 100, NOME: 'x'.repeat(60) }] }, 10),
    ['ID   NOME', '---  ----------', '1    a b', `100  ${'x'.repeat(9)}…`, ''].join('\n'),
  );
  assert.equal(paraTexto({ colunas: [], linhas: [] }), '(sem colunas)\n');
  assert.equal(paraTexto({ colunas: ['A'], linhas: [] }), 'A\n-\n', 'sem linhas, só o cabeçalho');
});
