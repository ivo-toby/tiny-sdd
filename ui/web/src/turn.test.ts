import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { first, launch, task, view } from './test-fixtures.js';
import { turnItems, yourTurnCount } from './turn.js';

const P = 'tinysdd --project /work/demo';

describe('turnItems', () => {
  it('asks for approval of a pending task with the exact command', () => {
    const items = turnItems(view({ tasks: [task('T-003', { status: 'pending_approval' })] }));
    assert.equal(items.length, 1);
    const item = first(items);
    assert.equal(item.kind, 'approve');
    assert.equal(item.title, 'Approve task T-003');
    assert.equal(item.command, `${P} task approve --id T-003 --by <you> --reason "<why>"`);
  });

  it('asks for a new approval when the approval is stale', () => {
    const stale = task('T-1', { status: 'stale_approval', approval: { by: 'ivo', reason: 'ok', approvedAt: '2026-12-01T10:00:00Z', current: false } });
    const item = first(turnItems(view({ tasks: [stale] })));
    assert.equal(item.kind, 'reapprove');
    assert.equal(item.title, 'Approve task T-1 again');
    assert.match(item.detail, /ivo/);
    assert.equal(item.command, `${P} task approve --id T-1 --by <you> --reason "<why>"`);
  });

  it('asks for a review of an applied run that has none', () => {
    const applied = task('T-002', { applied: { runId: 'worker-1', appliedAt: '2026-12-01T10:00:00Z', files: 2 } });
    const item = first(turnItems(view({ tasks: [applied] })));
    assert.equal(item.kind, 'review');
    assert.equal(item.title, 'Review the applied run of T-002');
    assert.equal(item.command, `${P} task review --id T-002 --verdict <accepted|revision|blocked> --evidence <path> --by <you>`);
  });

  it('does not ask for a review once the task has one', () => {
    const reviewed = task('T-2', {
      applied: { runId: 'worker-1', appliedAt: '2026-12-01T10:00:00Z', files: 2 },
      review: { verdict: 'revision', by: 'ivo', reviewedAt: '2026-12-01T11:00:00Z', current: null, appliedFromRun: null },
    });
    assert.deepEqual(turnItems(view({ tasks: [reviewed] })), []);
  });

  it('asks to apply a finished, completed run that is not applied yet', () => {
    const finished = launch('T-2', { state: 'finished', outcome: 'completed', runId: 'worker-9', finishedAt: '2026-12-01T10:05:00.000Z' });
    const item = first(turnItems(view({ tasks: [task('T-2')], launches: [finished] })));
    assert.equal(item.kind, 'apply');
    assert.equal(item.command, `${P} task apply --id T-2 --run worker-9 --by <you>`);
  });

  it('does not ask to apply a run that failed, or one that is already applied', () => {
    const failed = launch('T-2', { state: 'finished', outcome: 'failed', runId: 'worker-9' });
    assert.deepEqual(turnItems(view({ tasks: [task('T-2')], launches: [failed] })), []);
    const done = launch('T-2', { state: 'finished', outcome: 'completed', runId: 'worker-9' });
    const applied = task('T-2', { applied: { runId: 'worker-9', appliedAt: '2026-12-01T10:00:00Z', files: 1 }, review: { verdict: 'revision', by: 'a', reviewedAt: '2026-12-01T10:00:00Z', current: null, appliedFromRun: null } });
    assert.deepEqual(turnItems(view({ tasks: [applied], launches: [done] })), []);
  });

  it('asks for a review again when an accepted task went stale', () => {
    const item = first(turnItems(view({ tasks: [task('T-5', { status: 'stale' })] })));
    assert.equal(item.kind, 'stale');
    assert.match(item.command, / task review --id T-5 /);
  });

  it('reports a blocked task with the dependency it waits for', () => {
    const item = first(turnItems(view({ tasks: [task('T-004', { status: 'blocked', blockedBy: ['T-001'] })] })));
    assert.equal(item.kind, 'blocked');
    assert.equal(item.title, 'T-004 is blocked: dependency T-001 is not accepted');
    assert.equal(item.command, `${P} status`);
    const many = first(turnItems(view({ tasks: [task('T-9', { status: 'blocked', blockedBy: ['A', 'B'] })] })));
    assert.equal(many.title, 'T-9 is blocked: dependencies A, B are not accepted');
  });

  it('suggests starting a worker for the task the controller names as next', () => {
    const tasks = [task('T-1', { worker: 'qwen coder' }), task('T-2', { order: 2 })];
    const items = turnItems(view({ tasks, next: { action: 'ready', taskId: 'T-1' } }));
    assert.equal(items.length, 1);
    const item = first(items);
    assert.equal(item.kind, 'start');
    assert.equal(item.command, `${P} worker start --task T-1 --worker 'qwen coder'`);
  });

  it('says nothing about a task a worker is running, or tasks that are accepted, closed or superseded', () => {
    const running = launch('T-1');
    const tasks = [
      task('T-1', { status: 'pending_approval' }),
      task('T-2', { status: 'accepted' }),
      task('T-3', { status: 'closed' }),
      task('T-4', { status: 'superseded' }),
      task('T-5', { status: 'brand_new_status' }),
    ];
    assert.deepEqual(turnItems(view({ tasks, launches: [running] })), []);
  });

  it('offers a feature for acceptance only when all its open tasks are accepted and the feature is not', () => {
    const tasks = [task('A', { status: 'accepted' }), task('B', { status: 'accepted', order: 2 }), task('C', { status: 'closed', order: 3 })];
    const ready = view({ tasks, features: { feat: { accepted: false, stale: false, eligible: true } } });
    const item = first(turnItems(ready));
    assert.equal(item.kind, 'accept-feature');
    assert.equal(item.title, 'Feature feat is ready to accept');
    assert.equal(item.command, `${P} feature accept --feature feat --by <you> --reason "<why>"`);
    assert.deepEqual(turnItems({ ...ready, features: { feat: { accepted: true, stale: false, eligible: true } } }), []);
    assert.deepEqual(turnItems({ ...ready, features: {} }), [], 'unknown acceptance state offers nothing');
    assert.deepEqual(turnItems({ ...ready, tasks: [...tasks, task('D', { status: 'ready', order: 4 })] }), []);
  });

  it('quotes a project path with spaces', () => {
    const item = first(turnItems(view({ path: "/work/my project's", tasks: [task('T-1', { status: 'pending_approval' })] })));
    assert.match(item.command, /^tinysdd --project '\/work\/my project'\\''s' task approve/);
  });

  it('orders by kind, then by position in the dependency order', () => {
    const tasks = [
      task('B', { status: 'blocked', blockedBy: ['A'], order: 1 }),
      task('P2', { status: 'pending_approval', order: 3 }),
      task('P1', { status: 'pending_approval', order: 2 }),
      task('S', { status: 'stale', order: 4 }),
    ];
    assert.deepEqual(turnItems(view({ tasks })).map((item) => item.key), ['approve:P1', 'approve:P2', 'stale:S', 'blocked:B']);
  });

  it('counts what asks for an action, not the blocked tasks', () => {
    const tasks = [task('B', { status: 'blocked', blockedBy: ['A'] }), task('P', { status: 'pending_approval', order: 2 })];
    assert.equal(yourTurnCount(turnItems(view({ tasks }))), 1);
  });
});
