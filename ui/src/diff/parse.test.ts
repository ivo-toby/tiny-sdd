import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { DiffFile, DiffLimits } from './contract.js';
import { gitPatch } from './fixtures.js';
import { DIFF_LIMITS } from './limits.js';
import { parsePatch } from './parse.js';

const BIG: DiffLimits = { maxFiles: 1000, maxLinesPerFile: 100_000, maxBytesPerFile: 100_000_000, maxTotalLines: 1_000_000 };

function only(text: string, limits: DiffLimits = DIFF_LIMITS): DiffFile {
  const { files } = parsePatch(text, limits);
  assert.equal(files.length, 1, JSON.stringify(files.map((file) => file.path)));
  const [file] = files;
  assert.ok(file !== undefined);
  return file;
}

const MARKS = { add: '+', del: '-', context: ' ' } as const;

function shape(file: DiffFile): string[] {
  return file.hunks.flatMap((hunk) => hunk.lines.map((line) => `${MARKS[line.kind]}${line.text}${line.noNewline === true ? ' [no newline]' : ''}`));
}

describe('parsePatch on what TinySDD retains', () => {
  function workspaces(before: Record<string, string | Buffer>, after: Record<string, string | Buffer>): string {
    const directory = mkdtempSync(join(tmpdir(), 'diff-parse-'));
    for (const [side, files] of [['workspace-before', before], ['workspace-after', after]] as const) {
      for (const [path, content] of Object.entries(files)) {
        mkdirSync(join(directory, side, path, '..'), { recursive: true });
        writeFileSync(join(directory, side, path), content);
      }
      mkdirSync(join(directory, side), { recursive: true });
    }
    return gitPatch(directory);
  }

  it('reads created, modified and deleted files from `git diff --no-index --no-prefix` and strips the workspace names', () => {
    const patch = workspaces(
      { 'src/keep.mjs': 'a\nb\nc\nd\ne\nf\ng\nh\n', 'src/gone.mjs': 'old\n', 'same.txt': 'same\n' },
      { 'src/keep.mjs': 'a\nb\nC\nd\ne\nf\ng\nh\ni\n', 'src/new.mjs': 'export const x = 1;\n', 'same.txt': 'same\n' },
    );
    const { files, added, removed } = parsePatch(patch, DIFF_LIMITS);
    assert.deepEqual(files.map((file) => [file.path, file.status]), [['src/gone.mjs', 'deleted'], ['src/keep.mjs', 'modified'], ['src/new.mjs', 'added']]);
    assert.deepEqual([added, removed], [3, 2]);
    const keep = files[1];
    assert.ok(keep !== undefined);
    assert.equal(keep.hunks.length, 1);
    assert.deepEqual(shape(keep), [' a', ' b', '-c', '+C', ' d', ' e', ' f', ' g', ' h', '+i']);
    assert.deepEqual([keep.hunks[0]?.oldStart, keep.hunks[0]?.oldLines, keep.hunks[0]?.newStart, keep.hunks[0]?.newLines], [1, 8, 1, 9]);
    assert.equal(only(patch.slice(patch.indexOf('diff --git workspace-after/src/new.mjs'))).path, 'src/new.mjs');
  });

  it('keeps paths with spaces, and reads a binary file and a missing newline', () => {
    const patch = workspaces({ 'my dir/a b.txt': 'x\n', 'tail.txt': 'one\ntwo' }, { 'my dir/a b.txt': 'y\n', 'img.bin': Buffer.from([0, 1, 2, 3, 0, 255]), 'tail.txt': 'one\ntwo\n' });
    const { files } = parsePatch(patch, DIFF_LIMITS);
    const byPath = new Map(files.map((file) => [file.path, file]));
    assert.deepEqual([...byPath.keys()].sort(), ['img.bin', 'my dir/a b.txt', 'tail.txt']);
    const binary = byPath.get('img.bin');
    assert.deepEqual([binary?.hidden, binary?.added, binary?.removed, binary?.hunks.length], ['binary', null, null, 0]);
    assert.deepEqual(shape(byPath.get('my dir/a b.txt') ?? binary ?? only('')), ['-x', '+y']);
    assert.deepEqual(shape(byPath.get('tail.txt') ?? only('')), [' one', '-two [no newline]', '+two']);
  });

  it('reads the real patch.diff of a worker run (two created files)', () => {
    const text = ['diff --git workspace-after/src/gh.mjs workspace-after/src/gh.mjs', 'new file mode 100644', 'index 0000000..7c4b81d', '--- /dev/null', '+++ workspace-after/src/gh.mjs', '@@ -0,0 +1,2 @@', '+import { execFile } from "node:child_process";', '+export const LIST_FIELDS = "number";', ''].join('\n');
    const file = only(text);
    assert.deepEqual([file.path, file.status, file.added, file.removed, file.oldPath], ['src/gh.mjs', 'added', 2, 0, null]);
    assert.deepEqual([file.hunks[0]?.oldStart, file.hunks[0]?.oldLines, file.hunks[0]?.newStart], [0, 0, 1]);
    assert.equal(file.hunks[0]?.lines[0]?.newNo, 1);
  });
});

