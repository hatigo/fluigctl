import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { CATALOG_LIMITS, datasetCatalog, type CatalogOptions, type DatasetReader } from '../src/web/catalog.js';
import { openProject, ProjectError } from '../src/web/project.js';
import { serverSettings } from '../src/web/servers.js';
import { startWebApp } from '../src/web/server.js';
import { fakeFluig } from './helpers/fake-fluig.js';
import { datasetClient, loadDataset } from '../src/fluig/dataset-service.js';

const secret = 'synthetic-catalog-credential';
function fixture(t: test.TestContext, options: CatalogOptions = {}) {
  const home = mkdtempSync(join(tmpdir(), 'web-catalog-')), root = join(home, 'project');
  mkdirSync(root);
  const configFile = join(home, 'config/servers.json'), env = join(home, 'config/env');
  mkdirSync(join(home, 'config'));
  const passwordEnv = `FIXTURE_${randomBytes(8).toString('hex').toUpperCase()}`;
  const server = { host: 'example.invalid', port: 443, ssl: true, username: 'catalog-user', companyId: 1, userCode: 'fixture-user', passwordEnv, prod: true };
  writeFileSync(configFile, JSON.stringify({ version: 1, servers: { fixture: server } }), { mode: 0o600 });
  writeFileSync(env, `export ${passwordEnv}='${secret}'\n`, { mode: 0o600 });
  const calls: string[] = [];
  const datasets: DatasetReader = options.datasets ?? {
    async list(_server, password) { assert.equal(password, secret); calls.push('list'); return ['dsNew', 'dsExisting']; },
    async load(_server, password, id) { assert.equal(password, secret); calls.push(id); return { tipo: 'CUSTOM', impl: 'function createDataset() {}', description: 'Synthetic description' }; },
  };
  const settings = serverSettings({ configFile });
  const project = openProject(root), catalog = datasetCatalog(project, settings, { ...options, datasets });
  t.after(() => { catalog.close(); settings.close(); rmSync(home, { recursive: true, force: true }); });
  const list = () => catalog.list({ server: 'fixture', revision: settings.list().revision });
  const prepare = (catalogId: string, id = 'dsNew') => catalog.prepare({ catalog: catalogId, id });
  return { home, root, configFile, env, project, catalog, settings, calls, list, prepare, datasets, server };
}
const status = (expected: number) => (error: unknown) => error instanceof ProjectError && error.status === expected && !error.message.includes(secret);

test('catalog list uses existing credentials and returns only bounded, secret-free identifiers and target metadata', async (t) => {
  const h = fixture(t), before = [readFileSync(h.configFile), readFileSync(h.env)];
  const result = await h.list();
  assert.deepEqual(result.items.map((item) => item.id), ['dsExisting', 'dsNew']);
  assert.equal(result.server.prod, true);
  assert.equal(result.readOnly, true);
  assert.equal(JSON.stringify(result).includes(secret), false);
  assert.equal(JSON.stringify(result).includes(h.home), false);
  assert.deepEqual(h.calls, ['list']);
  assert.deepEqual([readFileSync(h.configFile), readFileSync(h.env)], before);
  assert.equal(existsSync(join(h.root, 'datasets')), false);
});

test('prepare compares new, equal and changed files using the existing nested dataset destination rule, without writes', async (t) => {
  const h = fixture(t);
  const snapshot = await h.list();
  const first = await h.prepare(snapshot.catalog);
  assert.equal(first.path, 'datasets/dsNew.js');
  assert.equal(first.status, 'new');
  assert.equal(first.local, null);
  assert.equal(existsSync(join(h.root, 'datasets')), false);
  mkdirSync(join(h.root, 'datasets/nested'), { recursive: true });
  const file = join(h.root, 'datasets/nested/dsExisting.js');
  writeFileSync(file, 'function createDataset() {}');
  const equal = await h.prepare(snapshot.catalog, 'dsExisting');
  assert.equal(equal.status, 'equal');
  assert.equal(equal.exact, true);
  assert.equal(equal.path, 'datasets/nested/dsExisting.js');
  writeFileSync(file, 'const localDraft = true;');
  const changed = await h.prepare(snapshot.catalog, 'dsExisting');
  assert.equal(changed.status, 'different');
  assert.equal(changed.local, 'const localDraft = true;');
  assert.equal(readFileSync(file, 'utf8'), 'const localDraft = true;');
  assert.equal(changed.readOnly, true);
  assert.ok(changed.localRevision);
});

