import { opendirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { ProjectError } from './project.js';

/**
 * The workspace picker lists directories only. It never reads file contents and
 * deliberately skips hidden entries and symlinks: the manual path field remains
 * available for unusual layouts, while browsing stays predictable.
 */
export const FOLDER_LIMITS = Object.freeze({ entries: 500, scannedEntries: 10_000 });

export interface FolderListing {
  path: string;
  parent: string | null;
  home: string;
  entries: { name: string; path: string }[];
  truncated: boolean;
}

export function listFolders(input: string): FolderListing {
  const requested = input || homedir();
  if (requested.length > 4096 || /[\x00-\x1f\x7f]/.test(requested) || !isAbsolute(requested)) {
    throw new ProjectError(400, 'Informe o caminho absoluto de uma pasta.');
  }
  const canonical = realpathSync(resolve(requested));
  if (!statSync(canonical).isDirectory()) throw new ProjectError(400, 'O caminho não é uma pasta.');
  const handle = opendirSync(canonical);
  const entries: { name: string; path: string }[] = [];
  let scanned = 0, truncated = false;
  try {
    for (;;) {
      const entry = handle.readSync();
      if (!entry) break;
      if (++scanned > FOLDER_LIMITS.scannedEntries) { truncated = true; break; }
      if (entry.name.startsWith('.') || entry.isSymbolicLink() || !entry.isDirectory()) continue;
      entries.push({ name: entry.name, path: join(canonical, entry.name) });
      if (entries.length === FOLDER_LIMITS.entries) { truncated = true; break; }
    }
  } finally { handle.closeSync(); }
  entries.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const parent = dirname(canonical);
  return { path: canonical, parent: parent === canonical ? null : parent, home: homedir(), entries, truncated };
}
