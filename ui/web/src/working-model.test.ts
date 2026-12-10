import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EventRow } from './run-rows.js';
import { at, first, launch, reviewed, reviewLoop, reviewSettings, task, view } from './test-fixtures.js';
import { nowOfRow, sinceText, workingParts } from './working-model.js';

const APPROVAL = { by: 'ivo', reason: 'ok', approvedAt: '2026-12-01T09:00:00.000Z', current: true };
const READY = { approval: APPROVAL };

function summary(tasks: ReturnType<typeof task>[], launches: ReturnType<typeof launch>[] = [], loops: ReturnType<typeof reviewLoop>[] = []): string[] {
  return workingParts(reviewed(reviewSettings(), loops, { tasks, launches })).map((part) => `${part.taskId}: ${part.sentence}`);
}

describe('workingParts: which parts have a model working on them', () => {
  it('lists nothing while nobody works', () => {
    assert.deepEqual(summary([task('A', READY), task('B', { status: 'pending_approval' })]), []);
  });

  it('says a worker builds the part, with the run to watch and the start of the launch', () => {
    const parts = workingParts(view({ tasks: [task('A', READY)], launches: [launch('A', { runId: 'worker-r1', startedAt: '2026-12-01T10:00:00.000Z' })] }));
    assert.equal(parts.length, 1);
    const part = first(parts);
    assert.deepEqual(part.watch, { kind: 'run', runId: 'worker-r1' });
    assert.equal(part.since, '2026-12-01T10:00:00.000Z');
    assert.equal(part.sentence, 'A worker is building this part.');
  });

  it('has nothing to watch before the run folder exists, and a stopping worker says so', () => {
    const pending = workingParts(view({ tasks: [task('A', READY)], launches: [launch('A')] }));
    assert.equal(first(pending).watch, null);
    assert.deepEqual(summary([task('A', READY)], [launch('A', { state: 'stopping' })]), ['A: The worker is being stopped.']);
  });

  it('says a worker fixes what the reviewer found while the loop revises, with or without a launch yet', () => {
    const t = task('A', READY);
    const loop = reviewLoop('A', 'awaiting_run');
    assert.deepEqual(summary([t], [launch('A', { runId: 'worker-r2' })], [loop]), ['A: A worker is fixing what the reviewer found.']);
    assert.deepEqual(summary([t], [], [loop]), ['A: A worker is fixing what the reviewer found.']);
  });

  it('says the reviewer reads the result with the round, and offers that round to watch', () => {
    const t = task('A', { ...READY, applied: { runId: 'worker-r1', appliedAt: '2026-12-01T10:06:00.000Z', files: 1 } });
    const parts = workingParts(reviewed(reviewSettings(), [reviewLoop('A', 'reviewing', { round: 2 })], { tasks: [t] }));
    assert.equal(first(parts).sentence, 'The reviewer is reading the result (round 2).');
    assert.deepEqual(first(parts).watch, { kind: 'review', round: 2 });
  });

  it('says the result is being checked, and accepted, without anything to watch', () => {
    const t = task('A', READY);
    assert.deepEqual(summary([t], [], [reviewLoop('A', 'verifying')]), ['A: The result is being checked.']);
    assert.deepEqual(summary([t], [], [reviewLoop('A', 'accepting')]), ['A: The result is being accepted by itself.']);
    assert.equal(workingParts(reviewed(reviewSettings(), [reviewLoop('A', 'verifying')], { tasks: [t] })).at(0)?.watch, null);
  });

  it('does not list a part whose reviewer only starts soon, one that waits for the operator, or one that is closed', () => {
    const finished = launch('A', { state: 'finished', outcome: 'completed', runId: 'worker-r1', finishedAt: '2026-12-01T10:05:00.000Z' });
    assert.deepEqual(summary([task('A', READY)], [finished]), []);
    assert.deepEqual(summary([task('B', { status: 'pending_approval' })], [launch('B')]), []);
    assert.deepEqual(summary([task('C', { status: 'closed' })], [launch('C')]), []);
    assert.deepEqual(summary([task('A', READY)], [], [reviewLoop('A', 'clean')]), []);
  });

  it('lists the working parts in the order the parts run, and gives another key to another run', () => {
    const tasks = [task('B', { ...READY, order: 2 }), task('A', { ...READY, order: 1 })];
    const firstRun = workingParts(view({ tasks, launches: [launch('B', { runId: 'r-1' }), launch('A', { runId: 'r-2' })] }));
    assert.deepEqual(firstRun.map((part) => part.taskId), ['A', 'B']);
    const next = workingParts(view({ tasks, launches: [launch('B', { runId: 'r-3' })] }));
    assert.notEqual(at(next, 0).key, at(firstRun, 1).key);
  });
});

describe('sinceText', () => {
  const start = '2026-12-01T10:00:00.000Z';
  const at = (minutes: number): number => Date.parse(start) + minutes * 60_000;
  it('counts whole minutes, and hours from sixty', () => {
    assert.equal(sinceText(start, at(0.5)), 'for less than a minute');
    assert.equal(sinceText(start, at(4.9)), 'for 4 min');
    assert.equal(sinceText(start, at(65)), 'for 1 h 05 min');
    assert.equal(sinceText(start, at(-3)), 'for less than a minute');
  });
  it('says nothing when the time is unknown', () => {
    assert.equal(sinceText(null, 0), null);
    assert.equal(sinceText('yesterday', 0), null);
  });
});

function row(patch: Partial<EventRow>): EventRow {
  return { index: 1, time: null, label: 'Tool', tone: 'tool', group: 'tools', summary: 'read', detail: null, pill: null, full: null, ...patch };
}

describe('nowOfRow', () => {
  it('says what the newest row is, in a line', () => {
    assert.equal(nowOfRow(null), null);
    assert.equal(nowOfRow(row({ detail: 'src/a.ts' })), 'Now: using read src/a.ts');
    assert.equal(nowOfRow(row({ tone: 'result', detail: 'read' })), 'Now: got a result from read');
    assert.equal(nowOfRow(row({ tone: 'quiet' })), 'Now: thinking');
    assert.equal(nowOfRow(row({ tone: 'text', summary: '  I will change\nthe bound ' })), 'Now: I will change the bound');
    assert.equal(nowOfRow(row({ tone: 'text', summary: '' })), null);
  });
  it('shortens a long line', () => {
    const text = nowOfRow(row({ tone: 'text', summary: 'x'.repeat(200) })) ?? '';
    assert.ok(text.length < 100 && text.endsWith('…'));
  });
});
