import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';

async function fixture(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'web-folders-'));
  const root = join(home, 'project');
  mkdirSync(join(root, 'a-dir', 'nested'), { recursive: true });
  mkdirSync(join(root, 'B-dir'));
  mkdirSync(join(root, '.hidden'));
  writeFileSync(join(root, 'file.txt'), 'synthetic-secret');
  symlinkSync(join(root, 'a-dir'), join(root, 'link-dir'));
  const app = await startWebApp(root);
  const url = new URL(app.url);
  const headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  return { home, root: realpathSync(root), origin: url.origin, headers };
}

test('folder browser lists only visible subdirectories and supports navigation metadata', async (t) => {
  const h = await fixture(t);
  const response = await fetch(h.origin + '/api/folders?path=' + encodeURIComponent(h.root), { headers: h.headers });
  assert.equal(response.status, 200);
  const listing = await response.json() as { path: string; parent: string; home: string; entries: { name: string; path: string }[]; truncated: boolean };
  assert.equal(listing.path, h.root);
  assert.equal(listing.parent, dirname(h.root));
  assert.equal(typeof listing.home, 'string');
  assert.equal(listing.truncated, false);
  assert.deepEqual(listing.entries.map((entry) => entry.name).sort(), ['B-dir', 'a-dir'].sort());
  assert.ok(listing.entries.every((entry) => entry.path === join(h.root, entry.name)));
  assert.ok(!listing.entries.some((entry) => ['file.txt', '.hidden', 'link-dir'].includes(entry.name)));

  const nested = await fetch(h.origin + '/api/folders?path=' + encodeURIComponent(join(h.root, 'a-dir')), { headers: h.headers });
  assert.equal(nested.status, 200);
  assert.deepEqual((await nested.json() as { entries: { name: string }[] }).entries.map((entry) => entry.name), ['nested']);

  const home = await fetch(h.origin + '/api/folders', { headers: h.headers });
  assert.equal(home.status, 200);
  assert.equal((await home.json() as { path: string }).path, listing.home);
});

test('folder browser requires authentication and rejects files, relative paths and extra parameters', async (t) => {
  const h = await fixture(t);
  assert.equal((await fetch(h.origin + '/api/folders?path=' + encodeURIComponent(h.root))).status, 401);
  for (const path of [join(h.root, 'file.txt'), 'relative/path', '']) {
    const response = await fetch(h.origin + '/api/folders?path=' + encodeURIComponent(path), { headers: h.headers });
    assert.equal(response.status, path === '' ? 200 : 400, path);
  }
  assert.equal((await fetch(h.origin + '/api/folders?path=' + encodeURIComponent(h.root) + '&extra=1', { headers: h.headers })).status, 400);
});

test('folder browser truncates a directory with more subfolders than the limit', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'web-folders-limit-'));
  const root = join(home, 'project');
  mkdirSync(root);
  for (let index = 0; index <= 500; index++) mkdirSync(join(root, `dir-${index}`));
  const app = await startWebApp(root);
  const url = new URL(app.url);
  const headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const response = await fetch(url.origin + '/api/folders?path=' + encodeURIComponent(realpathSync(root)), { headers });
  assert.equal(response.status, 200);
  const listing = await response.json() as { entries: unknown[]; truncated: boolean };
  assert.equal(listing.entries.length, 500);
  assert.equal(listing.truncated, true);
});
