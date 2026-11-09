import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';

async function fixture(t: test.TestContext, prod = false) {
  const home = mkdtempSync(join(tmpdir(), 'web-artifacts-'));
  const root = join(home, 'project');
  mkdirSync(join(root, 'events'), { recursive: true });
  mkdirSync(join(root, 'mechanisms'), { recursive: true });
  mkdirSync(join(home, 'config'));
  writeFileSync(join(root, 'events/afterProcessCreate.js'), 'global code v1\n');
  writeFileSync(join(root, 'mechanisms/MEC_ALCADAS.js'), 'mechanism code v1\n');
  writeFileSync(join(home, 'config/servers.json'), JSON.stringify({ version: 1, servers: { fixture: { host: 'example.invalid', port: 443, ssl: true, username: 'synthetic', companyId: 1, userCode: 'fixture', passwordEnv: 'FIXTURE_PASSWORD', ...(prod ? { prod: true } : {}) } } }), { mode: 0o600 });
  writeFileSync(join(home, 'config/env'), "export FIXTURE_PASSWORD='synthetic-password'\n", { mode: 0o600 });
  let events = [{ eventId: 'afterProcessCreate', codigo: 'old event\n' }];
  type FakeMechanism = { mecanismoId: string; codigo: string; nome: string; descricao: string; bruto: Record<string, unknown> };
  let mechanisms: FakeMechanism[] = [{ mecanismoId: 'MEC_ALCADAS', codigo: 'old mechanism\n', nome: 'Alçadas', descricao: 'Mecanismo', bruto: { attributionMecanismPK: { companyId: 1, attributionMecanismId: 'MEC_ALCADAS' }, name: 'Alçadas', description: 'Mecanismo', attributionMecanismDescription: 'old mechanism\n' } }];
  let eventWrites = 0, mechanismWrites = 0, eventLists = 0, mechanismLists = 0;
  const eventClient = { async listar() { eventLists++; return events.map((item) => ({ ...item })); }, async gravar(lista: { eventId: string; codigo: string }[]) { eventWrites++; events = lista.map((item) => ({ ...item })); }, async remover() {} };
  const mechanismClient = { async listar() { mechanismLists++; return mechanisms.map((item) => ({ ...item, bruto: { ...item.bruto } })); }, async criar() {}, async atualizar(value: Record<string, unknown>) { mechanismWrites++; mechanisms = mechanisms.map((item) => item.mecanismoId === 'MEC_ALCADAS' ? { ...item, codigo: String(value['attributionMecanismDescription']), bruto: value } : item); } };
  const backupDirectory = join(home, 'backups');
  const app = await startWebApp(root, { servers: { configFile: join(home, 'config/servers.json') }, artifacts: { backupDirectory, eventClient: async () => eventClient, mechanismClient: async () => mechanismClient } });
  const url = new URL(app.url);
  const headers: Record<string, string> = { authorization: `Bearer ${url.hash.slice(1)}`, origin: url.origin, 'content-type': 'application/json' };
  let context = await (await fetch(url.origin + '/api/context', { headers })).json() as { revision: string; serversRevision: string };
  context = await (await fetch(url.origin + '/api/context', { method: 'POST', headers, body: JSON.stringify({ revision: context.revision, kind: 'server', value: 'fixture', serversRevision: context.serversRevision }) })).json() as typeof context;
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const post = (path: string, body: unknown) => fetch(url.origin + path, { method: 'POST', headers: { ...headers, 'x-fluigctl-context': context.revision }, body: JSON.stringify(body) });
  return { root, backupDirectory, origin: url.origin, headers, context, post, eventClient, mechanismClient, counts: () => ({ eventWrites, mechanismWrites, eventLists, mechanismLists }), setEvents: (value: typeof events) => { events = value; }, setMechanisms: (value: typeof mechanisms) => { mechanisms = value; } };
}

