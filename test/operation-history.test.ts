import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { operationHistory } from '../src/web/operation-history.js';

test('operation history keeps terminal receipts privately, newest first and bounded', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'operation-history-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const history = operationHistory({ directory: join(home, 'history'), limit: 3 });
  history.record({ domain: 'Fluig · dataset', action: 'update', state: 'verified', message: 'ok', id: 'dsOne', target: 'fixture · https://example.invalid' });
  history.record({ domain: 'Fluig · dataset', action: 'create', state: 'prepared', message: 'ignored' });
  history.record({ domain: 'RM · sentença', action: 'update', state: 'failed', message: 'falhou' });
  history.record({ domain: 'Fluig · processo', action: 'create', state: 'uncertain', message: 'incerto\u0000com controle' });
  const entries = history.list();
  assert.deepEqual(entries.map((entry) => entry.state), ['uncertain', 'failed', 'verified']);
  assert.equal(entries[2]?.id, 'dsOne');
  assert.equal(entries[0]?.message.includes('\u0000'), false);
  const file = join(home, 'history/history.jsonl');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(join(home, 'history')).mode & 0o777, 0o700);
  for (let index = 0; index < 8; index++) history.record({ domain: 'Fluig · WCM', action: 'update', state: 'verified', message: String(index) });
  assert.equal(history.list().length, 3);
  assert.equal(readFileSync(file, 'utf8').trim().split('\n').length <= 6, true);
});
