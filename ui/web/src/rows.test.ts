import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { first, launch, task, view } from './test-fixtures.js';
import { launchPill, stageSummary, statusPill, taskPill, taskRows, type TaskRow } from './rows.js';
import { turnItems } from './turn.js';

describe('statusPill', () => {
  it('maps every status the CLI reports', () => {
    const expected: Record<string, [string, string]> = {
      pending_approval: ['turn', 'waits for you'],
      stale_approval: ['turn', 'waits for you'],
      ready: ['ready', 'ready'],
      blocked: ['blocked', 'blocked'],
      accepted: ['ok', 'accepted'],
      stale: ['stale', 'stale'],
      closed: ['muted', 'closed'],
      superseded: ['muted', 'superseded'],
    };
    for (const [status, [tone, label]] of Object.entries(expected)) {
      assert.deepEqual(statusPill(status), { tone, label }, status);
    }
  });

  it('shows a status it does not know as it is, in a quiet pill', () => {
    assert.deepEqual(statusPill('quarantined'), { tone: 'muted', label: 'quarantined' });
  });
});

describe('taskPill', () => {
  it('shows running over anything else', () => {
    const t = task('T-1', { status: 'pending_approval' });
    const v = view({ tasks: [t], launches: [launch('T-1')] });
    assert.deepEqual(taskPill(t, v, turnItems(v)), { tone: 'running', label: 'running' });
  });

  it('shows a ready task with an unreviewed applied run as waiting for the operator', () => {
    const t = task('T-1', { applied: { runId: 'r', appliedAt: '2026-12-01T10:00:00Z', files: 1 } });
    const v = view({ tasks: [t] });
    assert.deepEqual(taskPill(t, v, turnItems(v)), { tone: 'turn', label: 'waits for you' });
  });

  it('keeps stale as stale, and a plain ready task as ready', () => {
    const stale = task('S', { status: 'stale' });
    const ready = task('R', { order: 2 });
    const v = view({ tasks: [stale, ready] });
    assert.equal(taskPill(stale, v, turnItems(v)).label, 'stale');
    assert.equal(taskPill(ready, v, turnItems(v)).label, 'ready');
  });
});

describe('taskRows', () => {
  it('sorts your turn, running, ready, blocked, accepted, closed', () => {
    const tasks = [
      task('closed', { status: 'closed', order: 1 }),
      task('accepted', { status: 'accepted', order: 2 }),
      task('blocked', { status: 'blocked', blockedBy: ['pending'], order: 3 }),
      task('ready', { order: 4 }),
      task('running', { order: 5 }),
      task('pending', { status: 'pending_approval', order: 6 }),
      task('stale', { status: 'stale', order: 7 }),
    ];
    const rows = taskRows(view({ tasks, launches: [launch('running')] }));
    assert.deepEqual(rows.map((row) => row.task.id), ['pending', 'stale', 'running', 'ready', 'blocked', 'accepted', 'closed']);
  });

  it('keeps the dependency order inside a group and breaks ties by id', () => {
    const tasks = [task('b', { order: 2 }), task('a', { order: 2 }), task('c', { order: 1 })];
    assert.deepEqual(taskRows(view({ tasks })).map((row) => row.task.id), ['c', 'a', 'b']);
  });

  it('carries the running launch, the worker and what the task waits for', () => {
    const tasks = [task('T-1', { worker: 'preferred' }), task('T-2', { status: 'blocked', blockedBy: ['T-1'], order: 2 }), task('T-3', { status: 'closed', blockedBy: ['T-1'], order: 3 })];
    const rows = taskRows(view({ tasks, launches: [launch('T-1', { worker: 'actual' })] }));
    const byId = (id: string): TaskRow => first(rows.filter((row) => row.task.id === id));
    assert.equal(byId('T-1').worker, 'actual');
    assert.equal(byId('T-1').launch?.worker, 'actual');
    assert.deepEqual(byId('T-2').waitsFor, ['T-1']);
    assert.deepEqual(byId('T-3').waitsFor, [], 'a closed task waits for nothing');
    assert.equal(byId('T-2').launch, null);
  });

  it('uses the newest launch of a task and only an unfinished one counts as running', () => {
    const old = launch('T-1', { id: 'launch-old', state: 'finished', startedAt: '2026-12-01T09:00:00.000Z', outcome: 'completed', runId: 'r1' });
    const newer = launch('T-1', { id: 'launch-new', startedAt: '2026-12-01T10:00:00.000Z' });
    const row = first(taskRows(view({ tasks: [task('T-1')], launches: [old, newer] })));
    assert.equal(row.launch?.id, 'launch-new');
  });
});

describe('stageSummary', () => {
  it('counts by group and leaves empty groups out', () => {
    const tasks = [task('a', { status: 'accepted' }), task('b', { status: 'accepted', order: 2 }), task('c', { status: 'pending_approval', order: 3 }), task('d', { order: 4 })];
    const rows = taskRows(view({ tasks }));
    assert.deepEqual(stageSummary(rows).map((stage) => `${String(stage.count)} ${stage.label}`), ['2 accepted', '1 waiting for you', '1 ready']);
    assert.deepEqual(stageSummary([]), []);
  });
});

describe('launchPill', () => {
  it('maps the launch states and outcomes', () => {
    assert.equal(launchPill(launch('T', { state: 'running' })).tone, 'running');
    assert.equal(launchPill(launch('T', { state: 'starting' })).tone, 'running');
    assert.equal(launchPill(launch('T', { state: 'stopping' })).tone, 'running');
    assert.deepEqual(launchPill(launch('T', { state: 'interrupted' })), { tone: 'blocked', label: 'interrupted' });
    assert.deepEqual(launchPill(launch('T', { state: 'finished', outcome: 'completed' })), { tone: 'ready', label: 'completed' });
    assert.deepEqual(launchPill(launch('T', { state: 'finished', outcome: 'stopped' })), { tone: 'muted', label: 'stopped' });
    assert.deepEqual(launchPill(launch('T', { state: 'finished', outcome: 'scope_violation' })), { tone: 'blocked', label: 'scope_violation' });
    assert.deepEqual(launchPill(launch('T', { state: 'finished', errorCode: 'X' })), { tone: 'blocked', label: 'launch failed' });
    assert.deepEqual(launchPill(launch('T', { state: 'finished' })), { tone: 'muted', label: 'finished' });
  });
});