describe('parsePatch on other well-formed diffs', () => {
  it('reads a rename with changes, a copy, a pure rename and a mode change', () => {
    const text = [
      'diff --git a/old name.txt b/new name.txt',
      'similarity index 90%',
      'rename from old name.txt',
      'rename to new name.txt',
      'index 1111111..2222222 100644',
      '--- a/old name.txt',
      '+++ b/new name.txt',
      '@@ -1,2 +1,2 @@ heading',
      ' keep',
      '-one',
      '+two',
      'diff --git a/x.sh b/x.sh',
      'old mode 100644',
      'new mode 100755',
      'diff --git a/p.txt b/q.txt',
      'similarity index 100%',
      'rename from p.txt',
      'rename to q.txt',
      'diff --git a/c.txt b/d.txt',
      'copy from c.txt',
      'copy to d.txt',
      '',
    ].join('\n');
    const { files } = parsePatch(text, DIFF_LIMITS);
    assert.deepEqual(files.map((file) => [file.status, file.oldPath, file.path, file.modeChange]), [
      ['renamed', 'old name.txt', 'new name.txt', null],
      ['modified', null, 'x.sh', '100644 -> 100755'],
      ['renamed', 'p.txt', 'q.txt', null],
      ['copied', 'c.txt', 'd.txt', null],
    ]);
    const [renamed] = files;
    assert.ok(renamed !== undefined);
    assert.deepEqual([renamed.hunks[0]?.section, renamed.added, renamed.removed], ['heading', 1, 1]);
  });

  it('reads a plain unified diff without git headers, two files in a row', () => {
    const text = ['--- a.txt\t2026-01-01 10:00:00', '+++ a.txt\t2026-01-02 10:00:00', '@@ -1 +1 @@', '-x', '+y', '--- b.txt', '+++ b.txt', '@@ -1,2 +1,2 @@', ' k', '-p', '+q', ''].join('\n');
    const { files } = parsePatch(text, DIFF_LIMITS);
    assert.deepEqual(files.map((file) => [file.path, file.added, file.removed]), [['a.txt', 1, 1], ['b.txt', 1, 1]]);
  });

  it('reads git quoted names with octal escapes, and a path with ".." as plain text', () => {
    const text = ['diff --git "a/caf\\303\\251 \\"q\\".txt" "b/caf\\303\\251 \\"q\\".txt"', '--- "a/caf\\303\\251 \\"q\\".txt"', '+++ "b/caf\\303\\251 \\"q\\".txt"', '@@ -1 +1 @@', '-a', '+b', 'diff --git a/../../etc/passwd b/../../etc/passwd', '--- a/../../etc/passwd', '+++ b/../../etc/passwd', '@@ -1 +1 @@', '-root', '+toor', ''].join('\n');
    const { files } = parsePatch(text, DIFF_LIMITS);
    assert.deepEqual(files.map((file) => file.path), ['café "q".txt', '../../etc/passwd']);
  });

  it('takes a blank line inside a hunk as a context line whose trailing space was cut', () => {
    const file = only(['--- a', '+++ a', '@@ -1,3 +1,3 @@', ' one', '', '-two', '+three', ''].join('\n'));
    assert.deepEqual(shape(file), [' one', ' ', '-two', '+three']);
  });

  it('treats CRLF line ends as ends of lines and drops the carriage return', () => {
    const file = only('--- a\r\n+++ a\r\n@@ -1,2 +1,2 @@\r\n one\r\n-two\r\n+three\r\n');
    assert.deepEqual(shape(file), [' one', '-two', '+three']);
    assert.equal(file.path, 'a');
  });

  it('marks the missing newline on the right side of a hunk and after its end', () => {
    const file = only(['--- a', '+++ a', '@@ -1,2 +1,2 @@', ' one', '-two', '\\ No newline at end of file', '+two', '\\ No newline at end of file', ''].join('\n'));
    assert.deepEqual(shape(file), [' one', '-two [no newline]', '+two [no newline]']);
  });

  it('does not take a removed line that looks like a header for a header', () => {
    const file = only(['--- a', '+++ a', '@@ -1,2 +1,1 @@', '--- not a header', '-gone', '+++ not a header either', ''].join('\n'));
    assert.deepEqual(shape(file), ['--- not a header', '-gone', '+++ not a header either']);
    assert.deepEqual([file.removed, file.added], [2, 1]);
  });
});

