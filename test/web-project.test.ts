import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openProject, PROJECT_LIMITS, ProjectError } from '../src/web/project.js';

function fixture(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'web-project-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, 'project');
  mkdirSync(root);
  return { root, home, project: openProject(root) };
}

function refused(fn: () => unknown, status = 403) {
  assert.throws(fn, (e) => e instanceof ProjectError && e.status === status);
}

test('project lists a bounded directory lazily, directories first, with relative paths', (t) => {
  const { root, project } = fixture(t);
  mkdirSync(join(root, 'forms'));
  writeFileSync(join(root, 'forms', 'a.html'), '<form></form>');
  writeFileSync(join(root, 'z.js'), 'var a = 1;');
  assert.deepEqual(project.tree(), { entries: [
    { name: 'forms', path: 'forms', kind: 'directory' },
    { name: 'z.js', path: 'z.js', kind: 'file' },
  ], truncated: false });
  assert.equal(project.tree('forms').entries[0]?.path, 'forms/a.html');
  assert.throws(() => project.tree('forms/a.html/nope'), { code: 'ENOTDIR' });
});

test('empty project and empty directory are represented without invented entries', (t) => {
  const { project } = fixture(t);
  assert.deepEqual(project.tree(), { entries: [], truncated: false });
});

test('file reads return UTF-8 text and a revision without rewriting source', (t) => {
  const { root, project } = fixture(t);
  const source = '<script>globalThis.executed = true</script>\r\n<!-- ação -->';
  writeFileSync(join(root, 'form.html'), source);
  assert.deepEqual(project.file('form.html'), { path: 'form.html', size: Buffer.byteLength(source), kind: 'text', content: source, revision: createHash('sha256').update(source).digest('hex') });
  assert.equal(readFileSync(join(root, 'form.html'), 'utf8'), source);
  writeFileSync(join(root, 'form.html'), 'changed');
  assert.equal((project.file('form.html') as { content: string }).content, 'changed');
});

test('project rejects traversal, absolute/Windows paths, controls and forbidden depth', (t) => {
  const { project } = fixture(t);
  for (const path of ['../outside.js', '/etc/passwd', 'C:/outside.js', 'dir\\outside.js', 'a/../b', './a', 'a//b', 'a\0b', 'a\nb', 'a/'.repeat(PROJECT_LIMITS.depth + 1)]) {
    refused(() => project.file(path));
    refused(() => project.tree(path));
  }
});

test('hidden files, generated folders and known credentials are neither listed nor directly readable', (t) => {
  const { root, project } = fixture(t);
  for (const name of ['.env', '.env.local', 'env', 'servers.json', 'credentials.json', 'password.txt', 'id_rsa', 'key.pem', 'tls.key', 'cert.pfx']) {
    writeFileSync(join(root, name), 'synthetic-secret');
    refused(() => project.file(name));
  }
  for (const name of ['.git', '.vscode', '.atlas', 'node_modules', 'dist']) {
    mkdirSync(join(root, name));
    writeFileSync(join(root, name, 'a.js'), 'synthetic-secret');
    refused(() => project.file(`${name}/a.js`));
    refused(() => project.tree(name));
  }
  assert.deepEqual(project.tree().entries, []);
});

test('symlinks to files and directories, even inside the root, cannot be opened', (t) => {
  const { root, home, project } = fixture(t);
  const outside = join(home, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'secret.js'), 'synthetic-secret');
  writeFileSync(join(root, 'ok.js'), 'ok');
  symlinkSync(outside, join(root, 'escape'));
  symlinkSync(join(outside, 'secret.js'), join(root, 'escape.js'));
  symlinkSync(join(root, 'ok.js'), join(root, 'alias.js'));
  for (const path of ['escape/secret.js', 'escape.js', 'alias.js']) refused(() => project.file(path));
  refused(() => project.tree('escape'));
  assert.deepEqual(project.tree().entries.map((e) => e.name), ['ok.js']);
});

test('file-size, format, binary bytes and invalid UTF-8 are explicitly represented', (t) => {
  const { root, project } = fixture(t);
  writeFileSync(join(root, 'big.js'), Buffer.alloc(PROJECT_LIMITS.fileBytes + 1, 65));
  writeFileSync(join(root, 'nul.js'), Buffer.from([65, 0, 66]));
  writeFileSync(join(root, 'invalid.js'), Buffer.from([0xc3, 0x28]));
  writeFileSync(join(root, 'image.png'), Buffer.from([1, 2, 3]));
  assert.equal(project.file('big.js').kind, 'too-large');
  assert.equal(project.file('nul.js').kind, 'binary');
  assert.equal(project.file('invalid.js').kind, 'binary');
  assert.equal(project.file('image.png').kind, 'unsupported');
  for (const path of ['big.js', 'nul.js', 'invalid.js', 'image.png']) assert.ok(!('content' in project.file(path)));
});

test('diagram reads use a larger limit than code reads, and remain bounded', (t) => {
  const { root, project } = fixture(t);
  writeFileSync(join(root, 'large.process'), 'x'.repeat(PROJECT_LIMITS.fileBytes + 1));
  writeFileSync(join(root, 'huge.process'), 'x'.repeat(PROJECT_LIMITS.diagramBytes + 1));
  assert.equal(project.file('large.process').kind, 'too-large');
  assert.equal(project.diagramFile('large.process').kind, 'text');
  assert.equal(project.diagramFile('huge.process').kind, 'too-large');
});

test('listings are limited rather than recursively loading the whole project', (t) => {
  const { root, project } = fixture(t);
  for (let i = 0; i <= PROJECT_LIMITS.entries; i++) writeFileSync(join(root, `${i}.js`), '');
  const listing = project.tree();
  assert.equal(listing.entries.length, PROJECT_LIMITS.entries);
  assert.equal(listing.truncated, true);
});

test('replacing the selected root invalidates the session instead of reading the replacement', (t) => {
  const { root, project } = fixture(t);
  renameSync(root, `${root}-old`);
  mkdirSync(root);
  refused(() => project.tree(), 409);
});

test('missing root and non-directory root fail before starting a session', (t) => {
  const { root } = fixture(t);
  writeFileSync(join(root, 'a.js'), '');
  refused(() => openProject(join(root, 'missing')), 400);
  refused(() => openProject(join(root, 'a.js')), 400);
});
