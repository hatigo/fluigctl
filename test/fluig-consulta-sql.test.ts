import assert from 'node:assert/strict';
import test from 'node:test';

import type { Server } from '../src/config.js';
import { consultarSqlFluig, DATASET_SQL, ErroConsultaFluig, versaoDoScript } from '../src/fluig/consulta-sql.js';
import { ErroFluigctl } from '../src/errors.js';

const server: Server = { host: 'fluig.exemplo', port: 8080, ssl: false, username: 'u', companyId: 1, userCode: 'u', passwordEnv: 'X' };
type Restricoes = Array<{ campo: string; inicial: string; final: string; tipo: 1 }>;

function fake(respostas: { versao?: unknown; consulta?: unknown }) {
  const pedidos: Restricoes[] = [];
  const consultar = async (restricoes: Restricoes) => {
    pedidos.push(restricoes);
    const r = restricoes[0]!.campo === 'OPERACAO' ? respostas.versao : respostas.consulta;
    return r as never;
  };
  return { pedidos, consultar };
}
const versaoCerta = { colunas: ['VERSAO'], linhas: [{ VERSAO: versaoDoScript() }] };

test('consulta o Fluig: confere a versão, manda o SQL em base64 com o limite + 1 e devolve as linhas', async () => {
  const f = fake({ versao: versaoCerta, consulta: { colunas: ['A', 'B'], linhas: [{ A: '1', B: 'ç' }] } });
  const r = await consultarSqlFluig({ server, nome: 'hml', senha: 's', sql: "SELECT 'ç' AS B", consultar: f.consultar });
  assert.deepEqual(r.colunas, ['A', 'B']);
  assert.equal(r.truncado, false);
  assert.deepEqual(f.pedidos[0], [{ campo: 'OPERACAO', inicial: 'VERSAO', final: 'VERSAO', tipo: 1 }]);
  const segundo = f.pedidos[1]!;
  assert.equal(Buffer.from(segundo.find((x) => x.campo === 'QUERY_B64')!.inicial, 'base64').toString('utf8'), "SELECT 'ç' AS B");
  assert.equal(segundo.find((x) => x.campo === 'LIMIT')!.inicial, '5001');
});

test('mais linhas que o limite: corta e avisa que houve corte', async () => {
  const f = fake({ versao: versaoCerta, consulta: { colunas: ['N'], linhas: [{ N: '1' }, { N: '2' }, { N: '3' }] } });
  const r = await consultarSqlFluig({ server, senha: 's', sql: 'SELECT 1', limite: 2, consultar: f.consultar });
  assert.equal(r.linhas.length, 2);
  assert.equal(r.truncado, true);
  assert.equal(f.pedidos[1]!.find((x) => x.campo === 'LIMIT')!.inicial, '3');
});

test('dataset ausente ou de outra versão: diz como instalar, sem executar o SQL', async () => {
  for (const [versao, texto] of [[undefined, /não está instalado.*fluigctl sql install --server hml/], [{ colunas: ['VERSAO'], linhas: [{ VERSAO: '0' }] }, /versão 0.*fluigctl sql install --server hml/], [{ colunas: ['STATUS', 'MESSAGE'], linhas: [] }, /não está instalado/]] as const) {
    const f = fake({ versao });
    await assert.rejects(consultarSqlFluig({ server, nome: 'hml', senha: 's', sql: 'SELECT 1', consultar: f.consultar }), (e) => e instanceof ErroConsultaFluig && e.codigo === 3 && texto.test(e.message));
    assert.equal(f.pedidos.length, 1, 'só perguntou a versão');
  }
});

test('erro do dataset vira mensagem; resposta vazia aponta o log; SQL que escreve nem sai do fluigctl', async () => {
  const f = fake({ versao: versaoCerta, consulta: { colunas: ['STATUS', 'MESSAGE'], linhas: [{ STATUS: 'ERROR', MESSAGE: 'Invalid object name X' }] } });
  await assert.rejects(consultarSqlFluig({ server, senha: 's', sql: 'SELECT 1', consultar: f.consultar }), (e) => e instanceof ErroConsultaFluig && e.codigo === 7 && /recusou a consulta: Invalid object name X/.test(e.message));
  const vazio = fake({ versao: versaoCerta, consulta: undefined });
  await assert.rejects(consultarSqlFluig({ server, senha: 's', sql: 'SELECT 1', consultar: vazio.consultar }), /não devolveu colunas.*log/);
  const escrita = fake({ versao: versaoCerta });
  await assert.rejects(consultarSqlFluig({ server, senha: 's', sql: 'SELECT * INTO X FROM Y', consultar: escrita.consultar }), (e) => e instanceof ErroFluigctl && e.codigo === 2);
  assert.equal(escrita.pedidos.length, 0);
  assert.equal(DATASET_SQL, 'dsFluigctlSql');
});