test('normalization matches CLI but exact-text differences remain explicit in previews', async (t) => {
  const h = fixture(t, { datasets: { list: async () => ['dsExisting'], load: async () => ({ tipo: 'CUSTOM', impl: 'const x = "?";' }) } });
  mkdirSync(join(h.root, 'datasets'));
  writeFileSync(join(h.root, 'datasets/dsExisting.js'), 'const x = "—";\r\n ');
  const result = await h.prepare((await h.list()).catalog, 'dsExisting');
  assert.equal(result.status, 'equal');
  assert.equal(result.exact, false);
  assert.equal(result.local, 'const x = "—";\r\n ');
  assert.equal(result.remote, 'const x = "?";');
});

test('ambiguous destinations reject before source acquisition', async (t) => {
  const h = fixture(t);
  mkdirSync(join(h.root, 'datasets/nested'), { recursive: true });
  writeFileSync(join(h.root, 'datasets/dsNew.js'), 'first');
  writeFileSync(join(h.root, 'datasets/nested/dsNew.js'), 'second');
  await assert.rejects(h.prepare((await h.list()).catalog), status(409));
  assert.deepEqual(h.calls, ['list']);
});

test('an existing directory at the proposed file path is a conflict, not a new file', async (t) => {
  const h = fixture(t);
  mkdirSync(join(h.root, 'datasets/dsNew.js'), { recursive: true });
  await assert.rejects(h.prepare((await h.list()).catalog), status(409));
  assert.deepEqual(h.calls, ['list']);
});

test('links, hard links and protected subtrees never become dataset destinations', async (t) => {
  for (const kind of ['directory-link', 'file-link', 'hard-link', 'protected-folder']) {
    const h = fixture(t), outside = join(h.home, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'dsNew.js'), secret);
    if (kind === 'directory-link') symlinkSync(outside, join(h.root, 'datasets'));
    else {
      mkdirSync(join(h.root, 'datasets'));
      if (kind === 'file-link') symlinkSync(join(outside, 'dsNew.js'), join(h.root, 'datasets/dsNew.js'));
      else if (kind === 'hard-link') linkSync(join(outside, 'dsNew.js'), join(h.root, 'datasets/dsNew.js'));
      else mkdirSync(join(h.root, 'datasets/.private'));
    }
    await assert.rejects(h.prepare((await h.list()).catalog), status(kind === 'protected-folder' ? 409 : 403));
    assert.deepEqual(h.calls, ['list']);
    assert.equal(readFileSync(join(outside, 'dsNew.js'), 'utf8'), secret);
  }
});

test('local scan limits are refusals, not incomplete searches accepting a default destination', async (t) => {
  const h = fixture(t);
  mkdirSync(join(h.root, 'datasets'));
  for (let i = 0; i < 2001; i++) writeFileSync(join(h.root, 'datasets', `${i}.txt`), '');
  await assert.rejects(h.prepare((await h.list()).catalog), status(409));
  assert.deepEqual(h.calls, ['list']);
  assert.equal(existsSync(join(h.root, 'datasets/dsNew.js')), false);
});

test('excessive dataset nesting and missing credentials reject before remote reads', async (t) => {
  const h = fixture(t);
  mkdirSync(join(h.root, 'datasets', ...Array(33).fill('nested')), { recursive: true });
  await assert.rejects(h.prepare((await h.list()).catalog), status(403));
  assert.deepEqual(h.calls, ['list']);
  const missing = fixture(t);
  writeFileSync(missing.env, '# no credential here\n');
  await assert.rejects(missing.list(), status(400));
  assert.deepEqual(missing.calls, []);
});

