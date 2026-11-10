import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { datasetExports, type DatasetPublisher, type ExportOptions } from '../src/web/dataset-export.js';
import { openProject } from '../src/web/project.js';
import { serverSettings } from '../src/web/servers.js';
import { startWebApp } from '../src/web/server.js';
import { workspaceContext } from '../src/web/context.js';
import { fakeFluig } from './helpers/fake-fluig.js';

const secret = 'synthetic-export-password';
function fixture(t: test.TestContext, options: ExportOptions = {}) {
  const home = mkdtempSync(join(tmpdir(), 'web-export-')), root = join(home, 'project'), configFile = join(home, 'config/servers.json'), backupDirectory = join(home, 'backups');
  mkdirSync(join(root, 'datasets/nested'), { recursive: true }); mkdirSync(join(home, 'config'));
  const file = join(root, 'datasets/nested/dsOne.js'), path = 'datasets/nested/dsOne.js'; writeFileSync(file, 'local exact\r\n');
  const passwordEnv = `FIXTURE_${randomBytes(8).toString('hex').toUpperCase()}`;
  const server = { host: 'example.invalid', port: 443, ssl: true, username: 'fixture-user', companyId: 1, userCode: 'fake', passwordEnv };
  writeFileSync(configFile, JSON.stringify({ version: 1, servers: { fixture: server } }), { mode: 0o600 });
  const env = join(home, 'config/env'); writeFileSync(env, `export ${passwordEnv}='${secret}'\n`, { mode: 0o600 });
  const remote = { source: 'remote exact\n', description: 'Preserve this description', tipo: 'CUSTOM', ids: ['dsOne'], lists: 0, loads: 0, writes: 0, creates: 0, after: false, fail: '', setup: undefined as (() => void) | undefined };
  const datasets: DatasetPublisher = {
    list: async () => { remote.lists++; return remote.ids; },
    load: async () => { remote.loads++; if (remote.fail === 'verify' && remote.after) throw new Error(secret); return { tipo: remote.tipo, impl: remote.source, description: remote.description }; },
    connect: async (_server, password) => {
      assert.equal(password, secret); remote.setup?.();
      return {
        update: async (id, description, source) => {
          assert.equal(id, 'dsOne'); remote.writes++; remote.after = true;
          remote.source = source; remote.description = description;
          if (remote.fail === 'write') throw new Error(secret + ' synthetic cookie');
        },
        create: async (id, description, source) => {
          assert.equal(id, 'dsOne'); remote.creates++; remote.after = true;
          remote.source = source; remote.description = description; remote.ids.push(id);
        },
      };
    },
  };
  const settings = serverSettings({ configFile }), project = openProject(root), exports = datasetExports(settings, { backupDirectory, datasets, ...options });
  const selection = () => ({ context: 'fixture-context', server: 'fixture', revision: settings.list().revision });
  const prepare = () => exports.prepare(project, selection(), { path });
  t.after(() => { exports.close(); settings.close(); rmSync(home, { recursive: true, force: true }); });
  return { home, root, file, path, configFile, backupDirectory, server, env, remote, datasets, settings, project, exports, selection, prepare };
}

test('export preparation is read-only; execution sends frozen exact text, preserves description, makes private backup and verifies', async (t) => {
  const h = fixture(t); writeFileSync(h.file, '\ufefflocal exact\r\n'); const original = readFileSync(h.file);
  const config = readFileSync(h.configFile), env = readFileSync(h.env), prepared = await h.prepare();
  assert.equal(prepared.blocked, false); if (prepared.blocked) return;
  assert.equal(prepared.local, '\ufefflocal exact\r\n'); assert.equal(h.remote.writes, 0); assert.equal(existsSync(h.backupDirectory), false);
  const result = await h.exports.execute(h.project, h.selection(), { operation: prepared.operation });
  assert.equal(result.state, 'verified'); assert.equal(h.remote.writes, 1); assert.equal(h.remote.source, prepared.local); assert.equal(h.remote.description, prepared.description);
  assert.ok(result.backup); const backup = JSON.parse(readFileSync(result.backup, 'utf8')) as { source: string; description: string };
  assert.equal(backup.source, prepared.remote); assert.equal(backup.description, prepared.description);
  assert.equal(statSync(result.backup).mode & 0o777, 0o600);
  assert.deepEqual(readFileSync(h.file), original); assert.deepEqual(readFileSync(h.configFile), config); assert.deepEqual(readFileSync(h.env), env);
  assert.equal(JSON.stringify(result).includes(secret), false); assert.deepEqual(h.exports.status(prepared.operation), result);
  await assert.rejects(h.exports.execute(h.project, h.selection(), { operation: prepared.operation }), /usada/); assert.equal(h.remote.writes, 1);
});

