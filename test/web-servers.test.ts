import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadConfig, type Server } from '../src/config.js';
import { testServer } from '../src/commands/server-test.js';
import { ProjectError } from '../src/web/project.js';
import { serverSettings, type ServerOptions } from '../src/web/servers.js';
import { startWebApp } from '../src/web/server.js';

const secret = 'synthetic-password-not-a-real-credential';
const identity = { pingOk: true, companyId: 7, userCode: 'synthetic-user', divergencias: ['must not be reflected'] };
const probe: typeof testServer = async () => identity;
function fixture(t: test.TestContext, options: ServerOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), 'web-settings-'));
  const directory = join(root, 'config'), configFile = join(directory, 'servers.json'), env = join(directory, 'env');
  const service = serverSettings({ configFile, probe, ...options });
  t.after(() => { service.close(); rmSync(root, { force: true, recursive: true }); });
  const body = (overrides: Record<string, unknown> = {}) => ({ revision: service.list().revision, mode: 'create', name: 'fixture', host: 'example.invalid', port: 443, ssl: true, username: 'tester', password: secret, ...overrides });
  return { root, directory, configFile, env, service, body };
}
function status(code: number) { return (error: unknown) => error instanceof ProjectError && error.status === code && !error.message.includes(secret); }

test('create validates before writing; list/results are explicit secret-free DTOs; files private', async (t) => {
  let calls = 0;
  const h = fixture(t, { probe: async (server, password, signal) => {
    calls++;
    assert.equal(existsSync(h.configFile), false);
    assert.equal(existsSync(h.env), false);
    assert.equal(password, secret);
    assert.equal(server.host, 'example.invalid');
    assert.ok(signal);
    return identity;
  } });
  const result = await h.service.save(h.body());
  assert.equal(calls, 1);
  assert.deepEqual(result, { ok: true, saved: true, companyId: 7, userCode: 'synthetic-user', prod: false });
  const listed = h.service.list();
  assert.equal(listed.servers[0]?.passwordEnv, 'FLUIG_FIXTURE_PASSWORD');
  assert.equal(listed.servers[0]?.companyId, 7);
  assert.ok(!JSON.stringify([listed, result]).includes(secret));
  assert.ok(!readFileSync(h.configFile, 'utf8').includes(secret));
  assert.equal(statSync(h.configFile).mode & 0o777, 0o600);
  assert.equal(statSync(h.env).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(h.directory).sort(), ['env', 'servers.json']);
});

test('test discovers identity without any filesystem write; save always validates again', async (t) => {
  let calls = 0;
  const h = fixture(t, { probe: async () => { calls++; return identity; } });
  const body = h.body();
  assert.equal((await h.service.test(body)).saved, false);
  assert.equal(existsSync(h.directory), false);
  await h.service.save(body);
  assert.equal(calls, 2);
});

test('invalid credentials, ping and identity do not change either file or leak errors', async (t) => {
  for (const kind of ['throw', 'ping', 'company', 'user']) {
    const h = fixture(t, { probe: async () => {
      if (kind === 'throw') throw new Error(secret + ' cookie=fake-session');
      return { ...identity, ...(kind === 'ping' ? { pingOk: false } : kind === 'company' ? { companyId: -1 } : { userCode: '' }) };
    } });
    await assert.rejects(h.service.save(h.body()), status(502));
    assert.equal(existsSync(h.directory), false);
  }
});

test('edit with omitted password, password reference and prod preserves them and unrelated entries', async (t) => {
  const seen: string[] = [];
  const h = fixture(t, { probe: async (_s, password) => { seen.push(password); return identity; } });
  await h.service.save(h.body({ passwordEnv: 'TEST_WEB_PRIVATE_REFERENCE', prod: true }));
  const prior = readFileSync(h.env);
  await h.service.save(h.body({ mode: 'edit', password: undefined, host: 'other.invalid' }));
  const server = loadConfig(h.configFile).servers['fixture']!;
  assert.equal(server.passwordEnv, 'TEST_WEB_PRIVATE_REFERENCE');
  assert.equal(server.prod, true);
  assert.deepEqual(readFileSync(h.env), prior);
  assert.deepEqual(seen, [secret, secret]);
  await h.service.save(h.body({ name: 'second', host: 'other2.invalid' }));
  assert.equal(loadConfig(h.configFile).servers['fixture']?.prod, true);
});

