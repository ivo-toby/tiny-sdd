import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DiffFile, DiffHunk, DiffLine } from '../../../src/diff/contract.js';
import { placeAnnotations, unplacedAnnotations, type DiffAnnotation } from './annotations.js';
import { findingAnnotations } from './findings.js';
import type { ReviewFinding, ReviewLoopView } from '../../../src/api/review-contract.js';
import { fetchSize, gapsOf, rowsOf, splitRows, visibleLines } from './model.js';
import { changesPath, defaultScope, formatHash, parseChangesRoute, parseHash } from './paths.js';
import { task } from '../test-fixtures.js';
import { featuresWithChanges, runOfTask } from './subject.js';

function line(kind: DiffLine['kind'], oldNo: number | null, newNo: number | null, text: string): DiffLine {
  return { kind, oldNo, newNo, text };
}

function hunk(old: readonly [number, number], next: readonly [number, number], lines: DiffLine[]): DiffHunk {
  return { oldStart: old[0], oldLines: old[1], newStart: next[0], newLines: next[1], section: '', lines };
}

function file(hunks: readonly DiffHunk[], status: DiffFile['status'] = 'modified'): DiffFile {
  return { path: 'src/a.ts', oldPath: null, status, scope: 'allowed', modeChange: null, added: 1, removed: 1, hidden: null, hunks };
}

/** Lines 10-14 changed (3 context each side), then 40-42 with a pure deletion that moves the numbering by one. */
const TWO = file([
  hunk([7, 6], [7, 6], [line('context', 7, 7, 'a'), line('context', 8, 8, 'b'), line('context', 9, 9, 'c'), line('del', 10, null, 'old'), line('add', null, 10, 'new'), line('context', 11, 11, 'd'), line('context', 12, 12, 'e')]),
  hunk([40, 3], [40, 2], [line('context', 40, 40, 'x'), line('del', 41, null, 'gone'), line('context', 42, 41, 'y')]),
]);

describe('gapsOf', () => {
  it('finds the stretch before, between and after the hunks, with the numbering offset of each', () => {
    assert.deepEqual(gapsOf(TWO), [
      { index: 0, from: 1, count: 6, offset: 0 },
      { index: 1, from: 13, count: 27, offset: 0 },
      { index: 2, from: 42, count: null, offset: -1 },
    ]);
  });

  it('leaves out empty stretches and every stretch of an added, deleted or hidden file', () => {
    const top = file([hunk([1, 2], [1, 2], [line('context', 1, 1, 'a'), line('del', 2, null, 'b'), line('add', null, 2, 'c')])]);
    assert.deepEqual(gapsOf(top).map((gap) => gap.index), [1]);
    assert.deepEqual(gapsOf(file(TWO.hunks, 'added')), []);
    assert.deepEqual(gapsOf(file(TWO.hunks, 'deleted')), []);
    assert.deepEqual(gapsOf({ ...TWO, hidden: 'too_large' }), []);
  });

  it('puts a hunk that only removes lines after the line its header names (git writes +4,0 for that)', () => {
    const removal = file([hunk([5, 2], [4, 0], [line('del', 5, null, 'a'), line('del', 6, null, 'b')]), hunk([20, 1], [18, 1], [line('context', 20, 18, 'z')])]);
    assert.deepEqual(gapsOf(removal).map((gap) => [gap.from, gap.count, gap.offset]), [[1, 4, 0], [5, 13, -2], [19, null, -2]]);
  });
});

describe('rowsOf', () => {
  it('puts a gap row before each hunk head and one after the last hunk', () => {
    const rows = rowsOf(TWO, new Map());
    assert.deepEqual(rows.map((row) => row.kind), ['gap', 'head', ...Array.from({ length: 7 }, () => 'line'), 'gap', 'head', 'line', 'line', 'line', 'gap']);
  });

  it('shows fetched lines first, numbered on both sides, and keeps a row for what is left', () => {
    const rows = rowsOf(TWO, new Map([[1, { lines: ['m1', 'm2'], done: false }]]));
    const shown = rows.flatMap((row) => (row.kind === 'line' && row.line.newNo !== null && row.line.newNo >= 13 && row.line.newNo <= 14 ? [row.line] : []));
    assert.deepEqual(shown, [line('context', 13, 13, 'm1'), line('context', 14, 14, 'm2')]);
    const gap = rows.find((row) => row.kind === 'gap' && row.gap.index === 1);
    assert.deepEqual(gap?.kind === 'gap' ? [gap.remaining, gap.loaded] : null, [25, 2]);
  });

  it('numbers fetched lines after a deletion with the shifted old side, and ends at the end of the file', () => {
    const rows = rowsOf(TWO, new Map([[2, { lines: ['t1'], done: true }]]));
    const tail = rows.slice(-2);
    assert.deepEqual(tail.map((row) => row.kind), ['line', 'end']);
    assert.deepEqual(tail[0]?.kind === 'line' ? tail[0].line : null, line('context', 43, 42, 't1'));
  });

  it('drops the gap row once the whole stretch was fetched', () => {
    const rows = rowsOf(TWO, new Map([[0, { lines: ['1', '2', '3', '4', '5', '6'], done: false }]]));
    assert.equal(rows.filter((row) => row.kind === 'gap').length, 2);
  });
});

