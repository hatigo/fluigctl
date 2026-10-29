import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';

async function fixture(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'context-')), a = join(home, 'a'), b = join(home, 'b'), configFile = join(home, 'config/servers.json');
  mkdirSync(join(a, 'datasets'), { recursive: true }); mkdirSync(join(b, 'datasets'), { recursive: true }); mkdirSync(join(home, 'config'));
  writeFileSync(join(a, 'datasets/dsTest.js'), 'project A'); writeFileSync(join(b, 'datasets/dsTest.js'), 'project B');
  const passwordEnv = `FIXTURE_${randomBytes(8).toString('hex').toUpperCase()}`;
  const server = { host: 'example.invalid', port: 443, ssl: true, username: 'fake', companyId: 1, userCode: 'fake', passwordEnv };
  writeFileSync(configFile, JSON.stringify({ version: 1, servers: { one: server, prod: { ...server, host: 'prod.invalid', prod: true } } }), { mode: 0o600 });
  const env = join(home, 'config/env'); writeFileSync(env, `export ${passwordEnv}='synthetic-secret'\n`, { mode: 0o600 });
  let release: (() => void) | undefined, entered: (() => void) | undefined;
  let pending: Promise<void> | undefined;
  const calls: string[] = [];
  const app = await startWebApp(a, { diagramStateDirectory: join(home, 'history'), servers: { configFile }, catalog: { datasets: {
    list: async (server) => { calls.push(server.host); return ['dsTest']; },
    load: async (server) => { calls.push(server.host); entered?.(); await pending; return { tipo: 'CUSTOM', impl: 'remote' }; },
  } } });
  t.after(async () => { release?.(); await app.close(); rmSync(home, { recursive: true, force: true }); });
  const url = new URL(app.url), auth = { authorization: `Bearer ${url.hash.slice(1)}` };
  const read = async () => (await fetch(url.origin + '/api/context', { headers: auth })).json() as Promise<{ revision: string; project: { id: string; path: string }; projects: { path: string }[]; server: string | null; serversRevision: string; servers: { name: string }[]; serversError: string | null }>;
  const post = (body: object) => fetch(url.origin + '/api/context', { method: 'POST', headers: { ...auth, origin: url.origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const api = (path: string, revision?: string, body?: object) => fetch(url.origin + path, { method: body ? 'POST' : 'GET', headers: { ...auth, ...(revision ? { 'x-fluigctl-context': revision } : {}), ...(body ? { origin: url.origin, 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const selectServer = async (name: string | null) => { const state = await read(); return post({ revision: state.revision, kind: 'server', value: name, serversRevision: state.serversRevision }); };
  function pause() { const started = new Promise<void>((resolve) => { entered = resolve; }); pending = new Promise<void>((resolve) => { release = resolve; }); return { started, finish: () => { release?.(); pending = undefined; } }; }
  return { home, a, b, configFile, env, app, url, auth, read, post, api, selectServer, calls, pause };
}

test('context metadata is secret-free, initially local, and never logs in or writes config', async (t) => {
  const h = await fixture(t), before = [readFileSync(h.configFile), readFileSync(h.env)];
  const state = await h.read();
  assert.equal(state.server, null); assert.equal(state.project.path, h.a); assert.equal(state.projects.length, 1);
  assert.deepEqual(h.calls, []); assert.equal(JSON.stringify(state).includes('synthetic-secret'), false);
  assert.deepEqual([readFileSync(h.configFile), readFileSync(h.env)], before);
  assert.equal((await fetch(h.url.origin + '/api/context')).status, 401);
});

test('server selection is revision-bound, clears previews and requires the active target in scoped catalog calls', async (t) => {
  const h = await fixture(t), initial = await h.read();
  assert.equal((await h.selectServer('one')).status, 200);
  let state = await h.read(); assert.equal(state.server, 'one'); assert.notEqual(state.revision, initial.revision);
  assert.equal((await h.api('/api/file?path=datasets/dsTest.js', initial.revision)).status, 409);
  assert.equal((await h.api('/api/catalog/datasets/list', state.revision, { server: 'prod', revision: state.serversRevision })).status, 409);
  assert.deepEqual(h.calls, []);
  const snapshot = await (await h.api('/api/catalog/datasets/list', state.revision, { server: 'one', revision: state.serversRevision })).json() as { catalog: string };
  assert.equal((await h.selectServer('prod')).status, 200);
  state = await h.read();
  assert.equal((await h.api('/api/catalog/datasets/prepare', state.revision, { catalog: snapshot.catalog, id: 'dsTest' })).status, 409);
  assert.equal((await h.api('/api/file?path=datasets/dsTest.js', state.revision)).status, 200);
});

test('project selection switches only the active root, clears server and refuses stale or unversioned access afterwards', async (t) => {
  const h = await fixture(t); await h.selectServer('one'); const old = await h.read();
  assert.equal((await h.post({ revision: old.revision, kind: 'project', value: h.b })).status, 200);
  const state = await h.read(); assert.equal(state.project.path, h.b); assert.equal(state.server, null);
  assert.equal((await h.api('/api/file?path=datasets/dsTest.js', old.revision)).status, 409);
  assert.equal((await h.api('/api/file?path=datasets/dsTest.js')).status, 409);
  const file = await (await h.api('/api/file?path=datasets/dsTest.js', state.revision)).json() as { content: string };
  assert.equal(file.content, 'project B'); assert.equal(readFileSync(join(h.a, 'datasets/dsTest.js'), 'utf8'), 'project A');
  assert.equal((await h.post({ revision: state.revision, kind: 'project', value: h.a })).status, 200);
  const reopened = await h.read(); assert.equal(reopened.project.path, h.a);
  assert.equal((await h.post({ revision: reopened.revision, kind: 'project', value: h.a })).status, 200);
  const samePath = await h.read(); assert.equal(samePath.project.path, h.a); assert.notEqual(samePath.project.id, reopened.project.id);
});

test('switching during a read is refused, not retargeted; the original comparison still uses its original root/server', async (t) => {
  const h = await fixture(t); await h.selectServer('one'); const state = await h.read();
  const snapshot = await (await h.api('/api/catalog/datasets/list', state.revision, { server: 'one', revision: state.serversRevision })).json() as { catalog: string };
  const pause = h.pause();
  const result = h.api('/api/catalog/datasets/prepare', state.revision, { catalog: snapshot.catalog, id: 'dsTest' });
  await pause.started;
  assert.equal((await h.post({ revision: state.revision, kind: 'project', value: h.b })).status, 409);
  assert.equal((await h.post({ revision: state.revision, kind: 'server', value: 'prod', serversRevision: state.serversRevision })).status, 409);
  pause.finish();
  const response = await result; assert.equal(response.status, 200);
  const preview = await response.json() as { local: string; server: { name: string } };
  assert.equal(preview.local, 'project A'); assert.equal(preview.server.name, 'one');
});

test('changed config revokes selected server; broken config does not prevent reading local files', async (t) => {
  const h = await fixture(t); await h.selectServer('one'); const before = await h.read();
  writeFileSync(h.env, readFileSync(h.env, 'utf8') + '# external change\n');
  const state = await h.read(); assert.equal(state.server, null); assert.notEqual(state.revision, before.revision);
  writeFileSync(h.configFile, 'invalid JSON');
  const broken = await h.read(); assert.ok(broken.serversError); assert.equal(broken.servers.length, 0);
  assert.equal((await h.api('/api/file?path=datasets/dsTest.js', broken.revision)).status, 200);
});

test('invalid projects, unknown keys and stale selection do not revoke the current project', async (t) => {
  const h = await fixture(t), state = await h.read();
  for (const value of ['relative/path', '/missing-fluigctl-context-project', 42]) assert.equal((await h.post({ revision: state.revision, kind: 'project', value })).status, 400);
  assert.equal((await h.post({ revision: state.revision, kind: 'project', value: h.b, command: 'shell' })).status, 400);
  assert.equal((await h.post({ revision: 'stale', kind: 'project', value: h.b })).status, 409);
  const noOrigin = await fetch(h.url.origin + '/api/context', { method: 'POST', headers: { ...h.auth, 'content-type': 'application/json' }, body: JSON.stringify({ revision: state.revision, kind: 'project', value: h.b }) });
  assert.equal(noOrigin.status, 403); assert.equal((await h.read()).project.path, h.a);
});

test('recent projects are bounded, session-only, and revisiting does not duplicate entries', async (t) => {
  const h = await fixture(t);
  for (let i = 0; i < 14; i++) { const path = join(h.home, `project${i}`); mkdirSync(path); const state = await h.read(); assert.equal((await h.post({ revision: state.revision, kind: 'project', value: path })).status, 200); }
  const state = await h.read(); assert.equal(state.projects.length, 12);
  assert.equal((await h.post({ revision: state.revision, kind: 'project', value: state.projects[1]!.path })).status, 200);
  assert.equal((await h.read()).projects.length, 12);
});

test('project switch revokes the previous native editor origin', async (t) => {
  const h = await fixture(t);
  mkdirSync(join(h.a, 'workflow/diagrams'), { recursive: true }); mkdirSync(join(h.a, 'workflow/scripts'));
  copyFileSync(new URL('./fixtures/diagrams/processoTeste.process', import.meta.url), join(h.a, 'workflow/diagrams/test.process'));
  const state = await h.read();
  const response = await fetch(h.url.origin + '/api/diagram/open?path=workflow/diagrams/test.process', { method: 'POST', headers: { ...h.auth, origin: h.url.origin, 'x-fluigctl-context': state.revision } });
  assert.equal(response.status, 200); const editor = await response.json() as { url: string };
  assert.equal((await fetch(editor.url)).status, 200);
  assert.equal((await h.post({ revision: state.revision, kind: 'project', value: h.b })).status, 200);
  await assert.rejects(fetch(editor.url, { signal: AbortSignal.timeout(1000) }));
});