test('production cannot be removed or bypassed with an exact endpoint alias', async (t) => {
  const h = fixture(t);
  await h.service.save(h.body({ prod: true }));
  for (const body of [h.body({ mode: 'edit', prod: false }), h.body({ name: 'alias', host: 'EXAMPLE.INVALID.', prod: false })]) {
    await assert.rejects(h.service.save(body), status(403));
  }
  await h.service.save(h.body({ name: 'alias' }));
  assert.equal(loadConfig(h.configFile).servers['alias']?.prod, true);
});

test('stale versions and env changes refuse before network or persistence', async (t) => {
  let calls = 0;
  const h = fixture(t, { probe: async () => { calls++; return identity; } });
  const stale = h.body();
  await h.service.save(stale);
  await assert.rejects(h.service.save({ ...stale, name: 'second' }), status(409));
  const next = h.body({ mode: 'edit' });
  writeFileSync(h.env, 'export ANOTHER_TEST_VAR=changed\n', { mode: 0o600 });
  await assert.rejects(h.service.save(next), status(409));
  assert.equal(calls, 1);
});

test('external update while login pending is retained; concurrent requests are rejected', async (t) => {
  let unblock!: () => void;
  const pending = new Promise<void>((resolve) => { unblock = resolve; });
  const h = fixture(t, { probe: async () => { await pending; return identity; } });
  const body = h.body(), saving = h.service.save(body);
  await assert.rejects(h.service.save(body), status(409));
  mkdirSync(h.directory);
  const external = '{"version":1,"servers":{}}\n';
  writeFileSync(h.configFile, external);
  unblock();
  await assert.rejects(saving, status(409));
  assert.equal(readFileSync(h.configFile, 'utf8'), external);
  assert.equal(existsSync(h.env), false);
});

test('independent web sessions recheck current configuration at commit time', async (t) => {
  const h = fixture(t);
  let unblock!: () => void;
  const pending = new Promise<void>((resolve) => { unblock = resolve; });
  const other = serverSettings({ configFile: h.configFile, probe: async () => { await pending; return identity; } });
  t.after(() => other.close());
  const saving = other.save(h.body({ revision: other.list().revision, name: 'second' }));
  await h.service.save(h.body());
  unblock();
  await assert.rejects(saving, status(409));
  assert.deepEqual(Object.keys(loadConfig(h.configFile).servers), ['fixture']);
});

test('second-file failure compensates previous password, cleans staging files and permits retry', async (t) => {
  let broken = false;
  const h = fixture(t, { rename: (source, target) => {
    if (broken && target === h.configFile) throw new Error('synthetic disk failure');
    renameSync(source, target);
  } });
  await h.service.save(h.body());
  const oldEnv = readFileSync(h.env), oldConfig = readFileSync(h.configFile);
  broken = true;
  await assert.rejects(h.service.save(h.body({ mode: 'edit', password: 'another-synthetic-password' })), status(500));
  assert.deepEqual(readFileSync(h.env), oldEnv);
  assert.deepEqual(readFileSync(h.configFile), oldConfig);
  assert.deepEqual(readdirSync(h.directory).sort(), ['env', 'servers.json']);
  broken = false;
  await h.service.save(h.body({ mode: 'edit', password: 'another-synthetic-password' }));
});

test('initial config failure removes new env; env failure never replaces config', async (t) => {
  for (const targetFile of ['config', 'env']) {
    const h = fixture(t, { rename: (source, target) => {
      if (target === (targetFile === 'config' ? h.configFile : h.env)) throw new Error('disk');
      renameSync(source, target);
    } });
    await assert.rejects(h.service.save(h.body()));
    assert.equal(existsSync(h.configFile), false);
    assert.equal(existsSync(h.env), false);
    assert.deepEqual(readdirSync(h.directory), []);
  }
});

