import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { datasetImports, type ImportOptions } from '../src/web/dataset-import.js';
import { openProject } from '../src/web/project.js';
import { serverSettings } from '../src/web/servers.js';
import { startWebApp } from '../src/web/server.js';

function fixture(t: test.TestContext, options: ImportOptions = {}) {
  const home = mkdtempSync(join(tmpdir(), 'web-import-')), root = join(home, 'project'), configFile = join(home, 'config/servers.json'), backupDirectory = join(home, 'backups');
  mkdirSync(root); mkdirSync(join(home, 'config'));
  const passwordEnv = 'FIXTURE_' + randomBytes(8).toString('hex').toUpperCase();
  const server = { host: 'example.invalid', port: 443, ssl: true, username: 'fixture-user', companyId: 1, userCode: 'fake', passwordEnv };
  writeFileSync(configFile, JSON.stringify({ version: 1, servers: { fixture: { ...server, prod: true } } }), { mode: 0o600 });
  const env = join(home, 'config/env'); writeFileSync(env, `export ${passwordEnv}='synthetic-password'\n`, { mode: 0o600 });
  const state = { source: '\ufeffremote exact\r\n', tipo: 'CUSTOM', ids: ['dsOne'], loads: 0, lists: 0, delay: undefined as (() => Promise<void>) | undefined };
  const datasets = { list: async () => { state.lists++; return state.ids; }, load: async () => { state.loads++; await state.delay?.(); return { tipo: state.tipo, impl: state.source, description: 'fixture' }; } };
  const settings = serverSettings({ configFile }), project = openProject(root), imports = datasetImports(settings, { backupDirectory, datasets, ...options });
  const selection = () => ({ context: 'fixture-context', server: 'fixture', revision: settings.list().revision });
  const prepare = async () => { const list = await imports.list(project, selection(), {}); return imports.prepare(project, selection(), { catalog: list.catalog, id: 'dsOne' }); };
  const execute = (operation: string) => imports.execute(project, selection(), { operation });
  t.after(() => { imports.close(); settings.close(); rmSync(home, { recursive: true, force: true }); });
  return { home, root, configFile, env, server, state, datasets, settings, project, imports, selection, prepare, execute, backupDirectory, file: join(root, 'datasets/dsOne.js') };
}

test('import prepare is read-only; create writes frozen exact BOM/CRLF bytes, even from production, without another remote call', async (t) => {
  const h = fixture(t), config = readFileSync(h.configFile), env = readFileSync(h.env), p = await h.prepare();
  assert.equal(p.action, 'create'); assert.equal(p.server.prod, true); assert.equal(existsSync(join(h.root, 'datasets')), false);
  h.state.source = 'remote changed after review';
  const counts = [h.state.loads, h.state.lists], result = await h.execute(p.operation);
  assert.equal(result.state, 'verified'); assert.equal(readFileSync(h.file, 'utf8'), p.remote); assert.equal(statSync(h.file).mode & 0o777, 0o600);
  assert.deepEqual([h.state.loads, h.state.lists], counts); assert.equal(existsSync(h.backupDirectory), false);
  assert.deepEqual(readFileSync(h.configFile), config); assert.deepEqual(readFileSync(h.env), env);
  assert.deepEqual(h.imports.status(p.operation), result); await assert.rejects(h.execute(p.operation), /usada/);
  assert.deepEqual(readdirSync(join(h.root, 'datasets')), ['dsOne.js']);
});

test('overwrite preserves an existing nested location, makes a private local backup and verifies exact content', async (t) => {
  const h = fixture(t); mkdirSync(join(h.root, 'datasets/nested'), { recursive: true });
  const file = join(h.root, 'datasets/nested/dsOne.js'); writeFileSync(file, 'unpublished local\n');
  const p = await h.prepare(); assert.equal(p.action, 'overwrite'); assert.equal(p.path, 'datasets/nested/dsOne.js');
  const result = await h.execute(p.operation); assert.equal(result.state, 'verified'); assert.ok(result.backup);
  assert.equal(JSON.parse(readFileSync(result.backup, 'utf8')).source, 'unpublished local\n'); assert.equal(statSync(result.backup).mode & 0o777, 0o600);
  assert.equal(readFileSync(file, 'utf8'), p.remote); assert.equal(existsSync(h.file), false);
});

test('equality is exact: normalized equality still requires explicit overwrite; exact equality writes nothing', async (t) => {
  const h = fixture(t); mkdirSync(join(h.root, 'datasets')); writeFileSync(h.file, 'SELECT\n'); h.state.source = 'SELECT\r\n';
  const p = await h.prepare(); assert.equal(p.status, 'equal'); assert.equal(p.action, 'overwrite'); assert.equal(p.exact, false);
  assert.equal((await h.execute(p.operation)).state, 'verified'); const p2 = await h.prepare(); assert.equal(p2.action, 'equal');
  const before = statSync(h.file); await h.execute(p2.operation); assert.equal(statSync(h.file).ino, before.ino); assert.equal(readdirSync(h.backupDirectory).length, 1);
});

