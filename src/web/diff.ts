/** Exact, bounded line diff. Text is data; the browser renders it with textContent. */
export interface DiffLine {
  kind: 'equal' | 'delete' | 'insert';
  oldLine: number | null;
  newLine: number | null;
  text: string;
  ending: string;
}
export interface LineDiff {
  rows: DiffLine[];
  limited: boolean;
  grouped: boolean;
  added: number;
  removed: number;
}
const MAX_LINES = 20_000;
const MAX_CELLS = 1_000_000;
function lines(text: string): string[] | null {
  const result: string[] = [];
  for (const match of text.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
    if (!match[0]) break;
    if (result.length >= MAX_LINES) return null;
    result.push(match[0]);
  }
  return result;
}
export function lineDiff(local: string, remote: string): LineDiff {
  const empty: LineDiff = { rows: [], limited: true, grouped: false, added: 0, removed: 0 };
  if (local.length > 524288 || remote.length > 524288) return empty;
  const a = lines(local), b = lines(remote);
  if (!a || !b || a.length + b.length > MAX_LINES) return empty;
  let prefix = 0, suffix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - suffix - 1] === b[b.length - suffix - 1]) suffix++;
  const n = a.length - prefix - suffix, m = b.length - prefix - suffix;
  const grouped = (n + 1) * (m + 1) > MAX_CELLS;
  const rows: DiffLine[] = [];
  let oldLine = 0, newLine = 0, added = 0, removed = 0;
  function append(kind: DiffLine['kind'], value: string) {
    const ending = /(?:\r\n|\r|\n)$/.exec(value)?.[0] ?? '';
    if (kind === 'insert') added++;
    if (kind === 'delete') removed++;
    rows.push({ kind, oldLine: kind === 'insert' ? null : ++oldLine, newLine: kind === 'delete' ? null : ++newLine,
      text: ending ? value.slice(0, -ending.length) : value, ending });
  }
  for (let i = 0; i < prefix; i++) append('equal', a[i]!);
  if (grouped) {
    // A large changed region is still exact, but not necessarily a minimal edit script.
    for (let i = prefix; i < a.length - suffix; i++) append('delete', a[i]!);
    for (let j = prefix; j < b.length - suffix; j++) append('insert', b[j]!);
  } else {
    const width = m + 1, matrix = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      matrix[i * width + j] = a[prefix + i] === b[prefix + j]
        ? matrix[(i + 1) * width + j + 1]! + 1 : Math.max(matrix[(i + 1) * width + j]!, matrix[i * width + j + 1]!);
    }
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[prefix + i] === b[prefix + j]) { append('equal', a[prefix + i++]!); j++; }
      else if (i < n && (j === m || matrix[(i + 1) * width + j]! >= matrix[i * width + j + 1]!)) append('delete', a[prefix + i++]!);
      else append('insert', b[prefix + j++]!);
    }
  }
  for (let i = a.length - suffix; i < a.length; i++) append('equal', a[i]!);
  return { rows, limited: false, grouped, added, removed };
}
