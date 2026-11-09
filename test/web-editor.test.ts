import assert from 'node:assert/strict';
import { createHook } from 'node:async_hooks';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { aplicarEdicao, desfazerUltimaEdicao, hash, trocarNomeNoXml } from '../src/diagram/edit.js';
import { servirDiagrama } from '../src/diagram/viewer.js';
import { lerDiagrama } from '../src/push/diagram/modelo.js';
import { PROJECT_LIMITS } from '../src/web/project.js';
import { startWebApp } from '../src/web/server.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/diagrams/processoTeste.process', import.meta.url));

async function fixture(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'web-editor-'));
  const root = join(home, 'project');
  const file = join(root, 'workflow/diagrams/flow.process');
  mkdirSync(dirname(file), { recursive: true });
  mkdirSync(join(root, 'workflow/scripts'));
  copyFileSync(FIXTURE, file);
  copyFileSync(FIXTURE, join(dirname(file), 'other.process'));
  const app = await startWebApp(root, { diagramStateDirectory: join(home, 'state') });
  const url = new URL(app.url);
  const headers = { authorization: `Bearer ${url.hash.slice(1)}`, origin: url.origin };
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  return { app, home, root, file, origin: url.origin, headers };
}

async function open(h: Awaited<ReturnType<typeof fixture>>, path = 'workflow/diagrams/flow.process') {
  const response = await fetch(h.origin + '/api/diagram/open?path=' + encodeURIComponent(path), { method: 'POST', headers: h.headers });
  assert.equal(response.status, 200, await response.clone().text());
  return await response.json() as { session: string; url: string };
}

async function post(url: string, route: string, body: unknown) {
  const response = await fetch(url + route, { method: 'POST', headers: { origin: new URL(url).origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}

const taskName = (file: string) => lerDiagrama(readFileSync(file, 'utf8')).objetos.find((o) => o.attrs.id === 'task5')?.attrs.name;

test('web embeds the actual diagram editor on a separate origin with the parent narrowly authorized', async (t) => {
  const h = await fixture(t);
  const editor = await open(h);
  assert.notEqual(new URL(editor.url).origin, h.origin);
  assert.match(editor.session, /^[a-f0-9]{32}$/);
  const page = await fetch(editor.url);
  assert.ok(page.headers.get('content-security-policy')?.endsWith(`frame-ancestors ${h.origin}`));
  const html = await page.text();
  for (const feature of ['id="edit-toggle"', 'id="undo"', 'id="redo"', 'id="add-menu"', 'id="canvas"', 'id="inspector"']) assert.ok(html.includes(feature), feature);
  const shell = await fetch(h.origin);
  assert.match(shell.headers.get('content-security-policy')!, /frame-src http:\/\/127\.0\.0\.1:\*/);
  assert.ok((await shell.text()).includes('sandbox="allow-scripts allow-same-origin allow-forms"'));
  assert.equal((await fetch(h.origin + '/api/file?path=workflow/diagrams/flow.process', { method: 'PUT', headers: h.headers })).status, 405);
});

test('editing uses existing rename, move, undo/redo and external-change conflict safeguards', async (t) => {
  const h = await fixture(t);
  const { url } = await open(h);
  assert.equal((await post(url, 'rename', { id: 'task5', nomeOriginal: 'Preencher > revisar', nomeNovo: 'Renomeado pela interface' })).status, 200);
  assert.equal(taskName(h.file), 'Renomeado pela interface');
  const beforeMove = readFileSync(h.file, 'utf8');
  const moved = await post(url, 'move', { id: 'task5', dx: 10, dy: 0, hash: hash(beforeMove) });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.notEqual(readFileSync(h.file, 'utf8'), beforeMove);
  assert.equal((await post(url, 'undo', {})).status, 200);
  assert.equal(readFileSync(h.file, 'utf8'), beforeMove);
  assert.equal((await post(url, 'undo', {})).status, 200);
  assert.equal(taskName(h.file), 'Preencher > revisar');
  assert.equal((await post(url, 'redo', {})).status, 200);
  assert.equal(taskName(h.file), 'Renomeado pela interface');
  const changed = readFileSync(h.file, 'utf8').replaceAll('Renomeado pela interface', 'Nome externo');
  writeFileSync(h.file, changed);
  assert.equal(taskName(h.file), 'Nome externo');
  const conflict = await post(url, 'rename', { id: 'task5', nomeOriginal: 'Renomeado pela interface', nomeNovo: 'Não sobrescrever' });
  assert.equal(conflict.status, 409);
  assert.equal(taskName(h.file), 'Nome externo');
  assert.equal((await post(url, 'move', { id: 'task5', dx: 10, dy: 0, hash: hash(beforeMove) })).status, 409);
});

test('a large Studio process opens and edits within the diagram limit', async (t) => {
  const h = await fixture(t);
  const source = readFileSync(FIXTURE, 'utf8').replace('</xmi:XMI>', `<!--${'x'.repeat(PROJECT_LIMITS.fileBytes)}-->\n</xmi:XMI>`);
  assert.ok(Buffer.byteLength(source) > PROJECT_LIMITS.fileBytes);
  const path = join(h.root, 'workflow/diagrams/large.process');
  writeFileSync(path, source);
  const editor = await open(h, 'workflow/diagrams/large.process');
  assert.match(editor.session, /^[a-f0-9]{32}$/);
  const state = await (await fetch(editor.url + 'state')).json() as { svg: string };
  assert.match(state.svg, /<svg\b/);
  assert.equal((await post(editor.url, 'rename', { id: 'task5', nomeOriginal: 'Preencher > revisar', nomeNovo: 'Grande renomeado' })).status, 200);
  assert.equal(taskName(path), 'Grande renomeado');
  assert.ok(Buffer.byteLength(readFileSync(path)) > PROJECT_LIMITS.fileBytes);
  assert.equal((await fetch(h.origin + '/api/diagram/close?session=' + editor.session, { method: 'POST', headers: h.headers })).status, 200);
});

test('session open/close require web token, exact Origin and empty body', async (t) => {
  const h = await fixture(t);
  const endpoint = h.origin + '/api/diagram/open?path=workflow/diagrams/flow.process';
  assert.equal((await fetch(endpoint, { method: 'POST' })).status, 401);
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { authorization: h.headers.authorization } })).status, 403);
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { ...h.headers, origin: 'null' } })).status, 403);
  assert.equal((await fetch(endpoint, { method: 'POST', headers: h.headers, body: 'unexpected' })).status, 400);
  assert.equal((await fetch(endpoint + '&extra=1', { method: 'POST', headers: h.headers })).status, 400);
  const editor = await open(h);
  assert.equal((await fetch(h.origin + '/api/diagram/close?session=' + editor.session, { method: 'POST', headers: { origin: h.origin } })).status, 401);
  assert.equal((await fetch(h.origin + '/api/diagram/close?session=' + editor.session, { method: 'POST', headers: { authorization: h.headers.authorization } })).status, 403);
  const { url } = editor;
  assert.equal((await fetch(url + 'rename', { method: 'POST', headers: { origin: h.origin, 'content-type': 'application/json' }, body: JSON.stringify({ id: 'task5', nomeOriginal: 'Preencher > revisar', nomeNovo: 'Blocked' }) })).status, 403);
});

