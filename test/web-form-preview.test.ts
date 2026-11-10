import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startPreviewCore } from '../src/form/preview-core.js';
import { startWebApp } from '../src/web/server.js';

const FORM = '<html><head></head><body><form><input name="campo"></form></body></html>';

async function fixture(t: test.TestContext, withCache = true) {
  const home = mkdtempSync(join(tmpdir(), 'web-form-preview-'));
  const root = join(home, 'project');
  mkdirSync(join(root, 'forms/formTeste'), { recursive: true });
  writeFileSync(join(root, 'forms/formTeste/formTeste.html'), FORM);
  writeFileSync(join(home, 'fora.html'), FORM);
  symlinkSync(join(home, 'fora.html'), join(root, 'forms/formTeste/escapa.html'));
  const cacheDir = join(home, 'cache');
  mkdirSync(cacheDir);
  if (withCache) writeFileSync(join(cacheDir, 'manifesto.json'), JSON.stringify({ versao: 1, origem: 'http://x', criadoEm: new Date().toISOString(), arquivos: {}, fontes: {}, ignorados: [] }));
  const started: { html: string; embedder?: string; closed: boolean }[] = [];
  const start = (async (html: string, options: { embedder?: string } = {}) => {
    const entry = { html, ...(options.embedder ? { embedder: options.embedder } : {}), closed: false };
    started.push(entry);
    return { url: `http://127.0.0.1:1/control/${'a'.repeat(64)}`, token: 'a'.repeat(64), port: 1, recarregar() {}, async close() { entry.closed = true; } };
  }) as unknown as typeof startPreviewCore;
  const app = await startWebApp(root, { formPreview: { cacheDir, start } });
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const url = new URL(app.url);
  const headers: Record<string, string> = { authorization: `Bearer ${url.hash.slice(1)}`, origin: url.origin, 'content-type': 'application/json' };
  const context = await (await fetch(url.origin + '/api/context', { headers })).json() as { revision: string };
  const post = (path: string, body: unknown, extra: Record<string, string> = {}) => fetch(url.origin + path, { method: 'POST', headers: { ...headers, 'x-fluigctl-context': context.revision, ...extra }, body: JSON.stringify(body) });
  return { app, origin: url.origin, started, post };
}

test('a interface abre o preview do HTML do formulário, embutível só pela própria origem', async (t) => {
  const h = await fixture(t);
  const response = await h.post('/api/forms/preview', { path: 'forms/formTeste/formTeste.html' });
  assert.equal(response.status, 200, await response.clone().text());
  const body = await response.json() as { url: string; path: string; datasets: boolean };
  assert.match(body.url, /^http:\/\/127\.0\.0\.1:\d+\/control\/[a-f0-9]{64}$/);
  assert.equal(body.datasets, false, 'sem Conexão Fluig não há datasets');
  assert.equal(h.started.length, 1);
  assert.match(h.started[0]!.html, /forms\/formTeste\/formTeste\.html$/);
  assert.equal(h.started[0]!.embedder, h.origin);

  await h.post('/api/forms/preview', { path: 'forms/formTeste/formTeste.html' });
  assert.equal(h.started[0]!.closed, true, 'abrir outro fecha o anterior');
  assert.equal((await h.post('/api/forms/preview/close', {})).status, 200);
  assert.equal(h.started[1]!.closed, true);
});

test('a interface recusa caminho fora de forms/, link para fora do projeto, origem estranha e cache ausente', async (t) => {
  const h = await fixture(t);
  for (const path of ['datasets/x.html', 'forms/formTeste/../../x.html', 'forms/formTeste']) assert.equal((await h.post('/api/forms/preview', { path })).status, 400, path);
  assert.equal((await h.post('/api/forms/preview', { path: 'forms/formTeste/escapa.html' })).status, 403);
  assert.equal((await h.post('/api/forms/preview', { path: 'forms/formTeste/formTeste.html' }, { origin: 'http://evil.example' })).status, 403);
  assert.equal(h.started.length, 0);
  const semCache = await fixture(t, false);
  const response = await semCache.post('/api/forms/preview', { path: 'forms/formTeste/formTeste.html' });
  assert.equal(response.status, 409);
  assert.match((await response.json() as { error: string }).error, /form bootstrap/);
});

test('o frame do preview só aceita como ancestral a própria origem e a do embutidor', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'preview-embed-'));
  writeFileSync(join(dir, `${dir.split('/').pop()}.html`), FORM);
  await assert.rejects(startPreviewCore(dir, { watch: false, embedder: 'http://evil.example' }), /incorporação/);
  const core = await startPreviewCore(dir, { watch: false, embedder: 'http://127.0.0.1:4242' });
  try {
    const control = await (await fetch(core.url)).text();
    const frame = await fetch(`http://127.0.0.1:${core.port}/frame?n=${/n=([a-f0-9]+)/.exec(control)![1]}`);
    assert.match(frame.headers.get('content-security-policy') ?? '', /frame-ancestors 'self' http:\/\/127\.0\.0\.1:4242;/);
  } finally { await core.close(); rmSync(dir, { recursive: true, force: true }); }
});
