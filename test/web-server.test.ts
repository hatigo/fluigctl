import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';

async function fixture(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'web-server-'));
  const root = join(home, 'project');
  mkdirSync(root);
  writeFileSync(join(root, 'hello.js'), 'console.log("olá");');
  const app = await startWebApp(root, { servers: { configFile: join(home, 'config', 'servers.json') } });
  const url = new URL(app.url);
  const headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  return { app, root, home, origin: url.origin, headers };
}

test('HTTP serves packaged shell/assets and authenticated project capability metadata', async (t) => {
  const h = await fixture(t);
  assert.equal(new URL(h.app.url).hostname, '127.0.0.1');
  assert.match(new URL(h.app.url).hash, /^#[a-f0-9]{64}$/);
  for (const [path, type] of [['/', 'text/html'], ['/app.js', 'text/javascript'], ['/app.css', 'text/css']]) {
    const response = await fetch(h.origin + path);
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('content-type')?.startsWith(type!));
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.match(response.headers.get('content-security-policy')!, /default-src 'none'.*frame-ancestors 'none'/);
    assert.ok(!(await response.text()).includes(new URL(h.app.url).hash.slice(1)));
  }
  const project = await (await fetch(h.origin + '/api/project', { headers: h.headers })).json();
  assert.equal(project.name, 'project');
  assert.equal(project.readOnly, false);
  assert.equal(project.codeReadOnly, true);
  assert.equal(project.diagramEditing, true);
  assert.ok(!JSON.stringify(project).includes(h.home));
  const listing = await (await fetch(h.origin + '/api/tree', { headers: h.headers })).json();
  assert.equal(listing.entries[0].path, 'hello.js');
  const file = await (await fetch(h.origin + '/api/file?path=hello.js', { headers: h.headers })).json();
  assert.equal(file.content, 'console.log("olá");');
});

test('packaged review uses an accessible app modal and no native alert/confirm calls', async (t) => {
  const h = await fixture(t);
  const shell = await (await fetch(h.origin + '/')).text();
  const script = await (await fetch(h.origin + '/app.js')).text();
  assert.match(shell, /<dialog[^>]*id="confirmation-dialog"[^>]*aria-labelledby="confirmation-title"[^>]*aria-describedby="confirmation-message"/);
  assert.match(shell, /id="confirmation-cancel"[^>]*autofocus/);
  assert.equal((shell.match(/id="dataset-review"/g) || []).length, 1);
  assert.equal((shell.match(/id="code-diff"/g) || []).length, 1);
  assert.doesNotMatch(script, /\b(?:alert|confirm)\s*\(/);
  assert.match(script, /beforeunload/); // Keep the browser's exit protection.
});

test('API requires the current session bearer; URL tokens and other sessions are not accepted', async (t) => {
  const h = await fixture(t);
  const other = await fixture(t);
  for (const headers of [{}, { authorization: 'Bearer wrong' }, other.headers]) {
    assert.equal((await fetch(h.origin + '/api/project', { headers })).status, 401);
  }
  assert.equal((await fetch(h.origin + `/api/project?token=${new URL(h.app.url).hash.slice(1)}`)).status, 401);
});

test('origin and Fetch Metadata checks reject foreign and null origins, even with a valid token', async (t) => {
  const h = await fixture(t);
  for (const headers of [
    { ...h.headers, origin: 'https://attacker.invalid' },
    { ...h.headers, origin: 'null' },
    { ...h.headers, origin: h.origin, 'sec-fetch-site': 'cross-site' },
    { ...h.headers, 'sec-fetch-site': 'same-site' },
  ]) {
    const response = await fetch(h.origin + '/api/project', { headers });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
  }
  assert.equal((await fetch(h.origin + '/api/project', { headers: { ...h.headers, origin: h.origin, 'sec-fetch-site': 'same-origin' } })).status, 200);
});

test('Host validation rejects DNS rebinding and alternate loopback hostnames', async (t) => {
  const h = await fixture(t);
  for (const host of ['attacker.invalid', `localhost:${new URL(h.origin).port}`, '127.0.0.1']) {
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(h.origin + '/api/project', { headers: { ...h.headers, host } }, (res) => { res.resume(); resolve(res.statusCode!); });
      req.on('error', reject);
      req.end();
    });
    assert.equal(status, 403);
  }
});

test('no generic mutation, publication, import or arbitrary command routes exist', async (t) => {
  const h = await fixture(t);
  const before = readFileSync(join(h.root, 'hello.js'));
  for (const path of ['/api/file?path=hello.js', '/api/servers', '/api/push', '/api/pull', '/api/exec']) {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      assert.equal((await fetch(h.origin + path, { method, headers: h.headers })).status, 405);
    }
  }
  assert.deepEqual(readFileSync(join(h.root, 'hello.js')), before);
});

test('schemas reject duplicate/unknown parameters; raw project files are never static assets', async (t) => {
  const h = await fixture(t);
  for (const path of ['/api/tree?path=&extra=1', '/api/file?path=hello.js&path=hello.js', '/api/project?extra=1', '/app.js?extra=1']) {
    assert.equal((await fetch(h.origin + path, { headers: h.headers })).status, 400);
  }
  for (const path of ['/hello.js', '/assets/hello.js', '/api/push', '/api/pull']) {
    assert.equal((await fetch(h.origin + path, { headers: h.headers })).status, 404);
  }
});

test('path attacks, credentials, escaping symlinks and missing files produce safe errors', async (t) => {
  const h = await fixture(t);
  writeFileSync(join(h.home, 'outside.js'), 'synthetic-secret');
  writeFileSync(join(h.root, '.env'), 'synthetic-secret');
  symlinkSync(h.home, join(h.root, 'escape'));
  for (const path of ['../outside.js', h.home + '/outside.js', '.env', 'escape/outside.js', 'a\\b']) {
    const response = await fetch(h.origin + '/api/file?path=' + encodeURIComponent(path), { headers: h.headers });
    assert.equal(response.status, 403);
    const body = await response.text();
    assert.ok(!body.includes(h.home));
    assert.ok(!body.includes('synthetic-secret'));
  }
  const missing = await fetch(h.origin + '/api/file?path=missing.js', { headers: h.headers });
  assert.equal(missing.status, 404);
  assert.ok(!(await missing.text()).includes(h.root));
});

test('authored HTML and hostile file names are returned as JSON data, never HTML', async (t) => {
  const h = await fixture(t);
  const source = '<script>window.pwned=true</script><img src=x onerror=alert(1)>';
  writeFileSync(join(h.root, 'malicious.html'), source);
  writeFileSync(join(h.root, '<img onerror=alert(1)>.js'), '');
  const response = await fetch(h.origin + '/api/file?path=malicious.html', { headers: h.headers });
  assert.match(response.headers.get('content-type')!, /^application\/json/);
  assert.equal((await response.json()).content, source);
  assert.equal((await fetch(h.origin + '/malicious.html', { headers: h.headers })).status, 404);
});

test('session shutdown is idempotent and closes the actual listener', async (t) => {
  const h = await fixture(t);
  await Promise.all([h.app.close(), h.app.close()]);
  await assert.rejects(fetch(h.origin + '/api/project', { headers: h.headers, signal: AbortSignal.timeout(1000) }));
});
