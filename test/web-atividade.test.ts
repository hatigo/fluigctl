import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { registrar } from '../src/diario.js';
import { startWebApp } from '../src/web/server.js';

async function fixture(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'web-atv-')), root = join(home, 'project'), config = join(home, 'config');
  const estadoAntes = process.env['XDG_STATE_HOME'];
  process.env['XDG_STATE_HOME'] = join(home, 'estado');
  mkdirSync(root, { recursive: true });
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config } },
    sqlHistory: { directory: join(home, 'hist') },
    history: { directory: join(home, 'operations') },
  });
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  const post = (corpo: unknown, extra: Record<string, string> = { origin: url.origin }, cab: Record<string, string> = headers) => fetch(url.origin + '/api/atividade', { method: 'POST', headers: { ...cab, 'content-type': 'application/json', ...extra }, body: JSON.stringify(corpo) });
  t.after(async () => { await app.close(); if (estadoAntes === undefined) delete process.env['XDG_STATE_HOME']; else process.env['XDG_STATE_HOME'] = estadoAntes; rmSync(home, { recursive: true, force: true }); });
  return { post };
}
const entrada = (comando: string) => ({ ator: 'agente' as const, comando, efeito: 'leitura' as const, simulacao: false, projeto: '/p', args: '', estado: 'ok' as const });

test('atividade: lista o diário, devolve só o que veio depois e recomeça se o arquivo trocou', async (t) => {
  const h = await fixture(t);
  assert.deepEqual((await (await h.post({})).json()).entradas, [], 'sem diário, vazio');
  registrar(entrada('um')); registrar(entrada('dois'));
  const a = await (await h.post({ limite: 300 })).json();
  assert.deepEqual(a.entradas.map((e: { comando: string }) => e.comando), ['um', 'dois']);
  registrar(entrada('tres'));
  const b = await (await h.post({ desde: a.posicao, geracao: a.geracao })).json();
  assert.deepEqual([b.entradas.map((e: { comando: string }) => e.comando), b.reiniciado], [['tres'], false]);
  const c = await (await h.post({ desde: b.posicao, geracao: 'outra' })).json();
  assert.equal(c.reiniciado, true);
  assert.equal(c.entradas.length, 3);
});

test('atividade: a rota exige sessão e origem, e recusa campo fora do contrato', async (t) => {
  const h = await fixture(t);
  assert.equal((await h.post({}, {})).status, 403, 'sem origem');
  assert.equal((await h.post({}, { origin: 'http://evil.example' })).status, 403);
  assert.equal((await h.post({}, undefined, {})).status, 401, 'sem sessão');
  for (const ruim of [{ extra: 1 }, { desde: -1 }, { desde: 1.5 }, { desde: 'x' }, { limite: 'x' }, { geracao: 5 }, { geracao: 'x'.repeat(41) }, [], 'texto']) assert.equal((await h.post(ruim)).status, 400, JSON.stringify(ruim));
});