test('opening another file revokes the old editor; stale close cannot shut down its replacement', async (t) => {
  const h = await fixture(t);
  const first = await open(h);
  const second = await open(h, 'workflow/diagrams/other.process');
  await assert.rejects(fetch(first.url, { signal: AbortSignal.timeout(1000) }));
  const close = await fetch(h.origin + '/api/diagram/close?session=' + first.session, { method: 'POST', headers: h.headers });
  assert.equal(close.status, 200);
  assert.equal((await fetch(second.url + 'state')).status, 200);
  await fetch(h.origin + '/api/diagram/close?session=' + second.session, { method: 'POST', headers: h.headers });
  await assert.rejects(fetch(second.url, { signal: AbortSignal.timeout(1000) }));
});

test('shutdown closes embedded servers and prevents further editor requests', async (t) => {
  const h = await fixture(t);
  const editor = await open(h);
  await h.app.close();
  await assert.rejects(fetch(editor.url + 'state', { signal: AbortSignal.timeout(1000) }));
});

test('diagram and script symlinks are blocked both before opening and after the editor was opened', async (t) => {
  const h = await fixture(t);
  const outside = join(h.home, 'outside.process');
  copyFileSync(FIXTURE, outside);
  const original = readFileSync(outside, 'utf8');
  symlinkSync(outside, join(dirname(h.file), 'link.process'));
  assert.equal((await fetch(h.origin + '/api/diagram/open?path=workflow/diagrams/link.process', { method: 'POST', headers: h.headers })).status, 403);
  const editor = await open(h);
  rmSync(h.file);
  symlinkSync(outside, h.file);
  assert.equal((await fetch(editor.url + 'state')).status, 403);
  assert.equal((await post(editor.url, 'rename', { id: 'task5', nomeOriginal: 'Preencher > revisar', nomeNovo: 'Escape' })).status, 403);
  assert.equal(readFileSync(outside, 'utf8'), original);
  rmSync(h.file);
  copyFileSync(FIXTURE, h.file);
  symlinkSync(outside, join(h.root, 'workflow/scripts', 'escape.js'));
  assert.equal((await fetch(editor.url + 'state')).status, 403);
  assert.equal(readFileSync(outside, 'utf8'), original);
});