test('local binary/oversized files and replaced roots reject without returning partial code', async (t) => {
  for (const content of [Buffer.from([0, 1]), Buffer.alloc(512 * 1024 + 1, 65)]) {
    const h = fixture(t);
    mkdirSync(join(h.root, 'datasets'));
    writeFileSync(join(h.root, 'datasets/dsNew.js'), content);
    await assert.rejects(h.prepare((await h.list()).catalog), status(409));
    assert.deepEqual(h.calls, ['list']);
  }
  const h = fixture(t), snapshot = await h.list();
  renameSync(h.root, join(h.home, 'old-project')); mkdirSync(h.root);
  await assert.rejects(h.prepare(snapshot.catalog), status(409));
});

test('selection uses exact catalog identity; malicious/credential-like identifiers cannot become paths', async (t) => {
  const ids = ['../escape', 'password', 'id_rsa', '<img onerror=evil>', 'dsNew'];
  const h = fixture(t, { datasets: { list: async () => ids, load: async () => { throw new Error('must not load'); } } });
  const snapshot = await h.list();
  for (const item of snapshot.items) assert.equal(item.importable, item.id === 'dsNew');
  for (const id of ids.slice(0, -1)) await assert.rejects(h.prepare(snapshot.catalog, id), status(422));
  await assert.rejects(h.prepare(snapshot.catalog, 'not-in-the-list'), status(400));
  await assert.rejects(h.catalog.prepare({ catalog: snapshot.catalog, id: 'dsNew', path: '/tmp/arbitrary' }), status(400));
});

test('empty catalog differs from connection/auth failures, malformed entries, duplicates and overflow', async (t) => {
  const empty = fixture(t, { datasets: { list: async () => [], load: async () => ({}) } });
  assert.deepEqual((await empty.list()).items, []);
  for (const ids of [['same', 'same'], ['bad\nname'], Array.from({ length: 1001 }, (_, i) => `ds${i}`)]) {
    const h = fixture(t, { datasets: { list: async () => ids, load: async () => ({}) } });
    await assert.rejects(h.list(), status(ids.length > 1000 ? 413 : 502));
  }
  const broken = fixture(t, { datasets: { list: async () => { throw new Error(secret + ' cookie=fake'); }, load: async () => ({}) } });
  await assert.rejects(broken.list(), status(502));
});

test('remote source must remain CUSTOM and bounded text; invalid payloads never appear as an empty script', async (t) => {
  for (const [payload, code] of [
    [{ tipo: 'BUILTIN', impl: 'java.class' }, 422], [{}, 422],
    [{ tipo: 'CUSTOM', impl: 'a'.repeat(512 * 1024 + 1) }, 413],
    [{ tipo: 'CUSTOM', impl: '\u0000bad' }, 422], [{ tipo: 'CUSTOM', impl: '\ud800' }, 422],
    [{ tipo: 'CUSTOM', impl: '', description: 'a'.repeat(4097) }, 502],
  ] as const) {
    const h = fixture(t, { datasets: { list: async () => ['dsNew'], load: async () => payload } });
    await assert.rejects(h.prepare((await h.list()).catalog), status(code));
    assert.equal(existsSync(join(h.root, 'datasets')), false);
  }
});

test('server/env revisions are revalidated before requests and after asynchronous network reads', async (t) => {
  const h = fixture(t), old = h.settings.list().revision;
  writeFileSync(h.env, readFileSync(h.env, 'utf8') + '# external\n');
  await assert.rejects(h.catalog.list({ server: 'fixture', revision: old }), status(409));
  assert.deepEqual(h.calls, []);
  const during = fixture(t);
  during.datasets.list = async () => { writeFileSync(during.env, readFileSync(during.env, 'utf8') + '# changed during list\n'); return ['dsNew']; };
  await assert.rejects(during.list(), status(409));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const later = fixture(t, { datasets: { list: async () => ['dsNew'], load: async () => { await gate; return { tipo: 'CUSTOM', impl: 'remote' }; } } });
  const pending = later.prepare((await later.list()).catalog);
  writeFileSync(later.configFile, readFileSync(later.configFile, 'utf8') + ' ');
  release();
  await assert.rejects(pending, status(409));
});

