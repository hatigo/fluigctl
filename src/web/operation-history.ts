import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pastaBackups } from '../commands/push-dataset.js';

export interface OperationHistoryEntry {
  at: string;
  domain: string;
  action: string;
  state: string;
  message: string;
  id?: string;
  path?: string;
  project?: string;
  target?: string;
}
export interface OperationHistoryOptions {
  directory?: string;
  limit?: number;
  now?: () => number;
}

const clean = (value: unknown, limit: number) => typeof value === 'string' ? value.replace(/[\x00-\x08\x0b\x0e-\x1f\x7f]/g, ' ').slice(0, limit) : undefined;
// `accepted`: o servidor aceitou o pedido, mas o efeito não foi relido (ex.: mover uma solicitação).
const TERMINAL = new Set(['verified', 'accepted', 'failed', 'uncertain']);

/** Best-effort, private, append-only log of terminal operation receipts. It never stores code or secrets. */
export function operationHistory(options: OperationHistoryOptions = {}) {
  const limit = Math.max(1, Math.min(options.limit ?? 100, 500));
  const directory = resolve(options.directory ?? join(dirname(pastaBackups()), 'operations'));
  const file = join(directory, 'history.jsonl');
  const now = options.now ?? Date.now;

  function ensure() {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const info = lstatSync(directory);
    if (!info.isDirectory() || info.isSymbolicLink() || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))) throw new Error('unsafe history directory');
  }
  function lines(): string[] {
    try { return readFileSync(file, 'utf8').split('\n').filter(Boolean); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  }
  function trim() {
    const all = lines();
    if (all.length <= limit * 2) return;
    ensure();
    const temp = join(directory, `.history-${process.pid}-${now()}.tmp`);
    const fd = openSync(temp, 'wx', 0o600);
    try { writeFileSync(fd, all.slice(-limit).join('\n') + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temp, file);
  }
  return {
    record(input: Partial<OperationHistoryEntry>) {
      try {
        const domain = clean(input.domain, 80), action = clean(input.action, 40), state = clean(input.state, 20);
        if (!domain || !action || !state || !TERMINAL.has(state)) return;
        ensure();
        const entry: OperationHistoryEntry = {
          at: new Date(now()).toISOString(), domain, action, state,
          message: clean(input.message, 2000) ?? '',
          ...(clean(input.id, 160) ? { id: clean(input.id, 160)! } : {}),
          ...(clean(input.path, 1000) ? { path: clean(input.path, 1000)! } : {}),
          ...(clean(input.project, 1000) ? { project: clean(input.project, 1000)! } : {}),
          ...(clean(input.target, 1000) ? { target: clean(input.target, 1000)! } : {}),
        };
        const fd = openSync(file, 'a', 0o600);
        try { writeFileSync(fd, JSON.stringify(entry) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
        trim();
      } catch { /* History is best-effort; never change the operation outcome. */ }
    },
    list(): OperationHistoryEntry[] {
      try {
        return lines().map((line) => { try { return JSON.parse(line) as OperationHistoryEntry; } catch { return null; } }).filter((entry): entry is OperationHistoryEntry => !!entry && typeof entry.domain === 'string' && typeof entry.state === 'string').slice(-limit).reverse();
      } catch { return []; }
    },
    close() { /* Nothing retained in memory. */ },
  };
}