test('changed, moved, newly occupied or ambiguous local targets and replaced roots cannot be overwritten', async (t) => {
  for (const mode of ['changed', 'moved', 'occupied', 'ambiguous', 'root', 'hardlink', 'symlink']) {
    const h = fixture(t); mkdirSync(join(h.root, 'datasets'));
    if (mode !== 'occupied') writeFileSync(h.file, 'local');
    const p = await h.prepare();
    if (mode === 'changed' || mode === 'occupied') writeFileSync(h.file, 'later edit');
    if (mode === 'moved') renameSync(h.file, join(h.root, 'datasets/moved.js'));
    if (mode === 'ambiguous') { mkdirSync(join(h.root, 'datasets/dup')); writeFileSync(join(h.root, 'datasets/dup/dsOne.js'), 'duplicate'); }
    if (mode === 'root') { renameSync(h.root, h.root + '-old'); mkdirSync(h.root); }
    if (mode === 'hardlink') linkSync(h.file, join(h.home, 'linked'));
    if (mode === 'symlink') { rmSync(h.file); writeFileSync(join(h.home, 'outside'), 'outside'); symlinkSync(join(h.home, 'outside'), h.file); }
    assert.equal((await h.execute(p.operation)).state, 'failed', mode);
    assert.equal(existsSync(h.backupDirectory), false);
    if (mode === 'changed' || mode === 'occupied') assert.equal(readFileSync(h.file, 'utf8'), 'later edit');
    if (mode === 'symlink') assert.equal(readFileSync(join(h.home, 'outside'), 'utf8'), 'outside');
  }
});

test('unsafe datasets trees and hostile remote identifiers/types/content are refused before local writes', async (t) => {
  for (const mode of ['identifier', 'builtin', 'binary', 'oversize', 'symlink-dir', 'hardlink-file', 'duplicate', 'protected', 'depth', 'many']) {
    const h = fixture(t);
    if (mode === 'identifier') h.state.ids = ['../../escape'];
    if (mode === 'builtin') h.state.tipo = 'BUILTIN';
    if (mode === 'binary') h.state.source = '\0';
    if (mode === 'oversize') h.state.source = 'a'.repeat(512 * 1024 + 1);
    if (mode === 'symlink-dir') { mkdirSync(join(h.home, 'outside')); symlinkSync(join(h.home, 'outside'), join(h.root, 'datasets')); }
    if (['hardlink-file', 'duplicate', 'protected', 'depth', 'many'].includes(mode)) {
      mkdirSync(join(h.root, 'datasets')); writeFileSync(h.file, 'local');
      if (mode === 'hardlink-file') linkSync(h.file, join(h.home, 'link'));
      if (mode === 'duplicate') { mkdirSync(join(h.root, 'datasets/dup')); writeFileSync(join(h.root, 'datasets/dup/dsOne.js'), 'duplicate'); }
      if (mode === 'protected') mkdirSync(join(h.root, 'datasets/.hidden'));
      if (mode === 'depth') mkdirSync(join(h.root, 'datasets/' + 'a/'.repeat(34)), { recursive: true });
      if (mode === 'many') for (let i = 0; i < 2001; i++) writeFileSync(join(h.root, `datasets/f${i}`), '');
    }
    await assert.rejects(h.prepare(), { name: 'Error' }, mode); assert.equal(existsSync(h.backupDirectory), false);
  }
});

test('TTL, context/config changes, discard, substitution and unknown execution fields revoke authorization', async (t) => {
  for (const mode of ['ttl', 'context', 'config', 'discard', 'new-list', 'schema']) {
    let now = Date.now(); const h = fixture(t, { now: () => now }), p = await h.prepare(), selected = h.selection();
    if (mode === 'ttl') now += 300001;
    if (mode === 'config') writeFileSync(h.env, readFileSync(h.env, 'utf8') + '# changed\n');
    if (mode === 'discard') h.imports.discard({ operation: p.operation });
    if (mode === 'new-list') await h.imports.list(h.project, h.selection(), {});
    if (mode === 'config') assert.equal((await h.imports.execute(h.project, selected, { operation: p.operation })).state, 'failed');
    else await assert.rejects(h.imports.execute(h.project, { ...h.selection(), ...(mode === 'context' ? { context: 'other' } : {}) }, { operation: p.operation, ...(mode === 'schema' ? { source: 'injected' } : {}) }));
    assert.equal(existsSync(h.file), false);
  }
});