test('comparison rechecks the current local file after asynchronous source acquisition', async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const h = fixture(t, { datasets: { list: async () => ['dsNew'], load: async () => { await gate; return { tipo: 'CUSTOM', impl: 'remote' }; } } });
  const pending = h.prepare((await h.list()).catalog);
  mkdirSync(join(h.root, 'datasets')); writeFileSync(join(h.root, 'datasets/dsNew.js'), 'new local draft');
  release();
  assert.equal((await pending).local, 'new local draft');
});

test('catalog expiry, replacement and separate sessions invalidate stale selection capabilities', async (t) => {
  let clock = 0;
  const h = fixture(t, { now: () => clock });
  const first = await h.list(), second = await h.list();
  await assert.rejects(h.prepare(first.catalog), status(409));
  clock += CATALOG_LIMITS.ttlMs;
  await assert.rejects(h.prepare(second.catalog), status(409));
  const other = fixture(t);
  await assert.rejects(other.prepare((await h.list()).catalog), status(409));
});

test('concurrent queries reject, deadlines and shutdown abort even a fake ignoring cancellation', async (t) => {
  const h = fixture(t, { timeoutMs: 10, datasets: { list: async () => new Promise(() => {}), load: async () => ({}) } });
  const pending = h.list();
  await assert.rejects(h.list(), status(409));
  await assert.rejects(pending, status(504));
  const next = h.list(); h.catalog.close();
  await assert.rejects(next, status(503));
  await assert.rejects(h.list(), status(503));
});

test('HTTP catalog routes require current token, exact Origin, bounded JSON and no arbitrary commands/paths', async (t) => {
  const h = fixture(t), app = await startWebApp(h.root, { servers: { configFile: h.configFile }, catalog: { datasets: h.datasets } });
  t.after(() => app.close());
  const url = new URL(app.url), auth = { authorization: `Bearer ${url.hash.slice(1)}` };
  const headers = { ...auth, origin: url.origin, 'content-type': 'application/json' };
  const listing = await (await fetch(url.origin + '/api/servers', { headers: auth })).json() as { revision: string };
  const body = JSON.stringify({ server: 'fixture', revision: listing.revision });
  const path = url.origin + '/api/catalog/datasets/list';
  for (const [sent, expected] of [[{}, 401], [auth, 403], [{ ...headers, origin: 'null' }, 403], [{ ...headers, 'content-type': 'text/plain' }, 415]] as const) assert.equal((await fetch(path, { method: 'POST', headers: sent, body })).status, expected);
  assert.equal((await fetch(path + '?extra=1', { method: 'POST', headers, body })).status, 400);
  assert.equal((await fetch(path, { method: 'POST', headers, body: ' '.repeat(17000) })).status, 413);
  assert.equal((await fetch(path, { method: 'POST', headers, body: JSON.stringify({ server: 'fixture', revision: listing.revision, command: 'exec' }) })).status, 400);
  assert.deepEqual(h.calls, []);
  const response = await fetch(path, { method: 'POST', headers, body });
  assert.equal(response.status, 200);
  const result = await response.json() as { catalog: string };
  const prepared = await fetch(url.origin + '/api/catalog/datasets/prepare', { method: 'POST', headers, body: JSON.stringify({ catalog: result.catalog, id: 'dsNew' }) });
  assert.equal(prepared.status, 200);
  const text = await prepared.text();
  assert.ok(!text.includes(secret)); assert.ok(!text.includes(h.home));
  for (const route of ['/api/catalog/datasets/import', '/api/import', '/api/pull', '/api/push']) assert.equal((await fetch(url.origin + route, { method: 'POST', headers })).status, 405);
  assert.equal(existsSync(join(h.root, 'datasets')), false);
});

