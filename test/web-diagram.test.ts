import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PROJECT_LIMITS } from '../src/web/project.js';
import { startWebApp } from '../src/web/server.js';

const fixturePath = fileURLToPath(new URL('./fixtures/diagrams/processoTeste.process', import.meta.url));

async function open(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'web-diagram-'));
  copyFileSync(fixturePath, join(root, 'flow.process'));
  const app = await startWebApp(root);
  const url = new URL(app.url);
  const headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  return { root, app, origin: url.origin, headers };
}

test('web diagram endpoint renders a real process without rewriting source or starting an editor', async (t) => {
  const h = await open(t);
  const before = readFileSync(join(h.root, 'flow.process'));
  const response = await fetch(h.origin + '/api/diagram?path=flow.process', { headers: h.headers });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type')!, /^application\/json/);
  const diagram = await response.json();
  assert.equal(diagram.kind, 'diagram');
  assert.match(diagram.svg, /<svg\b/);
  assert.match(diagram.svg, /<g sequence=/);
  assert.ok(diagram.width > 0 && diagram.height > 0);
  assert.equal(diagram.revision, createHash('sha256').update(before).digest('hex'));
  assert.ok(!('content' in diagram), 'diagram response does not fall back to raw XML');
  assert.deepEqual(readFileSync(join(h.root, 'flow.process')), before);
  assert.match(response.headers.get('content-security-policy')!, /img-src blob:/);
  assert.equal((await fetch(h.origin + '/api/diagram?path=flow.process', { method: 'POST', headers: h.headers })).status, 405);
  for (const path of ['/api/edit', '/api/diagram/edit', '/api/diagram/move']) {
    assert.equal((await fetch(h.origin + path, { headers: h.headers })).status, 404);
  }
});

test('diagram endpoint preserves authentication, origin, schema and project path restrictions', async (t) => {
  const h = await open(t);
  assert.equal((await fetch(h.origin + '/api/diagram?path=flow.process')).status, 401);
  assert.equal((await fetch(h.origin + '/api/diagram?path=flow.process', { headers: { ...h.headers, origin: 'https://evil.invalid' } })).status, 403);
  assert.equal((await fetch(h.origin + '/api/diagram?path=flow.process&extra=1', { headers: h.headers })).status, 400);
  assert.equal((await fetch(h.origin + '/api/diagram?path=../flow.process', { headers: h.headers })).status, 403);
  mkdirSync(join(h.root, '.private'));
  copyFileSync(fixturePath, join(h.root, '.private', 'flow.process'));
  symlinkSync(join(h.root, 'flow.process'), join(h.root, 'alias.process'));
  for (const path of ['.private/flow.process', 'alias.process']) {
    assert.equal((await fetch(h.origin + '/api/diagram?path=' + encodeURIComponent(path), { headers: h.headers })).status, 403);
  }
});

test('a diagram above the code read limit but within the diagram limit still renders', async (t) => {
  const h = await open(t);
  const original = readFileSync(fixturePath, 'utf8');
  const padded = original.replace('</xmi:XMI>', `<!--${'x'.repeat(PROJECT_LIMITS.fileBytes)}-->\n</xmi:XMI>`);
  assert.ok(Buffer.byteLength(padded) > PROJECT_LIMITS.fileBytes);
  assert.ok(Buffer.byteLength(padded) < PROJECT_LIMITS.diagramBytes);
  writeFileSync(join(h.root, 'large-valid.process'), padded);
  const response = await fetch(h.origin + '/api/diagram?path=large-valid.process', { headers: h.headers });
  assert.equal(response.status, 200);
  const diagram = await response.json();
  assert.equal(diagram.kind, 'diagram');
  assert.match(diagram.svg, /<svg\b/);
  assert.ok(diagram.size > PROJECT_LIMITS.fileBytes);
});

test('invalid, empty, oversized and non-diagram files have explicit safe errors, no raw XML fallback', async (t) => {
  const h = await open(t);
  for (const [path, source, status] of [
    ['invalid.process', '<secret>synthetic-secret</secret>', 422],
    ['empty.process', '<xmi:XMI/>', 422],
    ['orphan.process', '<xmi:XMI><pi:Diagram><children><graphicsAlgorithm width="100" height="100"/><link businessObjects="missing"/></children></pi:Diagram></xmi:XMI>', 422],
    ['unsupported.process', '<xmi:XMI><bpmn2:Unknown id="unknown"/><pi:Diagram><children><graphicsAlgorithm width="100" height="100"/><link businessObjects="unknown"/></children></pi:Diagram></xmi:XMI>', 422],
    ['entity.process', '<!DOCTYPE x [<!ENTITY a SYSTEM "file:///etc/passwd">]><xmi:XMI/>', 422],
    ['large.process', 'x'.repeat(PROJECT_LIMITS.diagramBytes + 1), 422],
    ['source.js', 'synthetic-secret', 400],
  ] as const) {
    writeFileSync(join(h.root, path), source);
    const response = await fetch(h.origin + '/api/diagram?path=' + path, { headers: h.headers });
    assert.equal(response.status, status, path);
    const body = await response.text();
    assert.ok(!body.includes('synthetic-secret'));
    assert.ok(!body.includes(h.root));
    assert.ok(!body.includes('<secret>'));
  }
});

test('diagram labels are escaped and non-finite geometry is refused', async (t) => {
  const h = await open(t);
  const original = readFileSync(fixturePath, 'utf8');
  const hostile = original.replace(/name="[^"]*"/g, 'name="&lt;script&gt;window.pwned=true&lt;/script&gt;"');
  writeFileSync(join(h.root, 'hostile.process'), hostile);
  const response = await fetch(h.origin + '/api/diagram?path=hostile.process', { headers: h.headers });
  assert.equal(response.status, 200);
  const svg = (await response.json()).svg;
  assert.ok(!svg.includes('<script>'));
  assert.ok(svg.includes('&lt;script&gt;'));
  writeFileSync(join(h.root, 'invalid.process'), original.replace(/width="[^"]*"/g, 'width="Infinity"'));
  assert.equal((await fetch(h.origin + '/api/diagram?path=invalid.process', { headers: h.headers })).status, 422);
});