describe('splitRows', () => {
  it('sets removed and added lines side by side, line by line, and unchanged lines on both sides', () => {
    const rows = splitRows(rowsOf(file([hunk([1, 4], [1, 4], [line('context', 1, 1, 'k'), line('del', 2, null, 'r1'), line('del', 3, null, 'r2'), line('add', null, 2, 'a1'), line('context', 4, 3, 'z')])]), new Map()));
    const pairs = rows.flatMap((row) => (row.kind === 'pair' ? [[row.left?.text ?? null, row.right?.text ?? null]] : []));
    assert.deepEqual(pairs, [['k', 'k'], ['r1', 'a1'], ['r2', null], ['z', 'z']]);
  });

  it('keeps hunk heads and gap rows between the pairs', () => {
    assert.deepEqual(splitRows(rowsOf(TWO, new Map())).filter((row) => row.kind !== 'pair').map((row) => row.kind), ['gap', 'head', 'gap', 'head', 'gap']);
  });
});

describe('fetchSize', () => {
  it('fetches a short stretch whole, a long one a hundred at a time, and the end of a file a hundred at a time', () => {
    assert.equal(fetchSize({ index: 0, from: 1, count: 150, offset: 0 }, 0), 150);
    assert.equal(fetchSize({ index: 0, from: 1, count: 500, offset: 0 }, 0), 100);
    assert.equal(fetchSize({ index: 0, from: 1, count: 500, offset: 0 }, 350), 150);
    assert.equal(fetchSize({ index: 3, from: 1, count: null, offset: 0 }, 0), 100);
  });
});

describe('placeAnnotations', () => {
  const notes: DiffAnnotation[] = [
    { file: 'src/a.ts', line: 10, label: 'major', text: 'check this' },
    { file: 'src/a.ts', line: 10, label: 'minor', text: 'and this' },
    { file: 'src/a.ts', line: 25, label: 'major', text: 'not on the page' },
    { file: 'other.ts', line: 10, label: 'major', text: 'another file' },
  ];

  it('puts a note under the new-side line it names, several under one line, and the rest in a loose list', () => {
    const placed = placeAnnotations(visibleLines(rowsOf(TWO, new Map())), 'src/a.ts', notes);
    assert.deepEqual([...placed.byLine].map(([at, list]) => [at, list.map((note) => note.label)]), [[10, ['major', 'minor']]]);
    assert.deepEqual(placed.loose.map((note) => note.line), [25]);
  });

  it('finds a note again once its line was fetched', () => {
    const rows = rowsOf(TWO, new Map([[1, { lines: Array.from({ length: 13 }, (_, at) => `l${String(at)}`), done: false }]]));
    assert.deepEqual(placeAnnotations(visibleLines(rows), 'src/a.ts', notes).loose, []);
  });

  it('puts a note without a line at the top of its file, and lists a note without a file or for another file apart', () => {
    const more: DiffAnnotation[] = [...notes, { file: 'src/a.ts', line: null, label: 'P2', text: 'whole file' }, { file: null, line: null, label: 'P3', text: 'general' }, { file: 'gone.ts', line: 4, label: 'P1', text: 'not in the diff' }];
    const placed = placeAnnotations(visibleLines(rowsOf(TWO, new Map())), 'src/a.ts', more);
    assert.deepEqual(placed.top.map((note) => note.text), ['whole file']);
    assert.deepEqual(unplacedAnnotations(['src/a.ts', 'other.ts'], more).map((note) => note.text), ['general', 'not in the diff']);
  });

  it('does not place a note on a removed line', () => {
    const placed = placeAnnotations([line('del', 3, null, 'x')], 'f', [{ file: 'f', line: 3, label: 'l', text: 't' }]);
    assert.equal(placed.byLine.size, 0);
    assert.equal(placed.loose.length, 1);
  });
});

