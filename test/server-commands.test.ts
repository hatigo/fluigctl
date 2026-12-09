import test from 'node:test';
import assert from 'node:assert/strict';

import type { Config } from '../src/config.js';
import {
  addServer,
  defaultPasswordEnv,
  listServers,
  removeServer,
  setProd,
} from '../src/commands/server.js';

const vazia: Config = { version: 1, servers: {} };

const entrada = {
  host: 'homolog.exemplo.com.br',
  port: 8021,
  ssl: false,
  username: 'integracao.fluig',
  companyId: 1,
  userCode: 'Integracao.Fluig',
};

test('defaultPasswordEnv deriva o nome da variável a partir do servidor', () => {
  assert.equal(defaultPasswordEnv('exemplo-prod'), 'FLUIG_EXEMPLO_PROD_PASSWORD');
  assert.equal(defaultPasswordEnv('sebrae-rn-hml'), 'FLUIG_SEBRAE_RN_HML_PASSWORD');
});

test('addServer grava o servidor com a variável de senha derivada', () => {
  const config = addServer(vazia, 'exemplo-hml', entrada);

  assert.equal(config.servers['exemplo-hml']!.passwordEnv, 'FLUIG_EXEMPLO_HML_PASSWORD');
  assert.equal(config.servers['exemplo-hml']!.host, 'homolog.exemplo.com.br');
});

test('addServer não altera a config recebida', () => {
  addServer(vazia, 'exemplo-hml', entrada);

  assert.deepEqual(vazia.servers, {});
});

test('addServer recusa nome duplicado', () => {
  const config = addServer(vazia, 'exemplo-hml', entrada);

  assert.throws(() => addServer(config, 'exemplo-hml', entrada), /já existe/i);
});

test('addServer recusa nome que não é slug', () => {
  assert.throws(() => addServer(vazia, 'EXEMPLO HML', entrada), /nome/i);
});

test('addServer nunca aceita uma senha no objeto do servidor', () => {
  const config = addServer(vazia, 'exemplo-hml', {
    ...entrada,
    password: 'segredo',
  } as never);

  assert.equal(JSON.stringify(config).includes('segredo'), false);
  assert.equal('password' in config.servers['exemplo-hml']!, false);
});

test('removeServer tira o servidor e reclama de nome inexistente', () => {
  const config = addServer(vazia, 'exemplo-hml', entrada);

  assert.deepEqual(removeServer(config, 'exemplo-hml').servers, {});
  assert.throws(() => removeServer(config, 'nao-existe'), /nao-existe/);
});

test('listServers marca produção e mostra a variável de senha', () => {
  let config = addServer(vazia, 'exemplo-hml', entrada);
  config = addServer(config, 'exemplo-prod', { ...entrada, ssl: true, port: 443, prod: true });

  const saida = listServers(config);

  assert.match(saida, /exemplo-hml/);
  assert.match(saida, /http:\/\/homolog\.exemplo\.com\.br:8021/);
  assert.match(saida, /https:\/\/homolog\.exemplo\.com\.br\b/);
  assert.match(saida, /PRODUÇÃO/);
  assert.match(saida, /FLUIG_EXEMPLO_PROD_PASSWORD/);
});

test('listServers explica que não há servidor em vez de imprimir vazio', () => {
  assert.match(listServers(vazia), /nenhum servidor/i);
});

test('setProd marca e desmarca um servidor como produção', () => {
  const config = addServer(vazia, 'exemplo-hml', entrada);

  assert.equal(setProd(config, 'exemplo-hml', true).servers['exemplo-hml']!.prod, true);

  const marcado = setProd(config, 'exemplo-hml', true);
  assert.equal(setProd(marcado, 'exemplo-hml', false).servers['exemplo-hml']!.prod, undefined);
});

test('setProd reclama de servidor inexistente', () => {
  assert.throws(() => setProd(vazia, 'fantasma', true), /fantasma/);
});

test('setProd não altera a config recebida', () => {
  const config = addServer(vazia, 'exemplo-hml', entrada);

  setProd(config, 'exemplo-hml', true);

  assert.equal(config.servers['exemplo-hml']!.prod, undefined);
});