test('compensation failure is reported as partial and blocks further use', async (t) => {
  let broken = false, envCalls = 0;
  const h = fixture(t, { rename: (source, target) => {
    if (broken && target === h.configFile) throw new Error('disk');
    if (broken && target === h.env && ++envCalls === 2) throw new Error('rollback disk');
    renameSync(source, target);
  } });
  await h.service.save(h.body());
  broken = true;
  await assert.rejects(h.service.save(h.body({ mode: 'edit', password: 'changed-test-only' })), status(503));
  assert.throws(() => h.service.list(), status(503));
});

test('shutdown during login prevents save even if the client ignores abort', async (t) => {
  let unblock!: () => void;
  const pending = new Promise<void>((resolve) => { unblock = resolve; });
  const h = fixture(t, { probe: async () => { await pending; return identity; } });
  const saving = h.service.save(h.body());
  h.service.close();
  unblock();
  await assert.rejects(saving, status(503));
  assert.equal(existsSync(h.directory), false);
});

test('strict input rejects unknown fields, bad host/port/types and unrepresentable passwords before login', async (t) => {
  let calls = 0;
  const h = fixture(t, { probe: async () => { calls++; return identity; } });
  for (const patch of [
    { command: 'arbitrary' }, { name: '../bad' }, { name: 'constructor' }, { mode: 'delete' }, { host: 'https://example.invalid' },
    { host: 'user:pass@example.invalid' }, { host: 'example.invalid/path' }, { host: 'x:8080' }, { host: 'x:80' },
    { port: 0 }, { port: 65536 }, { port: '443' }, { ssl: 'true' }, { username: '' },
    { passwordEnv: 'bad-name' }, { prod: 'false' }, { password: 'line\nbreak' }, { password: `both'"` },
  ]) await assert.rejects(h.service.save(h.body(patch)), status(400));
  assert.equal(calls, 0);
  assert.equal(existsSync(h.directory), false);
});

test('shared password references and process environment precedence cannot silently replace credentials', async (t) => {
  const h = fixture(t);
  await h.service.save(h.body({ passwordEnv: 'TEST_WEB_SHARED' }));
  await assert.rejects(h.service.save(h.body({ name: 'second', passwordEnv: 'TEST_WEB_SHARED' })), status(409));
  process.env['TEST_WEB_ENV_OVERRIDE'] = 'different-synthetic-password';
  t.after(() => { delete process.env['TEST_WEB_ENV_OVERRIDE']; });
  await assert.rejects(h.service.save(h.body({ passwordEnv: 'TEST_WEB_ENV_OVERRIDE', mode: 'edit' })), status(409));
});

test('malformed configuration, credential symlinks and parent symlinks are refused', async (t) => {
  const h = fixture(t);
  mkdirSync(h.directory);
  writeFileSync(h.configFile, '{broken');
  assert.throws(() => h.service.list(), status(409));
  rmSync(h.configFile);
  const outside = join(h.root, 'outside');
  writeFileSync(outside, secret);
  symlinkSync(outside, h.env);
  assert.throws(() => h.service.list(), status(409));
  rmSync(h.directory, { recursive: true });
  const folder = join(h.root, 'folder'); mkdirSync(folder);
  symlinkSync(folder, h.directory);
  assert.throws(() => h.service.list(), status(409));
});

test('invalid UTF-8 and writes exceeding the stored-byte limit are refused without effects', async (t) => {
  const h = fixture(t);
  mkdirSync(h.directory);
  writeFileSync(h.env, Buffer.from([0xff]));
  assert.throws(() => h.service.list(), status(409));
  const previous = Buffer.from('#' + 'a'.repeat(1024 * 1024 - 2) + '\n');
  writeFileSync(h.env, previous);
  await assert.rejects(h.service.save(h.body()), status(413));
  assert.equal(existsSync(h.configFile), false);
  assert.deepEqual(readFileSync(h.env), previous);
});