const wsdl = readFileSync(new URL('./fixtures/wsdl/ECMDatasetService.wsdl', import.meta.url), 'utf8');
const envelope = (body: string) => `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${body}</soap:Body></soap:Envelope>`;
const soapList = (items = '') => envelope(`<ns:findAllFormulariesDatasetsResponse xmlns:ns="http://ws.dataservice.ecm.technology.totvs.com/"><dataset>${items}</dataset></ns:findAllFormulariesDatasetsResponse>`);

test('bounded SOAP reads reuse the client, accept genuine empty results and reject HTML/auth/oversized/redirect responses', async () => {
  for (const scenario of ['valid', 'empty', 'malformed', 'html', 'auth', 'large', 'redirect']) {
    const fluig = await fakeFluig({ '/webdesk/ECMDatasetService': (req) => req.method === 'GET' ? { body: wsdl, headers: { 'content-type': 'text/xml' } } : scenario === 'auth' ? { status: 403, body: secret } : scenario === 'redirect' ? { status: 302, headers: { location: '/not-allowed' }, body: '' } : { body: scenario === 'valid' ? soapList('<item><datasetId>dsOne</datasetId><type>CUSTOM</type></item><item><datasetId>builtin</datasetId><type>BUILTIN</type></item>') : scenario === 'empty' ? soapList() : scenario === 'malformed' ? soapList('not-an-array') : scenario === 'large' ? 'x'.repeat(100000) : '<html>login</html>', headers: { 'content-type': 'text/xml' } } });
    try {
      const client = await datasetClient(fluig.url, 1, 'fixture', secret, { signal: AbortSignal.timeout(2000), maxBytes: 50000 });
      if (scenario === 'valid' || scenario === 'empty') assert.deepEqual(await client.listCustom(), scenario === 'valid' ? ['dsOne'] : []);
      else await assert.rejects(client.listCustom());
      assert.ok(fluig.requests.every((request) => request.url.startsWith('/webdesk/ECMDatasetService')));
    } finally { await fluig.close(); }
  }
});

test('web-only WSDL guards reject foreign/file imports before loading them and enforce aggregate response size', async () => {
  const trap = await fakeFluig({ '/trap.xsd': { body: '<schema />' } });
  try {
    for (const location of [`${trap.url}/trap.xsd`, 'file:///definitely-not-a-web-catalog-fixture.xsd']) {
      const malicious = wsdl.replace('<xs:complexType name="formDatasetDTO">', `<xs:import namespace="urn:trap" schemaLocation="${location}"/><xs:complexType name="formDatasetDTO">`);
      const fluig = await fakeFluig({ '/webdesk/ECMDatasetService': { body: malicious } });
      try { await assert.rejects(datasetClient(fluig.url, 1, 'fixture', secret, { signal: AbortSignal.timeout(2000), maxBytes: 50000 }), /Destino SOAP não permitido/); }
      finally { await fluig.close(); }
    }
    assert.equal(trap.requests.length, 0);
    const fluig = await fakeFluig({ '/webdesk/ECMDatasetService': (req) => ({ body: req.method === 'GET' ? wsdl : soapList('<item><datasetId>dsOne</datasetId><type>CUSTOM</type></item>') }) });
    try {
      const client = await datasetClient(fluig.url, 1, 'fixture', secret, { signal: AbortSignal.timeout(2000), maxBytes: Buffer.byteLength(wsdl) + 50 });
      await assert.rejects(client.listCustom(), /limite agregado/);
    } finally { await fluig.close(); }
  } finally { await trap.close(); }
});

