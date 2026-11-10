import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Carregado com `--import` pelo `npm test`: cada processo de teste ganha um
 * XDG_STATE_HOME descartável, para que histórico de operações, backups e
 * estado de diagramas nunca caiam em ~/.local/state do usuário. Testes que
 * fixam o próprio XDG_STATE_HOME continuam mandando.
 */
const estado = mkdtempSync(join(tmpdir(), 'fluigctl-test-state-'));
process.env['XDG_STATE_HOME'] = estado;
process.on('exit', () => { rmSync(estado, { recursive: true, force: true }); });
