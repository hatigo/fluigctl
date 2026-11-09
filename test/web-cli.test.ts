import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function invoke(args: string[]) {
  return new Promise<{ code: number; out: string; error: string }>((resolve) => {
    execFile(process.execPath, [CLI, ...args], (error, out, stderr) => resolve({ code: error ? Number(error.code) : 0, out, error: stderr }));
  });
}

test('CLI help truthfully describes the local UI', async () => {
  const result = await invoke(['--help']);
  assert.equal(result.code, 0);
  assert.match(result.out, /fluigctl ui \[pasta\] \[--no-open\]/);
  assert.match(result.out, /webapp local do workspace/);
  assert.match(result.out, /cadastro\/teste de servidores disponível/);
  assert.match(result.out, /transferências controladas de datasets e sentenças RM/);
  assert.match(result.out, /Código é somente leitura; produção fica no terminal/);
  assert.doesNotMatch(result.out, /sem transferências/);
});

test('CLI refuses extra positional arguments and nonexistent project roots', async () => {
  assert.equal((await invoke(['ui', 'one', 'two', '--no-open'])).code, 2);
  assert.equal((await invoke(['ui', '/fluigctl-does-not-exist', '--no-open'])).code, 3);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  test(`CLI foreground --no-open serves only the chosen root and shuts down on ${signal}`, { timeout: 10000 }, async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'web-cli-'));
    writeFileSync(join(root, 'example.js'), 'hello');
    const child = spawn(process.execPath, [CLI, 'ui', root, '--no-open'], { stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); rmSync(root, { recursive: true, force: true }); });
    const exited = once(child, 'exit');
    let output = '';
    const ready = new Promise<URL>((resolve, reject) => {
      child.stdout.on('data', (chunk) => {
        output += String(chunk);
        const match = output.match(/http:\/\/127\.0\.0\.1:\d+\/#([a-f0-9]{64})/);
        if (match) resolve(new URL(match[0]));
      });
      child.once('error', reject);
      child.once('exit', () => reject(new Error('UI exited before becoming ready')));
    });
    const url = await ready;
    const response = await fetch(`${url.origin}/api/file?path=example.js`, { headers: { authorization: `Bearer ${url.hash.slice(1)}` } });
    assert.equal((await response.json()).content, 'hello');
    child.kill(signal);
    const [code] = await exited;
    assert.equal(code, 0);
    await assert.rejects(fetch(url.origin, { signal: AbortSignal.timeout(1000) }));
  });
}