test('bounded SOAP and REST transports actually abort open loopback connections', async () => {
  for (const kind of ['soap', 'rest']) {
    let started!: () => void, disconnected!: () => void;
    const entered = new Promise<void>((resolve) => { started = resolve; });
    const closed = new Promise<void>((resolve) => { disconnected = resolve; });
    const server = createServer((_req, res) => { res.once('close', disconnected); started(); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const url = `http://127.0.0.1:${address.port}`, controller = new AbortController();
    try {
      const pending = kind === 'soap' ? datasetClient(url, 1, 'fixture', secret, { signal: controller.signal, maxBytes: 50000 }) : loadDataset(url, 'fake-cookie', 'dsOne', { signal: controller.signal, maxBytes: 50000 });
      await entered;
      controller.abort();
      await assert.rejects(pending);
      await closed;
    } finally { controller.abort(); server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
  }
});

test('default web adapter uses only SOAP list, login and REST source reads against a synthetic Fluig', async (t) => {
  const h = fixture(t);
  const fluig = await fakeFluig({
    '/webdesk/ECMDatasetService': (req) => ({ body: req.method === 'GET' ? wsdl : soapList('<item><datasetId>dsOne</datasetId><type>CUSTOM</type></item>'), headers: { 'content-type': 'text/xml' } }),
    '/portal/api/servlet/login.do': { status: 302, headers: { 'set-cookie': 'JSESSIONID=synthetic-cookie; Path=/; HttpOnly', location: '/not-followed' } },
    '/ecm/api/rest/ecm/dataset/loadDataset': { body: JSON.stringify({ content: { type: 'CUSTOM', datasetImpl: 'remote synthetic code', datasetDescription: 'Fixture' } }) },
  });
  t.after(() => fluig.close());
  const endpoint = new URL(fluig.url);
  writeFileSync(h.configFile, JSON.stringify({ version: 1, servers: { fixture: { ...h.server, host: endpoint.hostname, port: Number(endpoint.port), ssl: false } } }));
  const app = await startWebApp(h.root, { servers: { configFile: h.configFile } });
  t.after(() => app.close());
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}`, origin: url.origin, 'content-type': 'application/json' };
  const settings = await (await fetch(url.origin + '/api/servers', { headers })).json() as { revision: string };
  const response = await fetch(url.origin + '/api/catalog/datasets/list', { method: 'POST', headers, body: JSON.stringify({ server: 'fixture', revision: settings.revision }) });
  assert.equal(response.status, 200);
  const snapshot = await response.json() as { catalog: string };
  const prepared = await fetch(url.origin + '/api/catalog/datasets/prepare', { method: 'POST', headers, body: JSON.stringify({ catalog: snapshot.catalog, id: 'dsOne' }) });
  assert.equal(prepared.status, 200);
  const text = await prepared.text();
  assert.match(text, /remote synthetic code/); assert.ok(!text.includes(secret)); assert.ok(!text.includes('synthetic-cookie'));
  assert.deepEqual(fluig.requests.map((request) => [request.method, request.url.split('?')[0]]), [
    ['GET', '/webdesk/ECMDatasetService'], ['POST', '/webdesk/ECMDatasetService'], ['POST', '/portal/api/servlet/login.do'], ['GET', '/ecm/api/rest/ecm/dataset/loadDataset'],
  ]);
  assert.match(fluig.requests[1]!.body, /findAllFormulariesDatasets/);
  assert.equal(fluig.requests[3]!.headers.cookie, 'JSESSIONID=synthetic-cookie');
  assert.equal(existsSync(join(h.root, 'datasets')), false);
});

test('bounded REST reads reject malformed/error/oversized responses, and keep existing unbounded defaults unchanged', async () => {
  for (const scenario of ['valid', 'html', 'auth', 'large']) {
    const fluig = await fakeFluig({ '/ecm/api/rest/ecm/dataset/loadDataset': () => scenario === 'auth' ? { status: 403, body: secret } : { body: scenario === 'valid' ? JSON.stringify({ type: 'CUSTOM', datasetImpl: 'safe' }) : scenario === 'large' ? 'x'.repeat(1000) : '<html>login</html>' } });
    try {
      const read = () => loadDataset(fluig.url, 'fake-cookie', 'dsOne', { signal: AbortSignal.timeout(2000), maxBytes: 100 });
      if (scenario === 'valid') assert.equal((await read()).impl, 'safe');
      else await assert.rejects(read());
      if (scenario === 'html') assert.deepEqual(await loadDataset(fluig.url, 'fake-cookie', 'dsOne'), {});
    } finally { await fluig.close(); }
  }
});