test('event artifact prepare/execute writes once, verifies and keeps a private backup', async (t) => {
  const h = await fixture(t);
  const prepared = await h.post('/api/artifacts/prepare', { path: 'events/afterProcessCreate.js' });
  assert.equal(prepared.status, 200, await prepared.clone().text());
  const plan = await prepared.json() as { operation: string; action: string; equal: boolean };
  assert.equal(plan.action, 'update');
  assert.equal(plan.equal, false);
  assert.deepEqual(h.counts(), { eventWrites: 0, mechanismWrites: 0, eventLists: 1, mechanismLists: 0 });
  const executed = await h.post('/api/artifacts/execute', { operation: plan.operation });
  assert.equal(executed.status, 200, await executed.clone().text());
  const result = await executed.json() as { state: string; backup: string };
  assert.equal(result.state, 'verified');
  assert.equal(h.counts().eventWrites, 1);
  assert.equal(readFileSync(join(h.root, 'events/afterProcessCreate.js'), 'utf8'), 'global code v1\n');
  assert.equal(readdirSync(h.backupDirectory).length, 1);
  assert.match(readFileSync(join(h.backupDirectory, readdirSync(h.backupDirectory)[0]!), 'utf8'), /old event/);
});

test('mechanism prepare/execute updates the existing object and preserves server fields', async (t) => {
  const h = await fixture(t);
  const prepared = await h.post('/api/artifacts/prepare', { path: 'mechanisms/MEC_ALCADAS.js' });
  assert.equal(prepared.status, 200, await prepared.clone().text());
  const plan = await prepared.json() as { operation: string; action: string };
  assert.equal(plan.action, 'update');
  const executed = await h.post('/api/artifacts/execute', { operation: plan.operation });
  assert.equal(executed.status, 200, await executed.clone().text());
  assert.equal((await executed.json() as { state: string }).state, 'verified');
  assert.equal(h.counts().mechanismWrites, 1);
});

test('artifact prepare/execute reject production, changed local/remote code and unknown mechanisms', async (t) => {
  const prod = await fixture(t, true);
  const blocked = await prod.post('/api/artifacts/prepare', { path: 'events/afterProcessCreate.js' });
  assert.equal(blocked.status, 200);
  assert.equal((await blocked.json() as { blocked: boolean }).blocked, true);
  assert.equal(prod.counts().eventLists, 0);

  const h = await fixture(t);
  const prepared = await h.post('/api/artifacts/prepare', { path: 'events/afterProcessCreate.js' });
  const plan = await prepared.json() as { operation: string };
  writeFileSync(join(h.root, 'events/afterProcessCreate.js'), 'local changed\n');
  const localChanged = await h.post('/api/artifacts/execute', { operation: plan.operation });
  assert.equal(localChanged.status, 200);
  assert.equal((await localChanged.json() as { state: string }).state, 'failed');
  assert.equal(h.counts().eventWrites, 0);

  const h2 = await fixture(t);
  const prepared2 = await h2.post('/api/artifacts/prepare', { path: 'events/afterProcessCreate.js' });
  const plan2 = await prepared2.json() as { operation: string };
  h2.setEvents([{ eventId: 'afterProcessCreate', codigo: 'remote changed\n' }]);
  const remoteChanged = await h2.post('/api/artifacts/execute', { operation: plan2.operation });
  assert.equal(remoteChanged.status, 200);
  assert.equal((await remoteChanged.json() as { state: string }).state, 'failed');
  assert.equal(h2.counts().eventWrites, 0);

  const h3 = await fixture(t);
  writeFileSync(join(h3.root, 'mechanisms/MISSING.js'), 'missing mechanism\n');
  assert.equal((await h3.post('/api/artifacts/prepare', { path: 'mechanisms/MISSING.js' })).status, 409);
  assert.equal((await h3.post('/api/artifacts/prepare', { path: 'datasets/x.js' })).status, 400);
});
