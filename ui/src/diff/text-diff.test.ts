import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DiffHunk } from './contract.js';
import { diffTexts, splitLines } from './text-diff.js';

/** Applies hunks to the old text; the result must be the new text. */
function apply(oldText: string, hunks: readonly DiffHunk[]): string {
  const old = splitLines(oldText);
  const out: string[] = [];
  let at = 0;
  for (const hunk of hunks) {
    const first = hunk.oldLines === 0 ? hunk.oldStart : hunk.oldStart - 1;
    out.push(...old.slice(at, first));
    for (const line of hunk.lines) {
      if (line.kind !== 'del') {
        out.push(`${line.text}${line.noNewline === true ? '' : '\n'}`);
      }
    }
    at = first + hunk.oldLines;
  }
  out.push(...old.slice(at));
  return out.join('');
}

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

describe('diffTexts', () => {
  it('shows a change with three lines of context and numbers both sides', () => {
    const old = Array.from({ length: 20 }, (_, index) => `line ${String(index + 1)}\n`).join('');
    const next = old.replace('line 10\n', 'ten\nand a half\n');
    const diff = diffTexts(old, next);
    assert.deepEqual([diff.added, diff.removed, diff.hunks.length], [2, 1, 1]);
    const [hunk] = diff.hunks;
    assert.deepEqual([hunk?.oldStart, hunk?.oldLines, hunk?.newStart, hunk?.newLines], [7, 7, 7, 8]);
    assert.deepEqual(hunk?.lines.map((line) => [line.kind, line.oldNo, line.newNo]).slice(2, 6), [['context', 9, 9], ['del', 10, null], ['add', null, 10], ['add', null, 11]]);
  });

  it('merges changes up to six unchanged lines apart (as git does) and splits farther ones', () => {
    const old = Array.from({ length: 40 }, (_, index) => `l${String(index)}\n`).join('');
    const near = old.replace('l10\n', 'x\n').replace('l16\n', 'y\n');
    const far = old.replace('l10\n', 'x\n').replace('l18\n', 'y\n');
    assert.equal(diffTexts(old, near).hunks.length, 1);
    assert.equal(diffTexts(old, far).hunks.length, 2);
  });

  it('diffs against nothing and to nothing', () => {
    const added = diffTexts('', 'a\nb\n');
    assert.deepEqual([added.added, added.removed, added.hunks[0]?.oldStart, added.hunks[0]?.oldLines, added.hunks[0]?.newStart], [2, 0, 0, 0, 1]);
    const removed = diffTexts('a\nb\n', '');
    assert.deepEqual([removed.added, removed.removed, removed.hunks[0]?.newStart, removed.hunks[0]?.newLines], [0, 2, 0, 0]);
    assert.deepEqual(diffTexts('same\n', 'same\n').hunks, []);
  });

  it('tells a line without a final newline from the same line with one', () => {
    const diff = diffTexts('a\nb', 'a\nb\n');
    assert.deepEqual([diff.added, diff.removed], [1, 1]);
    assert.deepEqual(diff.hunks[0]?.lines.map((line) => [line.kind, line.text, line.noNewline === true]), [['context', 'a', false], ['del', 'b', true], ['add', 'b', false]]);
  });

  it('keeps carriage returns out of the text but still sees the change', () => {
    const diff = diffTexts('a\r\nb\r\n', 'a\nb\n');
    assert.deepEqual([diff.added, diff.removed], [2, 2]);
    assert.equal(diff.hunks[0]?.lines[0]?.text, 'a');
  });

  it('rebuilds the new text from the old and the hunks, for many random edits', () => {
    const next = random(7);
    for (let round = 0; round < 60; round += 1) {
      const old = Array.from({ length: Math.floor(next() * 60) }, () => `w${String(Math.floor(next() * 12))}\n`);
      const changed = old.filter(() => next() > 0.2).flatMap((line) => (next() > 0.8 ? [line, `new${String(Math.floor(next() * 5))}\n`] : [line]));
      const tail = next() > 0.5 ? changed.join('') : changed.join('').replace(/\n$/u, '');
      const diff = diffTexts(old.join(''), tail);
      assert.equal(apply(old.join(''), diff.hunks), tail, `round ${String(round)}`);
    }
  });

  it('falls back to one replacement past the edit limit and still rebuilds the text', () => {
    const old = Array.from({ length: 300 }, (_, index) => `a${String(index)}\n`).join('');
    const next = Array.from({ length: 300 }, (_, index) => `b${String(index)}\n`).join('');
    const diff = diffTexts(old, next, 10);
    assert.deepEqual([diff.added, diff.removed], [300, 300]);
    assert.equal(apply(old, diff.hunks), next);
  });

  it('stays quick on a large file with scattered edits', () => {
    const old = Array.from({ length: 20_000 }, (_, index) => `row ${String(index)}\n`);
    const next = old.map((line, index) => (index % 500 === 0 ? `changed ${line}` : line));
    const started = Date.now();
    const diff = diffTexts(old.join(''), next.join(''));
    assert.equal(diff.hunks.length, 40);
    assert.ok(Date.now() - started < 3000);
  });
});