test('explicit new password reference uses that source; missing credentials do not call the network', async (t) => {
  const seen: string[] = [];
  const h = fixture(t, { probe: async (_s, password) => { seen.push(password); return identity; } });
  await assert.rejects(h.service.test(h.body({ password: undefined })), status(400));
  assert.deepEqual(seen, []);
  await h.service.save(h.body());
  const oldEnv = readFileSync(h.env);
  writeFileSync(h.env, oldEnv + "export TEST_WEB_EXPLICIT='another-fake-credential'\n");
  await h.service.save(h.body({ mode: 'edit', passwordEnv: 'TEST_WEB_EXPLICIT', password: undefined }));
  assert.equal(loadConfig(h.configFile).servers['fixture']?.passwordEnv, 'TEST_WEB_EXPLICIT');
  assert.deepEqual(seen, [secret, 'another-fake-credential']);
});

test('existing web lock refuses writes without touching either file', async (t) => {
  const h = fixture(t);
  mkdirSync(h.directory);
  mkdirSync(join(h.directory, '.web-servers-lock'));
  await assert.rejects(h.service.save(h.body()), status(409));
  assert.equal(existsSync(h.configFile), false);
  assert.equal(existsSync(h.env), false);
});

test('HTTP server routes enforce token, exact Origin, schema, content type and byte limit', async (t) => {
  const h = fixture(t);
  let calls = 0;
  const app = await startWebApp(h.root, { servers: { configFile: h.configFile, probe: async () => { calls++; return identity; } } });
  t.after(() => app.close());
  const url = new URL(app.url), base = url.origin;
  const auth = { authorization: `Bearer ${url.hash.slice(1)}` };
  const headers = { ...auth, origin: base, 'content-type': 'application/json' };
  assert.equal((await fetch(base + '/api/servers')).status, 401);
  const listing = await (await fetch(base + '/api/servers', { headers: auth })).json();
  assert.deepEqual(listing.servers, []);
  const body = JSON.stringify(h.body({ revision: listing.revision }));
  for (const [sentHeaders, expected] of [[{}, 401], [auth, 403], [{ ...headers, origin: 'null' }, 403], [{ ...headers, 'content-type': 'text/plain' }, 415]] as const) {
    assert.equal((await fetch(base + '/api/servers/save', { method: 'POST', headers: sentHeaders, body })).status, expected);
  }
  for (const [path, payload, expected] of [['save?extra=1', body, 400], ['save', '{bad', 400], ['save', ' '.repeat(17000), 413], ['test', '{"command":"shell"}', 409]] as const) {
    assert.equal((await fetch(base + '/api/servers/' + path, { method: 'POST', headers, body: payload })).status, expected);
  }
  assert.equal(calls, 0);
  const tested = await fetch(base + '/api/servers/test', { method: 'POST', headers, body });
  assert.equal(tested.status, 200);
  assert.equal(existsSync(h.configFile), false);
  const saved = await fetch(base + '/api/servers/save', { method: 'POST', headers, body });
  assert.equal(saved.status, 200);
  assert.ok(!(await saved.text()).includes(secret));
  assert.equal(calls, 2);
  const stale = await fetch(base + '/api/servers/save', { method: 'POST', headers, body });
  assert.equal(stale.status, 409);
  const listed = await (await fetch(base + '/api/servers', { headers: auth })).text();
  assert.ok(!listed.includes(secret));
  assert.ok(!listed.includes(h.root));
});

test('shared testServer forwards cancellation through login, ping and user discovery', async (t) => {
  const original = globalThis.fetch, seen: AbortSignal[] = [];
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (_input, init) => {
    seen.push(init?.signal as AbortSignal);
    if (seen.length === 1) return new Response('', { headers: { 'set-cookie': 'synthetic-cookie=session' } });
    if (seen.length === 2) return new Response('pong');
    return Response.json({ content: { tenantId: 7, userCode: 'synthetic-user' } });
  };
  const signal = AbortSignal.timeout(1000);
  const server: Server = { host: 'example.invalid', port: 443, ssl: true, username: 'tester', companyId: 7, userCode: 'synthetic-user', passwordEnv: 'TEST_WEB_FAKE' };
  await testServer(server, secret, signal);
  assert.deepEqual(seen, [signal, signal, signal]);
});
