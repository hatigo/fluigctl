import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { addRm, comoServidorParaPorteiro, defaultRmPasswordEnv, listRms, loadRmConfig, removeRm, resolveRm, resolveRmPassword, saveRmConfig, setProdRm, validarUrlRm } from '../src/rm/config.js';

const VAZIA = { version: 1 as const, rms: {} };

test('a URL do wsDataServer é validada e normalizada', () => {
  assert.equal(validarUrlRm('https://rm.exemplo.com.br:8051/wsDataServer/'), 'https://rm.exemplo.com.br:8051/wsDataServer');
  assert.throws(() => validarUrlRm('rm.exemplo.com.br'), /URL do RM inválida/);
  assert.throws(() => validarUrlRm('ftp://rm.exemplo.com.br/x'), /http:\/\/ ou https:\/\//);
  assert.throws(() => validarUrlRm('https://u:s@rm.exemplo.com.br/wsDataServer'), /usuário nem senha/);
  assert.throws(() => validarUrlRm('https://rm.exemplo.com.br/wsDataServer?wsdl'), /sem \/MEX/);
  assert.throws(() => validarUrlRm('https://rm.exemplo.com.br/wsDataServer/MEX'), /sem \/MEX/);
});

test('cadastrar um RM guarda só o que é preciso, e nunca a senha', () => {
  const c = addRm(VAZIA, 'cetenco-hml', { url: 'http://rm.exemplo:8051/wsDataServer', username: 'integracao' });
  assert.deepEqual(c.rms['cetenco-hml'], { url: 'http://rm.exemplo:8051/wsDataServer', username: 'integracao', passwordEnv: 'RM_CETENCO_HML_PASSWORD' });
  assert.equal(defaultRmPasswordEnv('a-b'), 'RM_A_B_PASSWORD');
  assert.doesNotMatch(JSON.stringify(c), /senha|password":/i);
});

test('nome inválido, repetido ou RM desconhecido são recusados com mensagem', () => {
  const c = addRm(VAZIA, 'hml', { url: 'http://x/wsDataServer', username: 'u' });
  assert.throws(() => addRm(c, 'HML!', { url: 'http://x/wsDataServer', username: 'u' }), /nome de RM inválido/);
  assert.throws(() => addRm(c, 'hml', { url: 'http://x/wsDataServer', username: 'u' }), /já existe/);
  assert.throws(() => resolveRm(c, 'prod'), /não está cadastrado.*Disponíveis: hml/);
  assert.throws(() => removeRm(c, 'prod'), /não está cadastrado/);
  assert.deepEqual(removeRm(c, 'hml'), VAZIA);
});

test('marcar como produção e listar', () => {
  const c = setProdRm(addRm(VAZIA, 'prod', { url: 'http://x/wsDataServer', username: 'u' }), 'prod', true);
  assert.equal(c.rms['prod']!.prod, true);
  assert.match(listRms(c), /prod .*PRODUÇÃO/);
  assert.equal(setProdRm(c, 'prod', false).rms['prod']!.prod, undefined);
  assert.match(listRms(VAZIA), /nenhum RM cadastrado/);
});

test('o porteiro de produção recebe o RM como um servidor com a mesma marca', () => {
  const rm = addRm(VAZIA, 'p', { url: 'https://rm.exemplo:8051/wsDataServer', username: 'u', prod: true }).rms['p']!;
  const s = comoServidorParaPorteiro(rm);
  assert.deepEqual([s.host, s.port, s.ssl, s.username, s.prod], ['rm.exemplo', 8051, true, 'u', true]);
});

test('a configuração é gravada e lida de volta; arquivo ausente vale vazio', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rm-config-'));
  const caminho = join(dir, 'rm.json');
  assert.deepEqual(loadRmConfig(caminho), VAZIA);
  const c = addRm(VAZIA, 'hml', { url: 'http://x/wsDataServer', username: 'u' });
  saveRmConfig(c, caminho);
  assert.deepEqual(loadRmConfig(caminho), c);
  writeFileSync(caminho, '{ quebrado');
  assert.throws(() => loadRmConfig(caminho), /não é JSON válido/);
});

test('a senha vem da variável de ambiente ou do arquivo de senhas, e a falta dela é explicada', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rm-senha-'));
  const env = join(dir, 'env');
  writeFileSync(env, "export RM_TESTE_RM_PASSWORD='do-arquivo'\n");
  chmodSync(env, 0o600);
  const rm = addRm(VAZIA, 'teste-rm', { url: 'http://x/wsDataServer', username: 'u' }).rms['teste-rm']!;

  delete process.env['RM_TESTE_RM_PASSWORD'];
  assert.equal(resolveRmPassword(rm, env), 'do-arquivo');
  process.env['RM_TESTE_RM_PASSWORD'] = 'do-ambiente';
  try {
    assert.equal(resolveRmPassword(rm, env), 'do-ambiente');
  } finally {
    delete process.env['RM_TESTE_RM_PASSWORD'];
  }
  assert.throws(() => resolveRmPassword(rm, join(dir, 'nao-existe')), (e: Error & { codigo?: number }) => /RM_TESTE_RM_PASSWORD não está definida/.test(e.message) && e.codigo === 4);
});