test('equal code has no write and no backup; equality is exact, not normalized', async (t) => {
  const h = fixture(t); h.remote.source = 'local exact\r\n'; const p = await h.prepare(); if (p.blocked) return assert.fail();
  assert.equal(p.equal, true); assert.equal((await h.exports.execute(h.project, h.selection(), { operation: p.operation })).state, 'verified'); assert.equal(h.remote.writes, 0); assert.equal(existsSync(h.backupDirectory), false);
});

test('unsafe paths, ambiguous destinations and hardlinks cannot become writes', async (t) => {
  for (const mode of ['builtin', 'ambiguous', 'hardlink', 'symlink', 'traversal']) {
    const h = fixture(t);
    if (mode === 'builtin') h.remote.tipo = 'BUILTIN';
    if (mode === 'ambiguous') writeFileSync(join(h.root, 'datasets/dsOne.js'), 'duplicate');
    if (mode === 'hardlink') linkSync(h.file, join(h.home, 'linked-source'));
    if (mode === 'symlink') { rmSync(h.file); symlinkSync(join(h.home, 'elsewhere'), h.file); }
    await assert.rejects(h.exports.prepare(h.project, h.selection(), { path: mode === 'traversal' ? 'datasets/../dsOne.js' : h.path }));
    assert.equal(h.remote.writes, 0);
  }
});

test('a missing dataset becomes an explicit create with the default description and no backup', async (t) => {
  const h = fixture(t); h.remote.ids = [];
  const p = await h.exports.prepare(h.project, h.selection(), { path: h.path, description: 'Descrição nova' }); if (p.blocked) return assert.fail();
  assert.equal(p.action, 'create');
  assert.equal(p.equal, false);
  assert.equal(p.remote, '');
  assert.equal(p.description, 'Descrição nova');
  assert.equal(h.remote.creates, 0);
  const result = await h.exports.execute(h.project, h.selection(), { operation: p.operation });
  assert.equal(result.state, 'verified');
  assert.equal(result.action, 'create');
  assert.equal(h.remote.creates, 1);
  assert.equal(h.remote.writes, 0);
  assert.equal(result.backup, undefined);
  assert.equal(h.remote.source, 'local exact\r\n');
  assert.equal(h.remote.description, 'Descrição nova');
});

test('a create plan is refused if the dataset appears before dispatch', async (t) => {
  const h = fixture(t); h.remote.ids = [];
  const p = await h.prepare(); if (p.blocked) return assert.fail();
  h.remote.ids.push('dsOne');
  const result = await h.exports.execute(h.project, h.selection(), { operation: p.operation });
  assert.equal(result.state, 'failed');
  assert.equal(h.remote.creates, 0);
});

test('production and known aliases are blocked before credential resolution or remote reads; commands are quoted', async (t) => {
  const h = fixture(t); rmSync(h.env);
  writeFileSync(h.configFile, JSON.stringify({ version: 1, servers: { fixture: h.server, production: { ...h.server, prod: true } } }));
  const p = await h.prepare(); assert.equal(p.blocked, true); if (!p.blocked) return;
  assert.match(p.dryRunCommand, /--dry-run/); assert.match(p.command, /--server 'fixture'/); assert.equal(h.remote.loads + h.remote.lists + h.remote.writes, 0);
  await assert.rejects(h.exports.execute(h.project, h.selection(), { operation: '0'.repeat(32) }));
});

test('local/remote/description/config/context changes invalidate frozen authorization before sending', async (t) => {
  for (const mode of ['local', 'remote', 'description', 'config', 'context', 'root']) {
    const h = fixture(t), selected = h.selection(), p = await h.prepare(); if (p.blocked) return assert.fail();
    if (mode === 'local') writeFileSync(h.file, 'changed');
    if (mode === 'remote') h.remote.source = 'new remote';
    if (mode === 'description') h.remote.description = 'new description';
    if (mode === 'config') writeFileSync(h.env, readFileSync(h.env, 'utf8') + '# changed\n');
    if (mode === 'root') { renameSync(h.root, h.root + '-old'); mkdirSync(h.root); }
    if (mode === 'context') { await assert.rejects(h.exports.execute(h.project, { ...selected, context: 'other' }, { operation: p.operation })); }
    else { const result = await h.exports.execute(h.project, selected, { operation: p.operation }); assert.equal(result.state, 'failed'); }
    assert.equal(h.remote.writes, 0);
  }
});

