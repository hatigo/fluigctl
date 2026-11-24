import test from 'node:test';
import assert from 'node:assert/strict';

import { resolvePassword, resolveServer, senhaDoComando, serverUrl } from '../src/config.js';

const SEM_ARQUIVO = '/caminho/que/nao/existe/env';

const config = {
  version: 1 as const,
  servers: {
    'cetenco-hml': {
      host: 'homolog.cetenco.com.br',
      port: 8080,
      ssl: false,
      username: 'thiago.ferreira',
      companyId: 1,
      userCode: 'thiago.ferreira',
      passwordEnv: 'FLUIG_CETENCO_HML_PASSWORD',
    },
  },
};

test('resolveServer devolve o servidor cadastrado pelo nome', () => {
  const server = resolveServer(config, 'cetenco-hml');

  assert.equal(server.host, 'homolog.cetenco.com.br');
  assert.equal(server.username, 'thiago.ferreira');
});

test('resolveServer lista os nomes disponíveis quando o servidor não existe', () => {
  assert.throws(
    () => resolveServer(config, 'cetenco-prod'),
    /cetenco-prod.*cetenco-hml/s,
  );
});

test('resolvePassword lê a senha da variável de ambiente do servidor', () => {
  const server = config.servers['cetenco-hml']!;
  process.env['FLUIG_CETENCO_HML_PASSWORD'] = 'segredo-de-teste';

  try {
    assert.equal(resolvePassword(server, SEM_ARQUIVO), 'segredo-de-teste');
  } finally {
    delete process.env['FLUIG_CETENCO_HML_PASSWORD'];
  }
});

test('resolvePassword nomeia a variável que falta definir', () => {
  const server = config.servers['cetenco-hml']!;
  delete process.env['FLUIG_CETENCO_HML_PASSWORD'];

  // Caminho inexistente de propósito: o teste não pode depender do arquivo de
  // senhas real da máquina, nem lê-lo.
  assert.throws(
    () => resolvePassword(server, SEM_ARQUIVO),
    /FLUIG_CETENCO_HML_PASSWORD/,
  );
});

test('resolvePassword recusa variável definida como string vazia', () => {
  const server = config.servers['cetenco-hml']!;
  process.env['FLUIG_CETENCO_HML_PASSWORD'] = '';

  try {
    assert.throws(() => resolvePassword(server, SEM_ARQUIVO), /FLUIG_CETENCO_HML_PASSWORD/);
  } finally {
    delete process.env['FLUIG_CETENCO_HML_PASSWORD'];
  }
});

test('serverUrl omite a porta quando é a padrão do esquema', () => {
  assert.equal(
    serverUrl({ ...config.servers['cetenco-hml']!, ssl: true, port: 443 }),
    'https://homolog.cetenco.com.br',
  );
  assert.equal(
    serverUrl({ ...config.servers['cetenco-hml']!, ssl: false, port: 80 }),
    'http://homolog.cetenco.com.br',
  );
});

test('serverUrl mantém a porta quando não é a padrão', () => {
  assert.equal(
    serverUrl(config.servers['cetenco-hml']!),
    'http://homolog.cetenco.com.br:8080',
  );
});

const comComando = { ...config.servers['cetenco-hml']!, passwordCmd: 'cofre ler fluig' };

test('resolvePassword usa o comando de senha quando a variável não está definida', () => {
  delete process.env['FLUIG_CETENCO_HML_PASSWORD'];
  // printf sem quebra e echo com quebra: as duas formas chegam iguais.
  assert.equal(resolvePassword({ ...comComando, passwordCmd: "printf 'do-cofre'" }, SEM_ARQUIVO, false), 'do-cofre');
  assert.equal(resolvePassword({ ...comComando, passwordCmd: 'echo do-cofre' }, SEM_ARQUIVO, false), 'do-cofre');
});

test('resolvePassword prefere a variável de ambiente ao comando de senha', () => {
  process.env['FLUIG_CETENCO_HML_PASSWORD'] = 'do-ambiente';
  try {
    assert.equal(resolvePassword({ ...comComando, passwordCmd: 'exit 1' }, SEM_ARQUIVO, false), 'do-ambiente');
  } finally {
    delete process.env['FLUIG_CETENCO_HML_PASSWORD'];
  }
});

test('senhaDoComando corta só a última quebra de linha', () => {
  assert.equal(senhaDoComando(comComando, () => 'com espaço \n'), 'com espaço ');
  assert.equal(senhaDoComando(comComando, () => 'linha\r\n'), 'linha');
});

test('senhaDoComando falha com código 4 sem vazar a saída', () => {
  const falha = () => {
    const erro = new Error('segredo-que-nao-pode-aparecer') as Error & { status: number };
    erro.status = 44;
    throw erro;
  };
  assert.throws(
    () => senhaDoComando(comComando, falha),
    (e: unknown) => {
      const msg = (e as Error).message;
      return (e as { codigo?: number }).codigo === 4 && /saída 44/.test(msg) && !/segredo-que-nao-pode-aparecer/.test(msg);
    },
  );
});

test('senhaDoComando recusa saída vazia', () => {
  assert.throws(() => senhaDoComando(comComando, () => '\n'), /não imprimiu nada/);
});