test('backup failure and a changed file during remote preparation never overwrite local bytes', async (t) => {
  const h = fixture(t); mkdirSync(join(h.root, 'datasets')); writeFileSync(h.file, 'local');
  h.state.delay = async () => { writeFileSync(h.file, 'edit during read'); };
  const p = await h.prepare(); assert.equal(p.local, 'edit during read');
  writeFileSync(h.backupDirectory, 'not a directory');
  const result = await h.execute(p.operation); assert.equal(result.state, 'failed'); assert.equal(readFileSync(h.file, 'utf8'), 'edit during read');
});

test('an uncertain post-commit result keeps its receipt and blocks imports across context invalidation', async (t) => {
  const h = fixture(t), apply = h.project.importDataset.bind(h.project);
  h.project.importDataset = (...args) => { apply(...args); return { state: 'uncertain' }; };
  const p = await h.prepare(), result = await h.execute(p.operation);
  assert.equal(result.state, 'uncertain'); assert.equal(readFileSync(h.file, 'utf8'), p.remote);
  h.imports.invalidate(); assert.equal(h.imports.status(p.operation).state, 'uncertain');
  await assert.rejects(h.imports.list(openProject(h.root), { ...h.selection(), context: 'new-context' }, {}), { status: 503 });
  await assert.rejects(h.execute(p.operation), { status: 503 });
});

test('remote failures/timeouts and closing during preparation cannot create a late authorization', async (t) => {
  const timed = fixture(t, { timeoutMs: 10 });
  timed.state.delay = () => new Promise<void>(() => {});
  await assert.rejects(timed.prepare(), { status: 504 }); assert.equal(existsSync(timed.file), false);
  const h = fixture(t); let entered!: () => void, release!: () => void;
  const started = new Promise<void>(r => { entered = r; }), gate = new Promise<void>(r => { release = r; });
  h.state.delay = async () => { entered(); await gate; };
  const pending = h.prepare(); await started; h.imports.close(); release();
  await assert.rejects(pending); assert.equal(existsSync(h.file), false);
});

test('HTTP import uses active context, strict schemas, bearer/Origin and receipt-only recovery', async (t) => {
  const h = fixture(t), app = await startWebApp(h.root, { servers: { configFile: h.configFile }, imports: { datasets: h.datasets, backupDirectory: h.backupDirectory } });
  t.after(() => app.close()); const u = new URL(app.url), origin = u.origin, auth = { authorization: 'Bearer ' + u.hash.slice(1) };
  const get = (path: string) => fetch(origin + path, { headers: auth });
  const post = (action: string, body: unknown, context?: string, headers = {}) => fetch(origin + '/api/' + action, { method: 'POST', headers: { ...auth, origin, 'content-type': 'application/json', ...(context ? { 'x-fluigctl-context': context } : {}), ...headers }, body: JSON.stringify(body) });
  let ctx = await (await get('/api/context')).json();
  ctx = await (await post('context', { revision: ctx.revision, kind: 'server', value: 'fixture', serversRevision: ctx.serversRevision })).json();
  assert.equal((await post('imports/dataset/list', {}, ctx.revision, { authorization: '' })).status, 401);
  assert.equal((await post('imports/dataset/list', {}, ctx.revision, { origin: 'http://evil.invalid' })).status, 403);
  assert.equal((await post('imports/dataset/list', {})).status, 409);
  const catalog = await (await post('imports/dataset/list', {}, ctx.revision)).json();
  const p = await (await post('imports/dataset/prepare', { catalog: catalog.catalog, id: 'dsOne' }, ctx.revision)).json();
  assert.equal((await post('imports/dataset/execute', { operation: p.operation, path: 'escape.js' }, ctx.revision)).status, 400);
  const result = await (await post('imports/dataset/execute', { operation: p.operation }, ctx.revision)).json(); assert.equal(result.state, 'verified');
  assert.deepEqual(await (await get('/api/imports/dataset/status?operation=' + p.operation)).json(), result);
  assert.equal((await post('imports/dataset/execute', { operation: p.operation }, ctx.revision)).status, 409);
  assert.ok(!JSON.stringify(result).includes('synthetic-password'));
  const nextPlan = await (await post('imports/dataset/prepare', { catalog: catalog.catalog, id: 'dsOne' }, ctx.revision)).json();
  ctx = await (await post('context', { revision: ctx.revision, kind: 'server', value: null, serversRevision: ctx.serversRevision })).json();
  ctx = await (await post('context', { revision: ctx.revision, kind: 'server', value: 'fixture', serversRevision: ctx.serversRevision })).json();
  assert.equal((await post('imports/dataset/execute', { operation: nextPlan.operation }, ctx.revision)).status, 409);
});