test('changes during writer network setup are rechecked immediately before the side effect', async (t) => {
  for (const mode of ['local', 'remote', 'description']) {
    const h = fixture(t), p = await h.prepare(); if (p.blocked) return assert.fail();
    h.remote.setup = () => {
      if (mode === 'local') writeFileSync(h.file, 'changed during WSDL loading');
      if (mode === 'remote') h.remote.source = 'changed during WSDL loading';
      if (mode === 'description') h.remote.description = 'changed during WSDL loading';
    };
    const result = await h.exports.execute(h.project, h.selection(), { operation: p.operation });
    assert.equal(result.state, 'failed'); assert.equal(h.remote.writes, 0);
  }
});

test('expired/replaced plans and malformed execute bodies are refused', async (t) => {
  let time = 0; const h = fixture(t, { now: () => time }); const first = await h.prepare(), second = await h.prepare(); if (first.blocked || second.blocked) return assert.fail();
  await assert.rejects(h.exports.execute(h.project, h.selection(), { operation: first.operation }));
  await assert.rejects(h.exports.execute(h.project, h.selection(), { operation: second.operation, source: 'injected' }));
  time = second.expiresAt; await assert.rejects(h.exports.execute(h.project, h.selection(), { operation: second.operation })); assert.equal(h.remote.writes, 0);
});

test('failed backup blocks publication and never writes through a symlink', async (t) => {
  for (const mode of process.getuid ? ['symlink', 'public'] : ['symlink']) {
    const h = fixture(t), outside = join(h.home, 'outside'); mkdirSync(outside);
    if (mode === 'symlink') symlinkSync(outside, h.backupDirectory); else mkdirSync(h.backupDirectory, { mode: 0o755 });
    const p = await h.prepare(); if (p.blocked) return assert.fail();
    const result = await h.exports.execute(h.project, h.selection(), { operation: p.operation }); assert.equal(result.state, 'failed'); assert.equal(h.remote.writes, 0); assert.deepEqual(readdirSync(outside), []);
  }
});

test('post-dispatch errors and verification failure are uncertain, never retry, and block further exports', async (t) => {
  for (const mode of ['write', 'verify']) {
    const h = fixture(t), p = await h.prepare(); if (p.blocked) return assert.fail(); h.remote.fail = mode;
    const result = await h.exports.execute(h.project, h.selection(), { operation: p.operation });
    assert.equal(result.state, 'uncertain'); assert.equal(h.remote.writes, 1); assert.ok(!JSON.stringify(result).includes(secret));
    await assert.rejects(h.prepare(), /incerto/); await assert.rejects(h.exports.execute(h.project, h.selection(), { operation: p.operation })); assert.equal(h.remote.writes, 1);
  }
});

test('timeouts during setup prevent a late write; dispatched timeout blocks future writes', async (t) => {
  for (const dispatch of [false, true]) {
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; }), started = new Promise<void>((resolve) => { entered = resolve; });
    let writes = 0;
    const adapter: DatasetPublisher = { list: async () => ['dsOne'], load: async () => ({ tipo: 'CUSTOM', impl: 'remote', description: 'd' }), connect: async () => { if (!dispatch) { entered(); await gate; } return { update: async () => { writes++; entered(); await gate; } }; } };
    const h = fixture(t, { datasets: adapter, timeoutMs: 80 }); const p = await h.prepare(); if (p.blocked) return assert.fail();
    const pending = h.exports.execute(h.project, h.selection(), { operation: p.operation }); await started;
    const result = await pending; assert.equal(result.state, dispatch ? 'uncertain' : 'failed'); release(); await new Promise<void>((resolve) => setImmediate(resolve)); assert.equal(writes, dispatch ? 1 : 0);
    if (dispatch) await assert.rejects(h.prepare(), /incerto/);
  }
});