test('access is rechecked after an asynchronous request body, before mutation', async (t) => {
  const h = await fixture(t);
  const editor = await open(h);
  const source = readFileSync(h.file, 'utf8');
  const outside = join(h.home, 'outside.process');
  writeFileSync(outside, source);
  const body = JSON.stringify({ id: 'task5', nomeOriginal: 'Preencher > revisar', nomeNovo: 'Late escape' });
  const response = new Promise<number>((resolve, reject) => {
    const req = request(editor.url + 'rename', { method: 'POST', headers: { origin: new URL(editor.url).origin, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), expect: '100-continue' } }, (res) => { res.resume(); resolve(res.statusCode!); });
    req.on('error', reject);
    req.once('continue', () => {
      // The server accepted the headers and entered its body-reading handler.
      req.write(body.slice(0, -1));
      void fetch(editor.url + 'state').then(() => {
        rmSync(h.file);
        symlinkSync(outside, h.file);
        req.end(body.slice(-1));
      }).catch(reject);
    });
    req.flushHeaders();
  });
  assert.equal(await response, 400);
  assert.equal(readFileSync(outside, 'utf8'), source);
});

test('generated service scripts and undo/redo stay under the chosen project', async (t) => {
  const h = await fixture(t);
  const { url } = await open(h);
  const result = await post(url, 'add', { tipo: 'servico', x: 400, y: 100, hash: hash(readFileSync(h.file, 'utf8')) });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  const files = readdirSync(join(h.root, 'workflow/scripts'));
  assert.equal(files.length, 1);
  assert.match(readFileSync(join(h.root, 'workflow/scripts', files[0]!), 'utf8'), /ainda nao implementada/);
  assert.equal((await post(url, 'undo', {})).status, 200);
  assert.deepEqual(readdirSync(join(h.root, 'workflow/scripts')), []);
  assert.equal((await post(url, 'redo', {})).status, 200);
  assert.deepEqual(readdirSync(join(h.root, 'workflow/scripts')), files);
});

test('script directories cannot escape, and mechanism discovery stops at the selected root', async (t) => {
  const h = await fixture(t);
  mkdirSync(join(h.root, 'mechanisms'));
  writeFileSync(join(h.root, 'mechanisms/local.js'), '// local');
  mkdirSync(join(h.home, 'mechanisms'));
  mkdirSync(join(h.home, 'workflow'));
  writeFileSync(join(h.home, 'mechanisms/outside.js'), '// must not be discovered');
  const editor = await open(h);
  const state = await (await fetch(editor.url + 'state')).json();
  assert.ok(state.sugestoes.mecanismos.includes('local'));
  assert.ok(!state.sugestoes.mecanismos.includes('outside'));
  const outside = join(h.home, 'external-scripts');
  mkdirSync(outside);
  rmSync(join(h.root, 'workflow/scripts'), { recursive: true });
  symlinkSync(outside, join(h.root, 'workflow/scripts'));
  assert.equal((await post(editor.url, 'add', { tipo: 'servico', x: 400, y: 100, hash: hash(readFileSync(h.file, 'utf8')) })).status, 403);
  assert.deepEqual(readdirSync(outside), []);
  assert.equal((await fetch(h.origin + '/api/diagram/open?path=workflow/diagrams/flow.process', { method: 'POST', headers: h.headers })).status, 403);
});

test('invalid diagrams, non-diagrams, traversal and roots excluding generated scripts cannot open an editor', async (t) => {
  const h = await fixture(t);
  writeFileSync(join(h.root, 'bad.process'), '<invalid>must-not-leak</invalid>');
  writeFileSync(join(h.root, 'code.js'), '// code');
  for (const [path, expected] of [['../outside.process', 403], [h.file, 403], ['code.js', 400], ['bad.process', 422]] as const) {
    const response = await fetch(h.origin + '/api/diagram/open?path=' + encodeURIComponent(path), { method: 'POST', headers: h.headers });
    assert.equal(response.status, expected, path);
    assert.ok(!(await response.text()).includes('must-not-leak'));
  }
  const narrow = await startWebApp(dirname(h.file));
  try {
    const url = new URL(narrow.url);
    const response = await fetch(url.origin + '/api/diagram/open?path=flow.process', { method: 'POST', headers: { authorization: `Bearer ${url.hash.slice(1)}`, origin: url.origin } });
    assert.equal(response.status, 403);
  } finally { await narrow.close(); }
});