describe('parsePatch on malformed and hostile input', () => {
  it('survives empty input, garbage and binary noise', () => {
    assert.deepEqual(parsePatch('', DIFF_LIMITS).files, []);
    assert.deepEqual(parsePatch('not a diff\nat all\n\n\n', DIFF_LIMITS).files, []);
    assert.doesNotThrow(() => parsePatch(Buffer.from(Array.from({ length: 5000 }, (_, index) => (index * 37) % 256)).toString('utf8'), DIFF_LIMITS));
  });

  it('closes a hunk that has fewer lines than it claims when the next header arrives', () => {
    const { files } = parsePatch(['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1,5 +1,5 @@', ' one', '-two', 'diff --git a/y b/y', '--- a/y', '+++ b/y', '@@ -1 +1 @@', '-a', '+b', ''].join('\n'), DIFF_LIMITS);
    assert.deepEqual(files.map((file) => [file.path, file.removed, file.added]), [['x', 1, 0], ['y', 1, 1]]);
  });

  it('ignores lines past what a hunk claims instead of attaching them', () => {
    const file = only(['--- a', '+++ a', '@@ -1 +1 @@', '-a', '+b', '+extra', '-more', ''].join('\n'));
    assert.deepEqual(shape(file), ['-a', '+b']);
  });

  it('ignores a hunk header with absurd numbers', () => {
    const file = only(['--- a', '+++ a', '@@ -99999999999999999999 +1 @@', '-a', ''].join('\n'));
    assert.equal(file.hunks.length, 0);
  });

  it('names a file without a usable header "(unknown path)" instead of failing', () => {
    const { files } = parsePatch('@@ -1 +1 @@\n-a\n+b\n', DIFF_LIMITS);
    assert.deepEqual(files.map((file) => [file.path, file.added]), [['(unknown path)', 1]]);
  });

  it('does not run away on a header with thousands of spaces and quotes', () => {
    const started = Date.now();
    parsePatch(`diff --git ${'a '.repeat(3000)}\n${'"'.repeat(5000)}\n`, DIFF_LIMITS);
    parsePatch(`diff --git "${'\\'.repeat(5000)}\n`, DIFF_LIMITS);
    assert.ok(Date.now() - started < 2000);
  });

  it('marks a file over the line limit "too_large" and still counts it', () => {
    const body = Array.from({ length: 5000 }, (_, index) => `+line ${String(index)}`).join('\n');
    const file = only(`diff --git a/big b/big\nnew file mode 100644\n--- /dev/null\n+++ b/big\n@@ -0,0 +1,5000 @@\n${body}\n`);
    assert.deepEqual([file.hidden, file.added, file.removed, file.hunks.length, file.path], ['too_large', 5000, 0, 0, 'big']);
  });

  it('marks a file over the byte limit too large, even when it is one single line', () => {
    const file = only(`--- a\n+++ a\n@@ -1 +1 @@\n-x\n+${'y'.repeat(300_000)}\n`);
    assert.deepEqual([file.hidden, file.added, file.removed], ['too_large', 1, 1]);
  });

  it('stops storing lines when the response budget is spent and names later files over_budget with counts', () => {
    const limits: DiffLimits = { ...DIFF_LIMITS, maxTotalLines: 150 };
    const hunk = (name: string): string => `--- ${name}\n+++ ${name}\n@@ -0,0 +1,100 @@\n${Array.from({ length: 100 }, () => '+x').join('\n')}\n`;
    const { files, added } = parsePatch(['a', 'b', 'c'].map(hunk).join(''), limits);
    assert.deepEqual(files.map((file) => [file.path, file.hidden, file.added]), [['a', null, 100], ['b', 'over_budget', 100], ['c', 'over_budget', 100]]);
    assert.equal(added, 300);
  });

  it('lists at most maxFiles files, counts the rest as omitted and keeps the totals', () => {
    const text = Array.from({ length: 12 }, (_, index) => `--- f${String(index)}\n+++ f${String(index)}\n@@ -1 +1 @@\n-a\n+b\n`).join('');
    const result = parsePatch(text, { ...DIFF_LIMITS, maxFiles: 5 });
    assert.deepEqual([result.files.length, result.omittedFiles, result.added, result.removed], [5, 7, 12, 12]);
  });

  it('works through hundreds of thousands of lines in linear time', () => {
    const lines = (count: number): string => `--- a\n+++ a\n@@ -0,0 +1,${String(count)} @@\n${'+some line of text\n'.repeat(count)}`;
    const time = (count: number): number => {
      const started = process.hrtime.bigint();
      const result = parsePatch(lines(count), BIG);
      assert.equal(result.added, count);
      return Number(process.hrtime.bigint() - started) / 1e6;
    };
    time(1000);
    const small = Math.max(time(100_000), 1);
    const large = time(800_000);
    assert.ok(large < 4000, `${String(large)} ms for 800000 lines`);
    assert.ok(large / small < 24, `eight times the lines took ${String(large / small)} times as long`);
  });

  it('ignores GIT binary patch data without storing it', () => {
    const data = Array.from({ length: 2000 }, () => 'zcmZ?wbhEHbWMyCwWMyCw').join('\n');
    const { files } = parsePatch(`diff --git a/x.bin b/x.bin\nnew file mode 100644\nindex 0000000..1111111\nGIT binary patch\nliteral 20\n${data}\n\nliteral 0\nHcmV?d00001\n\ndiff --git a/y b/y\n--- a/y\n+++ b/y\n@@ -1 +1 @@\n-a\n+b\n`, DIFF_LIMITS);
    assert.deepEqual(files.map((file) => [file.path, file.hidden, file.status]), [['x.bin', 'binary', 'added'], ['y', null, 'modified']]);
  });
});