describe('addresses', () => {
  it('builds and reads the changes path of a run, a task and a feature', () => {
    assert.equal(changesPath('alpha', { kind: 'run', id: 'worker-1' }), '/p/alpha/r/worker-1/changes');
    assert.equal(changesPath('a b', { kind: 'task', id: 'T/1' }), '/p/a%20b/t/T%2F1/changes');
    assert.deepEqual(parseChangesRoute('alpha', ['f', 'feat-one', 'changes']), { name: 'changes', projectId: 'alpha', subject: { kind: 'feature', id: 'feat-one' } });
    assert.equal(parseChangesRoute('alpha', ['r', 'x']), undefined);
    assert.equal(parseChangesRoute('alpha', ['x', 'y', 'changes']), undefined);
    assert.equal(parseChangesRoute('alpha', ['r', 'x', 'other']), undefined);
    assert.equal(parseChangesRoute('alpha', ['constructor', 'x', 'changes']), undefined);
  });

  it('keeps scope, task and file in the fragment, and reads nothing else from it', () => {
    const hash = formatHash({ scope: 'task', task: 'T-1', file: 'src/a b.ts' });
    assert.deepEqual(parseHash(hash), { scope: 'task', task: 'T-1', file: 'src/a b.ts' });
    assert.deepEqual(parseHash('#scope=other&x=1'), { scope: null, file: null, task: null });
    assert.equal(formatHash({ scope: null, task: null, file: null }), '');
    assert.equal(defaultScope({ kind: 'run', id: 'r' }), 'run');
    assert.equal(defaultScope({ kind: 'task', id: 't' }), 'task');
  });
});

describe('subjects', () => {
  const applied = { runId: 'worker-2', appliedAt: 't', files: 1 };
  const review = { verdict: 'accepted', by: 'x', reviewedAt: 't', current: true, appliedFromRun: { runId: 'worker-3', identical: true } };

  it('takes the applied run of a task, else the run an accepting review recorded', () => {
    assert.equal(runOfTask(task('a', { applied })), 'worker-2');
    assert.equal(runOfTask(task('a', { review })), 'worker-3');
    assert.equal(runOfTask(task('a', { review: { ...review, verdict: 'blocked' } })), null);
    assert.equal(runOfTask(task('a')), null);
  });

  it('lists the features that have a run to show', () => {
    const tasks = [task('1', { feature: 'b', applied }), task('2', { feature: 'a' }), task('3', { feature: 'b', applied }), task('4', { feature: null, applied })];
    assert.deepEqual(featuresWithChanges(tasks), ['b']);
  });
});

describe('findingAnnotations', () => {
  const finding = (id: string, patch: Partial<ReviewFinding> = {}): ReviewFinding => ({ id, class: 'P1', file: 'src/a.ts', line: 3, title: `Problem ${id}`, wrong: 'it adds one too many', expected: 'the sum', why: 'because', ...patch });
  const round = (n: number, runId: string, findings: ReviewFinding[], state: 'done' | 'failed' = 'done'): ReviewLoopView['rounds'][number] => ({ n, runId, state, counts: null, blocking: 0, reportPath: null, startedAt: 'a', finishedAt: 'b', reviewer: 'p/m', verdict: 'findings', summary: 's', findings, failure: null, live: false });
  const loop = (rounds: ReviewLoopView['rounds']): ReviewLoopView => ({ taskId: 'T', mode: 'loop', state: 'clean', threshold: 'P2', maxRounds: 3, round: rounds.length, runId: 'r2', rounds, reason: null, autoAccept: { requested: false, applied: false, note: null }, verification: null, updatedAt: 'x' });

  it('labels each finding of the run\'s own round with its class and keeps file and line as they are', () => {
    const notes = findingAnnotations(loop([round(1, 'r1', [finding('F1')]), round(2, 'r2', [finding('F2', { class: 'P3', line: null }), finding('F3', { file: null, line: null, class: 'P2' })])]), 'r2');
    assert.deepEqual(notes.map((note) => [note.file, note.line, note.label]), [['src/a.ts', null, 'P3'], [null, null, 'P2']]);
    assert.match(notes[0]?.text ?? '', /^F2 Problem F2\. it adds one too many Expected: the sum$/u);
  });

  it('shows nothing for a run without a finished round, or without a loop', () => {
    assert.deepEqual(findingAnnotations(null, 'r1'), []);
    assert.deepEqual(findingAnnotations(loop([round(1, 'r1', [finding('F1')], 'failed')]), 'r1'), []);
    assert.deepEqual(findingAnnotations(loop([round(1, 'r1', [finding('F1')])]), 'other'), []);
  });
});