test('failed embedded viewer startup closes the socket it already bound', async (t) => {
  const h = await fixture(t);
  const blocked = join(h.home, 'not-a-directory');
  writeFileSync(blocked, 'block registry creation');
  for (const failure of ['registry', 'watcher']) {
    let serverId: number | undefined;
    let closed = () => {};
    const destroyed = new Promise<void>((resolve) => { closed = resolve; });
    const hook = createHook({
      init(id, type) { if (type === 'TCPSERVERWRAP') serverId = id; },
      destroy(id) { if (id === serverId) closed(); },
    }).enable();
    let timeout: NodeJS.Timeout | undefined;
    try {
      const starting = servirDiagrama({ arquivo: h.file, registroDir: failure === 'registry' ? blocked : join(h.home, 'registry'), web: { origemPai: h.origin, raizProjeto: h.root, validarAcesso() {} } });
      // Initial read finished synchronously; listen() is the startup await barrier.
      if (failure === 'watcher') rmSync(dirname(h.file), { recursive: true });
      await assert.rejects(starting);
      assert.notEqual(serverId, undefined);
      await Promise.race([destroyed, new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('startup leaked its TCP listener')), 3000); })]);
    } finally { hook.disable(); clearTimeout(timeout); }
  }
});

test('an oversized edit is refused before file/history writes and undo remains usable', async (t) => {
  const h = await fixture(t);
  const source = readFileSync(h.file, 'utf8');
  const limit = PROJECT_LIMITS.diagramBytes;
  const padded = source + '<!--' + 'x'.repeat(limit - 1024 - Buffer.byteLength(source) - 7) + '-->';
  writeFileSync(h.file, padded);
  const editor = await open(h);
  assert.equal((await post(editor.url, 'rename', { id: 'task5', nomeOriginal: 'Preencher > revisar', nomeNovo: 'Primeiro' })).status, 200);
  const before = readFileSync(h.file, 'utf8');
  const rejected = await post(editor.url, 'rename', { id: 'task5', nomeOriginal: 'Primeiro', nomeNovo: 'N'.repeat(4000) });
  assert.equal(rejected.status, 400);
  assert.equal(readFileSync(h.file, 'utf8'), before);
  assert.equal((await fetch(editor.url + 'state')).status, 200);
  assert.equal((await post(editor.url, 'undo', {})).status, 200);
  assert.equal(readFileSync(h.file, 'utf8'), padded);
  assert.equal((await post(editor.url, 'redo', {})).status, 200);
  assert.equal(readFileSync(h.file, 'utf8'), before);
});

test('generated script names are checked before creating files or stranding undo', async (t) => {
  const h = await fixture(t);
  const source = readFileSync(h.file, 'utf8');
  const processId = lerDiagrama(source).objetos.find((o) => o.tipo === 'BpmnProcess')?.attrs.id;
  assert.ok(processId);
  const unusual = source.replaceAll(processId, 'credentials');
  writeFileSync(h.file, unusual);
  const editor = await open(h);
  const result = await post(editor.url, 'add', { tipo: 'servico', x: 400, y: 100, hash: hash(unusual) });
  assert.equal(result.status, 400, JSON.stringify(result.data));
  assert.equal(readFileSync(h.file, 'utf8'), unusual);
  assert.deepEqual(readdirSync(join(h.root, 'workflow/scripts')), []);
  assert.equal((await fetch(editor.url + 'state')).status, 200);
  assert.equal((await post(editor.url, 'undo', {})).status, 409);
});

test('undo and redo validate historical script destinations before touching files or history', async (t) => {
  const h = await fixture(t);
  const undoDir = join(h.home, 'state/edicoes');
  const outside = join(h.home, 'outside.js');
  const original = readFileSync(h.file, 'utf8');
  // Model an old CLI/history record, not an input accepted by the web editor.
  aplicarEdicao(h.file, undoDir, (xml) => trocarNomeNoXml(xml, 'task5', 'Preencher > revisar', 'Histórico antigo'), undefined, () => [{ caminho: outside, conteudo: '// historical script' }]);
  const editor = await open(h);
  const historyPath = join(undoDir, readdirSync(undoDir)[0]!);
  const source = readFileSync(h.file, 'utf8'), history = readFileSync(historyPath, 'utf8');
  assert.equal((await post(editor.url, 'undo', {})).status, 400);
  assert.equal(readFileSync(h.file, 'utf8'), source);
  assert.equal(readFileSync(historyPath, 'utf8'), history);
  assert.equal(readFileSync(outside, 'utf8'), '// historical script');
  desfazerUltimaEdicao(h.file, undoDir); // Standalone defaults still permit its own record.
  const undoneHistory = readFileSync(historyPath, 'utf8');
  assert.equal((await post(editor.url, 'redo', {})).status, 400);
  assert.equal(readFileSync(h.file, 'utf8'), original);
  assert.equal(readFileSync(historyPath, 'utf8'), undoneHistory);
  assert.equal(existsSync(outside), false);
});
