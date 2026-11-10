import assert from 'node:assert/strict';
import test from 'node:test';

import { ErroFluigctl } from '../src/errors.js';
import type { ServidorRm } from '../src/rm/config.js';
import { codigoDeTrabalho, executarSqlLivreRm, MARCA_TRABALHO, validarSqlLivre } from '../src/rm/consulta-livre.js';
import { ErroExecucaoRm, type ClienteRm } from '../src/rm/dataserver.js';
import { lerArquivoSentenca, sentencasDoXml, type Sentenca } from '../src/rm/sentenca.js';

const rm = (extra: Partial<ServidorRm> = {}): ServidorRm => ({ url: 'http://rm.exemplo/wsDataServer', username: 'integracao', passwordEnv: 'X', ...extra });

function clienteFake(opcoes: { aoGravar?: (s: Sentenca) => Sentenca; semGravar?: boolean } = {}) {
  const guardada = new Map<string, { sentenca: Sentenca; xml: string }>();
  const eventos: string[] = [];
  const cliente = {
    async ler(c: number, a: string, codigo: string) { eventos.push(`ler ${codigo}`); return guardada.get(`${c};${a};${codigo}`); },
    async gravar(c: number, a: string, xml: string) {
      eventos.push('gravar');
      if (opcoes.semGravar) return 'x';
      let s = sentencasDoXml(xml)[0]!;
      if (opcoes.aoGravar) s = opcoes.aoGravar(s);
      guardada.set(`${c};${a};${s.codigo}`, { sentenca: s, xml });
      return 'ok';
    },
    async executar(_c: number, _a: string, codigo: string) {
      eventos.push(`executar ${codigo}`);
      const atual = [...guardada.values()].find((x) => x.sentenca.codigo === codigo)!;
      await new Promise((r) => setTimeout(r, 5));
      return { colunas: ['SQL'], linhas: [{ SQL: atual.sentenca.sql.trim() }], tempoMs: 1 };
    },
  } as unknown as ClienteRm;
  return { cliente, guardada, eventos };
}

test('o código de trabalho é estável, tem o formato ZZ.FLCTL.<6> e muda com o usuário do RM e com o servidor', () => {
  const a = codigoDeTrabalho(rm());
  assert.match(a, /^ZZ\.FLCTL\.[0-9A-F]{6}$/);
  assert.ok(a.length <= 16);
  assert.equal(codigoDeTrabalho(rm()), a);
  assert.notEqual(codigoDeTrabalho(rm({ username: 'outro' })), a);
  assert.notEqual(codigoDeTrabalho(rm({ url: 'http://outro/wsDataServer' })), a);
});

test('SQL livre: só consulta e sem parâmetros :NOME', () => {
  validarSqlLivre('X', 'SELECT 1');
  for (const sql of ['SELECT * INTO T FROM X', 'DELETE FROM T', '', 'SELECT 1; SELECT 2']) assert.throws(() => validarSqlLivre('X', sql), (e) => e instanceof ErroFluigctl && e.codigo === 2, sql);
  assert.throws(() => validarSqlLivre('X', 'SELECT * FROM T WHERE A = :PAR_A'), /não aceita parâmetros \(:PAR_A\)/);
});

test('grava a sentença de trabalho, confere, executa; o mesmo SQL de novo não regrava; outro SQL atualiza', async () => {
  const { cliente, guardada, eventos } = clienteFake();
  const r1 = await executarSqlLivreRm({ rm: rm(), cliente, sql: 'SELECT 1 AS V' });
  assert.equal(r1.codigo, codigoDeTrabalho(rm()));
  assert.deepEqual(r1.linhas, [{ SQL: 'SELECT 1 AS V' }]);
  const guardadaUma = [...guardada.values()][0]!.sentenca;
  assert.ok(guardadaUma.titulo.startsWith(MARCA_TRABALHO));
  assert.equal(eventos.filter((e) => e === 'gravar').length, 1);

  await executarSqlLivreRm({ rm: rm(), cliente, sql: 'SELECT 1 AS V' });
  assert.equal(eventos.filter((e) => e === 'gravar').length, 1, 'igual: não regrava');

  const r3 = await executarSqlLivreRm({ rm: rm(), cliente, sql: 'SELECT 2 AS V' });
  assert.equal(r3.linhas[0]!.SQL, 'SELECT 2 AS V');
  assert.equal(eventos.filter((e) => e === 'gravar').length, 2);
  assert.equal(guardada.size, 1, 'sempre a mesma sentença');
  // A ordem importa: gravou e leu de volta antes de executar.
  const i = eventos.lastIndexOf('gravar');
  assert.deepEqual(eventos.slice(i, i + 3), ['gravar', `ler ${r3.codigo}`, `executar ${r3.codigo}`]);
});

test('recusa produção, SQL que escreve, e nada é gravado', async () => {
  const { cliente, eventos } = clienteFake();
  await assert.rejects(executarSqlLivreRm({ rm: rm({ prod: true }), cliente, sql: 'SELECT 1' }), (e) => e instanceof ErroFluigctl && e.codigo === 5 && /produção/.test(e.message));
  await assert.rejects(executarSqlLivreRm({ rm: rm(), cliente, sql: 'SELECT * INTO X FROM Y' }), /INTO/);
  assert.deepEqual(eventos, []);
});

test('não sobrescreve uma sentença que não é a de trabalho, e diz se o RM devolve outra coisa', async () => {
  const { cliente, guardada } = clienteFake();
  const codigo = codigoDeTrabalho(rm());
  guardada.set(`0;T;${codigo}`, { sentenca: lerArquivoSentenca(`-- codigo: ${codigo}\n-- titulo: Relatório do financeiro\n\nSELECT 9`), xml: '' });
  await assert.rejects(executarSqlLivreRm({ rm: rm(), cliente, sql: 'SELECT 1' }), (e) => e instanceof ErroExecucaoRm && /já é de outra sentença/.test(e.message));
  assert.equal([...guardada.values()][0]!.sentenca.sql, 'SELECT 9', 'a alheia ficou intacta');

  const torto = clienteFake({ aoGravar: (s) => ({ ...s, sql: 'SELECT 0' }) });
  await assert.rejects(executarSqlLivreRm({ rm: rm(), cliente: torto.cliente, sql: 'SELECT 1' }), (e) => e instanceof ErroExecucaoRm && /devolve outra \(SQL\)/.test(e.message));
  assert.ok(!torto.eventos.some((e) => e.startsWith('executar')), 'não executa o que não conferiu');
});

test('duas consultas ao mesmo tempo não se misturam: cada uma executa o seu SQL', async () => {
  const { cliente } = clienteFake();
  const [a, b, c] = await Promise.all(['SELECT 1 AS A', 'SELECT 2 AS B', 'SELECT 3 AS C'].map((sql) => executarSqlLivreRm({ rm: rm(), cliente, sql })));
  assert.deepEqual([a!.linhas[0]!.SQL, b!.linhas[0]!.SQL, c!.linhas[0]!.SQL], ['SELECT 1 AS A', 'SELECT 2 AS B', 'SELECT 3 AS C']);
});
