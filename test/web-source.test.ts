import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';

async function fixture(t: test.TestContext, backup = true) {
  const home = mkdtempSync(join(tmpdir(), 'web-source-'));
  const root = join(home, 'project');
  mkdirSync(join(root, 'datasets'), { recursive: true });
  const file = join(root, 'datasets/ds.js');
  writeFileSync(file, 'const old = true;\r\n');
  const backupDirectory = join(home, 'backups');
  if (!backup) writeFileSync(backupDirectory, 'not a directory');
  const app = await startWebApp(root, { sourceBackupDirectory: backupDirectory });
  const url = new URL(app.url);
  const headers: Record<string, string> = { authorization: `Bearer ${url.hash.slice(1)}`, origin: url.origin, 'content-type': 'application/json' };
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const context = await (await fetch(url.origin + '/api/context', { headers })).json() as { revision: string };
  return { home, root, file, backupDirectory, origin: url.origin, headers, context, app };
}

function save(h: Awaited<ReturnType<typeof fixture>>, body: unknown, headers = h.headers) {
  return fetch(h.origin + '/api/source/save', { method: 'POST', headers: { ...headers, 'x-fluigctl-context': headers['x-fluigctl-context'] ?? h.context.revision }, body: JSON.stringify(body) });
}

test('source save replaces exact UTF-8 text and keeps a private backup of the previous bytes', async (t) => {
  const h = await fixture(t);
  const opened = await (await fetch(h.origin + '/api/file?path=datasets/ds.js', { headers: h.headers })).json() as { revision: string };
  const content = 'const next = true;\r\n';
  const response = await save(h, { path: 'datasets/ds.js', content, revision: opened.revision });
  assert.equal(response.status, 200, await response.clone().text());
  const result = await response.json() as { path: string; size: number; revision: string };
  assert.equal(result.path, 'datasets/ds.js');
  assert.equal(result.size, Buffer.byteLength(content));
  assert.equal(result.revision, createHash('sha256').update(content).digest('hex'));
  assert.equal(readFileSync(h.file, 'utf8'), content);
  const backups = readdirSync(h.backupDirectory);
  assert.equal(backups.length, 1);
  const backup = JSON.parse(readFileSync(join(h.backupDirectory, backups[0]!), 'utf8')) as { path: string; revision: string; content: string };
  assert.equal(backup.path, 'datasets/ds.js');
  assert.equal(backup.revision, opened.revision);
  assert.equal(backup.content, 'const old = true;\r\n');
});

test('source save rejects stale revisions, unsafe paths and invalid content without writing', async (t) => {
  const h = await fixture(t);
  const opened = await (await fetch(h.origin + '/api/file?path=datasets/ds.js', { headers: h.headers })).json() as { revision: string };
  writeFileSync(h.file, 'external change\n');
  assert.equal((await save(h, { path: 'datasets/ds.js', content: 'mine\n', revision: opened.revision })).status, 409);
  assert.equal(readFileSync(h.file, 'utf8'), 'external change\n');
  assert.equal((await save(h, { path: 'flow.process', content: '<x/>', revision: opened.revision })).status, 400);
  assert.equal((await save(h, { path: '../outside.js', content: 'x', revision: opened.revision })).status, 403);
  assert.equal((await save(h, { path: 'datasets/ds.js', content: 'bad\0byte', revision: opened.revision })).status, 422);
  assert.equal((await save(h, { path: 'datasets/ds.js', content: 'x'.repeat(512 * 1024 + 1), revision: opened.revision })).status, 422);
  symlinkSync(join(h.root, 'datasets/ds.js'), join(h.root, 'datasets/link.js'));
  assert.equal((await save(h, { path: 'datasets/link.js', content: 'x', revision: opened.revision })).status, 403);
  linkSync(join(h.root, 'datasets/ds.js'), join(h.root, 'datasets/hard.js'));
  assert.equal((await save(h, { path: 'datasets/hard.js', content: 'x', revision: opened.revision })).status, 403);
});

test('source save requires authentication, the page origin and a current context revision', async (t) => {
  const h = await fixture(t);
  const opened = await (await fetch(h.origin + '/api/file?path=datasets/ds.js', { headers: h.headers })).json() as { revision: string };
  const body = { path: 'datasets/ds.js', content: 'x\n', revision: opened.revision };
  assert.equal((await fetch(h.origin + '/api/source/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status, 401);
  assert.equal((await save(h, body, { ...h.headers, origin: 'https://evil.invalid' })).status, 403);
  assert.equal((await save(h, body, { ...h.headers, 'x-fluigctl-context': 'stale' })).status, 409);
  assert.equal((await save(h, body, { ...h.headers, 'x-fluigctl-context': '' })).status, 409);
  assert.equal(readFileSync(h.file, 'utf8'), 'const old = true;\r\n');
});

test('source save aborts before replacing when the private backup cannot be written', async (t) => {
  const h = await fixture(t, false);
  const opened = await (await fetch(h.origin + '/api/file?path=datasets/ds.js', { headers: h.headers })).json() as { revision: string };
  assert.equal((await save(h, { path: 'datasets/ds.js', content: 'x\n', revision: opened.revision })).status, 500);
  assert.equal(readFileSync(h.file, 'utf8'), 'const old = true;\r\n');
});
