import assert from 'node:assert/strict';
import test from 'node:test';
import { lineDiff } from '../src/web/diff.js';

function reconstruct(local: string, remote: string) {
  const diff = lineDiff(local, remote);
  assert.equal(diff.limited, false);
  assert.equal(diff.rows.filter((row) => row.kind !== 'insert').map((row) => row.text + row.ending).join(''), local);
  assert.equal(diff.rows.filter((row) => row.kind !== 'delete').map((row) => row.text + row.ending).join(''), remote);
  let old = 0, current = 0;
  for (const row of diff.rows) {
    assert.equal(row.oldLine, row.kind === 'insert' ? null : ++old);
    assert.equal(row.newLine, row.kind === 'delete' ? null : ++current);
  }
  return diff;
}

test('line diff preserves exact text, line numbers, context, insertions and deletions', () => {
  const diff = reconstruct('first\nold\nlast\n', 'first\nnew\nlast\n');
  assert.deepEqual(diff.rows.map((row) => row.kind), ['equal', 'delete', 'insert', 'equal']);
  assert.equal(diff.added, 1); assert.equal(diff.removed, 1);
  for (const [local, remote] of [['', ''], ['', 'new\n'], ['old', ''], ['a\na\nb', 'a\nb'], ['<script>evil()</script>\n', '<img onerror=evil>\n']]) reconstruct(local!, remote!);
});

test('line diff distinguishes CRLF, LF, CR, trailing spaces and a missing final newline', () => {
  for (const [local, remote] of [['a\r\n', 'a\n'], ['a\r', 'a\n'], ['a', 'a\n'], ['a \n', 'a\n'], ['\n\n', '\r\n'], ['🙂\n', '—\n']]) {
    const diff = reconstruct(local!, remote!);
    assert.ok(diff.added + diff.removed > 0);
  }
});

test('small repeated-line diffs have minimal edit counts and reconstruct both sides', () => {
  const texts = ['', 'a\n', 'b\n', 'a\na\n', 'a\nb\n', 'b\na\n', 'a\nb\na\n'];
  for (const a of texts) for (const b of texts) {
    const diff = reconstruct(a, b), left = a.split('\n').slice(0, -1), right = b.split('\n').slice(0, -1);
    const lcs = (i: number, j: number): number => i >= left.length || j >= right.length ? 0 : left[i] === right[j] ? 1 + lcs(i + 1, j + 1) : Math.max(lcs(i + 1, j), lcs(i, j + 1));
    assert.equal(diff.added + diff.removed, left.length + right.length - 2 * lcs(0, 0));
  }
});

test('large changed regions use bounded grouping, preserving common prefix/suffix and every byte', () => {
  const a = 'header\n' + Array.from({ length: 1100 }, (_, i) => `local${i}\n`).join('') + 'footer\n';
  const b = 'header\n' + Array.from({ length: 1100 }, (_, i) => `remote${i}\n`).join('') + 'footer\n';
  const diff = reconstruct(a, b);
  assert.equal(diff.grouped, true);
  assert.equal(diff.rows[0]!.kind, 'equal'); assert.equal(diff.rows.at(-1)!.kind, 'equal');
  assert.equal(diff.added, 1100); assert.equal(diff.removed, 1100);
});

test('line/size limits refuse detailed diff explicitly rather than returning partial rows', () => {
  for (const [a, b] of [['\n'.repeat(20001), ''], ['\n'.repeat(10001), '\n'.repeat(10000)], ['a'.repeat(524289), '']]) {
    const diff = lineDiff(a!, b!);
    assert.equal(diff.limited, true); assert.deepEqual(diff.rows, []);
  }
});
