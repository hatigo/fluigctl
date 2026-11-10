import assert from 'node:assert/strict';
import { homedir, tmpdir } from 'node:os';
import test from 'node:test';
import { pastaBackups } from '../src/commands/push-dataset.js';

test('npm test isola o estado: histórico e backups nunca caem no ~/.local/state do usuário', () => {
  const estado = process.env['XDG_STATE_HOME'] ?? '';
  assert.ok(estado.startsWith(tmpdir()), `XDG_STATE_HOME deveria ser temporário, veio "${estado}" (o npm test carrega test/helpers/isolated-state)`);
  assert.ok(!pastaBackups().startsWith(homedir() + '/.local/state'));
});
