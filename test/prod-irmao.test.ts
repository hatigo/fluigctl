import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveServer, type Config, type Server } from '../src/config.js';
import { chaveDoServico, resolveRm, type ConfigRm } from '../src/rm/config.js';

const rm = (url: string, prod = false) => ({ url, username: 'u', passwordEnv: 'X', ...(prod ? { prod: true } : {}) });

test('RM: um alias sem prod que aponta para o mesmo serviço de um alias de produção também é produção', () => {
  const cfg: ConfigRm = { version: 1, rms: {
    producao: rm('http://rm.cliente.com.br:8051/wsDataServer', true),
    atalho: rm('http://RM.Cliente.com.br:8051/outro/caminho'),
    homolog: rm('http://rm-hml.cliente.com.br:8051/wsDataServer'),
    outraPorta: rm('http://rm.cliente.com.br:8052/wsDataServer'),
    semPorta: rm('https://rm.cliente.com.br/wsDataServer'),
    semPortaProd: rm('https://RM.cliente.com.br:443/x', true),
  } };
  assert.equal(resolveRm(cfg, 'atalho').prod, true, 'mesmo host e porta, outro caminho e outra caixa');
  assert.equal(resolveRm(cfg, 'producao').prod, true);
  assert.equal(resolveRm(cfg, 'homolog').prod, undefined, 'outro host');
  assert.equal(resolveRm(cfg, 'outraPorta').prod, undefined, 'outra porta');
  assert.equal(resolveRm(cfg, 'semPorta').prod, true, 'a porta padrão do https é a 443');
  assert.equal(cfg.rms['atalho']!.prod, undefined, 'o cadastro em si não é alterado');
  assert.equal(chaveDoServico('isto não é url'), undefined);
  assert.equal(resolveRm({ version: 1, rms: { a: rm('isto não é url') } }, 'a').prod, undefined);
});

test('Fluig: mesmo host e porta de um servidor de produção é produção', () => {
  const s = (host: string, port: number, prod = false): Server => ({ host, port, ssl: false, username: 'u', companyId: 1, userCode: 'u', passwordEnv: 'X', ...(prod ? { prod: true } : {}) });
  const cfg: Config = { version: 1, servers: { prod: s('fluig.cliente.com.br', 8021, true), atalho: s('FLUIG.cliente.com.br', 8021), hml: s('hml.cliente.com.br', 8021), outraPorta: s('fluig.cliente.com.br', 8080) } };
  assert.equal(resolveServer(cfg, 'atalho').prod, true);
  assert.equal(resolveServer(cfg, 'hml').prod, undefined);
  assert.equal(resolveServer(cfg, 'outraPorta').prod, undefined);
  assert.equal(cfg.servers['atalho']!.prod, undefined);
});
