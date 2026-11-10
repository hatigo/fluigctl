import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';

async function fixture(t: test.TestContext, prod = false, installed: () => Promise<string[]> = async () => ['wdgTeste']) {
  const home = mkdtempSync(join(tmpdir(), 'web-wcm-'));
  const root = join(home, 'project');
  const folder = join(root, 'wcm/widget/wdgTeste');
  mkdirSync(join(folder, 'src/main/webapp/WEB-INF'), { recursive: true });
  mkdirSync(join(folder, 'src/main/resources'), { recursive: true });
  writeFileSync(join(folder, 'src/main/webapp/WEB-INF/web.xml'), '<web-app/>\n');
  writeFileSync(join(folder, 'src/main/resources/application.info'), 'application.type=widget\napplication.code=wdgTeste\n');
  mkdirSync(join(home, 'config'));
  writeFileSync(join(home, 'config/servers.json'), JSON.stringify({ version: 1, servers: { fixture: { host: 'example.invalid', port: 443, ssl: true, username: 'synthetic', companyId: 1, userCode: 'fixture', passwordEnv: 'FIXTURE_PASSWORD', ...(prod ? { prod: true } : {}) } } }), { mode: 0o600 });
  writeFileSync(join(home, 'config/env'), "export FIXTURE_PASSWORD='synthetic-password'\n", { mode: 0o600 });
  const calls: { dryRun?: boolean; tipo?: string }[] = [];
  const publish = async (options: { dryRun?: boolean; tipo?: string }) => {
    calls.push({ ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }), ...(options.tipo === undefined ? {} : { tipo: options.tipo }) });
    return { pasta: 'wdgTeste', codigo: 'wdgTeste', tipo: 'widget' as const, entradas: 2, bytes: 20, url: 'https://example.invalid/upload' };
  };
  const app = await startWebApp(root, { servers: { configFile: join(home, 'config/servers.json') }, wcm: { publish, installed } });
  const url = new URL(app.url);
  const headers: Record<string, string> = { authorization: `Bearer ${url.hash.slice(1)}`, origin: url.origin, 'content-type': 'application/json' };
  let context = await (await fetch(url.origin + '/api/context', { headers })).json() as { revision: string; serversRevision: string };
  context = await (await fetch(url.origin + '/api/context', { method: 'POST', headers, body: JSON.stringify({ revision: context.revision, kind: 'server', value: 'fixture', serversRevision: context.serversRevision }) })).json() as typeof context;
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const post = (path: string, body: unknown) => fetch(url.origin + path, { method: 'POST', headers: { ...headers, 'x-fluigctl-context': context.revision }, body: JSON.stringify(body) });
  return { root, folder, calls, post };
}

test('widget publication prepares the WAR and uploads once after review', async (t) => {
  const h = await fixture(t);
  const prepared = await h.post('/api/wcm/prepare', { path: 'wcm/widget/wdgTeste' });
  assert.equal(prepared.status, 200, await prepared.clone().text());
  const plan = await prepared.json() as { operation: string; type: string; id: string };
  assert.equal(plan.type, 'widget');
  assert.equal(plan.id, 'wdgTeste');
  const executed = await h.post('/api/wcm/execute', { operation: plan.operation });
  assert.equal(executed.status, 200, await executed.clone().text());
  assert.equal((await executed.json() as { state: string }).state, 'verified');
  assert.deepEqual(h.calls, [{ dryRun: true, tipo: 'widget' }, { dryRun: false, tipo: 'widget' }]);
});

test('widget publication blocks production, wrong type and changed folders', async (t) => {
  const prod = await fixture(t, true);
  const blocked = await prod.post('/api/wcm/prepare', { path: 'wcm/widget/wdgTeste' });
  assert.equal(blocked.status, 200);
  assert.equal((await blocked.json() as { blocked: boolean }).blocked, true);
  assert.equal(prod.calls.length, 0);

  const h = await fixture(t);
  writeFileSync(join(h.folder, 'src/main/resources/application.info'), 'application.type=layout\napplication.code=wdgTeste\n');
  assert.equal((await h.post('/api/wcm/prepare', { path: 'wcm/widget/wdgTeste' })).status, 422);

  const changed = await fixture(t);
  const prepared = await changed.post('/api/wcm/prepare', { path: 'wcm/widget/wdgTeste' });
  const plan = await prepared.json() as { operation: string };
  writeFileSync(join(changed.folder, 'src/main/webapp/WEB-INF/web.xml'), '<web-app>changed</web-app>\n');
  const result = await changed.post('/api/wcm/execute', { operation: plan.operation });
  assert.equal(result.status, 200);
  assert.equal((await result.json() as { state: string }).state, 'failed');
  assert.equal(changed.calls.length, 1);
});

test('widget preparation says whether the upload creates or updates, or that it could not check', async (t) => {
  const action = async (installed: () => Promise<string[]>) => {
    const h = await fixture(t, false, installed);
    return (await (await h.post('/api/wcm/prepare', { path: 'wcm/widget/wdgTeste' })).json() as { action: string }).action;
  };
  assert.equal(await action(async () => ['wdgTeste', 'outra']), 'update');
  assert.equal(await action(async () => ['outra']), 'create');
  assert.equal(await action(async () => { throw new Error('sem a widget auxiliar'); }), 'unknown');
});