test('HTTP requires exact Origin, finite schema and strict active context; status is read-only and survives context changes', async (t) => {
  const h = fixture(t), app = await startWebApp(h.root, { servers: { configFile: h.configFile }, exports: { datasets: h.datasets, backupDirectory: h.backupDirectory } }); t.after(() => app.close());
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}`, 'content-type': 'application/json', origin: url.origin };
  const getContext = async () => (await fetch(url.origin + '/api/context', { headers })).json() as Promise<{ revision: string; serversRevision: string }>;
  let ctx = await getContext();
  await fetch(url.origin + '/api/context', { method: 'POST', headers, body: JSON.stringify({ revision: ctx.revision, kind: 'server', value: 'fixture', serversRevision: ctx.serversRevision }) }); ctx = await getContext();
  const post = (action: string, body: object, extra: Record<string, string> = {}) => fetch(url.origin + '/api/exports/dataset/' + action, { method: 'POST', headers: { ...headers, 'x-fluigctl-context': ctx.revision, ...extra }, body: JSON.stringify(body) });
  assert.equal((await post('prepare', { path: h.path }, { origin: 'http://attacker.invalid' })).status, 403);
  assert.equal((await post('prepare', { path: h.path }, { 'x-fluigctl-context': '' })).status, 409);
  assert.equal((await post('prepare', { path: h.path, create: true })).status, 400);
  const response = await post('prepare', { path: h.path }); assert.equal(response.status, 200); const p = await response.json() as { operation: string };
  const result = await post('execute', { operation: p.operation }); assert.equal(result.status, 200); assert.equal((await result.json() as { state: string }).state, 'verified');
  assert.equal((await post('execute', { operation: p.operation })).status, 409); assert.equal(h.remote.writes, 1);
  await fetch(url.origin + '/api/context', { method: 'POST', headers, body: JSON.stringify({ revision: ctx.revision, kind: 'server', value: null, serversRevision: ctx.serversRevision }) });
  const status = await fetch(url.origin + '/api/exports/dataset/status?operation=' + p.operation, { headers }); assert.equal(status.status, 200); assert.equal((await status.json() as { state: string }).state, 'verified');
  assert.equal((await fetch(url.origin + '/api/exports/dataset/status?operation=' + p.operation)).status, 401);
});

test('discard invalidates only its plan, never a receipt; incomplete or unrepresentable source/description cannot be published', async (t) => {
  const h = fixture(t), p = await h.prepare(); if (p.blocked) return assert.fail();
  h.exports.discard({ operation: p.operation }); await assert.rejects(h.exports.execute(h.project, h.selection(), { operation: p.operation }));
  for (const data of [{ tipo: 'CUSTOM', impl: 'remote' }, { tipo: 'CUSTOM', impl: 'remote', description: String.fromCharCode(0xd800) }, { tipo: 'CUSTOM', impl: 'remote' + String.fromCharCode(12), description: 'd' }]) {
    const adapter: DatasetPublisher = { ...h.datasets, load: async () => data };
    const exports = datasetExports(h.settings, { datasets: adapter, backupDirectory: h.backupDirectory }); t.after(() => exports.close());
    await assert.rejects(exports.prepare(h.project, h.selection(), { path: h.path }));
  }
  writeFileSync(h.file, 'local' + String.fromCharCode(12)); await assert.rejects(h.prepare()); assert.equal(h.remote.writes, 0);
});

test('a running export rejects concurrent execution/context switches; uncertain state survives switching projects', async (t) => {
  const h = fixture(t); let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; }), started = new Promise<void>((resolve) => { entered = resolve; });
  const adapter: DatasetPublisher = { ...h.datasets, connect: async () => ({ update: async () => { h.remote.writes++; entered(); await gate; throw new Error(secret); } }) };
  const ctx = workspaceContext(h.root, h.settings, () => 'http://127.0.0.1:1', { exports: { datasets: adapter, backupDirectory: h.backupDirectory } }); t.after(() => ctx.close());
  let state = ctx.list(); await ctx.select({ revision: state.revision, kind: 'server', value: 'fixture', serversRevision: state.serversRevision }); state = ctx.list();
  const p = await ctx.publication(state.revision, 'prepare', async () => ({ path: h.path })); if ('blocked' in p && p.blocked || !('operation' in p)) return assert.fail();
  const operation = p.operation;
  const pending = ctx.publication(state.revision, 'execute', async () => ({ operation })); await started;
  assert.equal(ctx.exportStatus(operation).state, 'executing');
  await assert.rejects(async () => ctx.publication(state.revision, 'execute', async () => ({ operation })), /andamento/);
  await assert.rejects(ctx.select({ revision: state.revision, kind: 'server', value: null, serversRevision: state.serversRevision }), /andamento/);
  ctx.discardExport({ operation }); assert.equal(ctx.exportStatus(operation).state, 'executing');
  release(); const result = await pending; assert.equal('state' in result && result.state, 'uncertain'); assert.equal(h.remote.writes, 1);
  const another = join(h.home, 'another'); mkdirSync(join(another, 'datasets'), { recursive: true }); writeFileSync(join(another, 'datasets/dsOne.js'), 'other');
  await ctx.select({ revision: state.revision, kind: 'project', value: another }); state = ctx.list(); await ctx.select({ revision: state.revision, kind: 'server', value: 'fixture', serversRevision: state.serversRevision }); state = ctx.list();
  const before = h.remote.loads + h.remote.lists;
  await assert.rejects(async () => ctx.publication(state.revision, 'prepare', async () => ({ path: 'datasets/dsOne.js' })), /incerto/);
  assert.equal(ctx.exportStatus(operation).state, 'uncertain'); assert.equal(h.remote.loads + h.remote.lists, before); assert.equal(h.remote.writes, 1);
});

const wsdl = readFileSync(new URL('./fixtures/wsdl/ECMDatasetService.wsdl', import.meta.url), 'utf8');
const envelope = (body: string) => `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${body}</soap:Body></soap:Envelope>`;
test('real bounded SOAP writer targets only the synthetic Fluig, updates once and never executes a dataset', async (t) => {
  const h = fixture(t); let source = 'remote', writes = 0;
  const server = await fakeFluig({
    '/webdesk/ECMDatasetService': (req) => {
      if (req.method === 'GET') return { body: wsdl, headers: { 'content-type': 'text/xml' } };
      if (req.body.includes('<name>dsOne</name>')) { writes++; assert.match(req.body, /<description>Preserved<\/description>/); assert.match(req.body, /<impl>local exact/); const impl = /<impl>([\s\S]*?)<\/impl>/.exec(req.body)?.[1]; assert.ok(impl); source = impl.replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16))).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&'); return { body: envelope('<ns:updateDatasetResponse xmlns:ns="http://ws.dataservice.ecm.technology.totvs.com/"><dataset>ok</dataset></ns:updateDatasetResponse>') }; }
      assert.match(req.body, /findAllFormulariesDatasets/); return { body: envelope('<ns:findAllFormulariesDatasetsResponse xmlns:ns="http://ws.dataservice.ecm.technology.totvs.com/"><dataset><item><datasetId>dsOne</datasetId><type>CUSTOM</type></item></dataset></ns:findAllFormulariesDatasetsResponse>') };
    },
    '/portal/api/servlet/login.do': { status: 302, headers: { 'set-cookie': 'JSESSIONID=fake-cookie; Path=/; HttpOnly', location: '/not-followed' } },
    '/ecm/api/rest/ecm/dataset/loadDataset': () => ({ body: JSON.stringify({ type: 'CUSTOM', datasetImpl: source, datasetDescription: 'Preserved' }) }),
  }); t.after(() => server.close());
  const endpoint = new URL(server.url); writeFileSync(h.configFile, JSON.stringify({ version: 1, servers: { fixture: { ...h.server, host: endpoint.hostname, port: Number(endpoint.port), ssl: false } } }));
  const exports = datasetExports(h.settings, { backupDirectory: h.backupDirectory }); t.after(() => exports.close());
  const p = await exports.prepare(h.project, h.selection(), { path: h.path }); if (p.blocked) return assert.fail();
  const result = await exports.execute(h.project, h.selection(), { operation: p.operation }); assert.equal(result.state, 'verified'); assert.equal(writes, 1);
  assert.ok(server.requests.every((req) => ['/webdesk/ECMDatasetService', '/portal/api/servlet/login.do', '/ecm/api/rest/ecm/dataset/loadDataset'].includes(req.url.split('?')[0]!)));
  assert.equal(JSON.stringify(result).includes(secret), false); assert.equal(JSON.stringify(result).includes('fake-cookie'), false);
});
