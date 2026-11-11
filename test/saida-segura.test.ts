import assert from 'node:assert/strict';
import test from 'node:test';

import { semControle } from '../src/saida-segura.js';
import { paraTexto } from '../src/rm/tabela.js';

test('semControle: escape e outros controles viram ?, e a quebra de linha e o tab ficam só quando pedido', () => {
  assert.equal(semControle('a\u001b[31mb\u0007c\u0000d\u007fe\u009bf'), 'a?[31mb?c?d?e?f');
  assert.equal(semControle('linha1\nlinha2\tx\r'), 'linha1?linha2?x?');
  assert.equal(semControle('linha1\nlinha2\tx\u001b[2J', true), 'linha1\nlinha2\tx?[2J');
  assert.equal(semControle('acentuação ç ã 😀'), 'acentuação ç ã 😀');
});

test('a tabela de texto do terminal não imprime controle vindo do banco, nem no cabeçalho', () => {
  const t = paraTexto({ colunas: ['A\u001b[31m', 'B'], linhas: [{ 'A\u001b[31m': 'x\u001b]0;titulo\u0007y', B: 'ok\u0000' }] });
  assert.ok(!/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(t.replace(/\n/g, '')), JSON.stringify(t));
  assert.match(t, /^A\?\[31m +B\n/);
});
