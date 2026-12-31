import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { doneMessage, goPlan, missingField, planFor, sendBackPlan, startPlan, stopPlan, type ActionPlan } from './actions.js';
import { first, launch, task, view } from './test-fixtures.js';
import { lastLaunchNote, turnItems } from './turn.js';

const APPLIED = { runId: 'worker-1', appliedAt: '2026-12-01T10:00:00Z', files: 2 };

function planOf(v: ReturnType<typeof view>, index = 0): ActionPlan {
  const item = turnItems(v)[index];
  assert.ok(item);
  const plan = planFor(v, item);
  assert.ok(plan, item.key);
  return plan;
}

describe('action plans', () => {
  it('approve needs a name and a reason, shows what the approval binds, and sends only those', () => {
    const pending = task('T-3', { status: 'pending_approval', title: 'Validate', allow: ['src/a.ts'], protect: ['src/core.ts'], raw: { context: 'briefs/T-3.context.json', checks: 'briefs/T-3.checks.json' } });
    const plan = planOf(view({ tasks: [pending] }));
    assert.deepEqual([plan.kind, plan.path, plan.fields, plan.confirm], ['approve', 'tasks/T-3/approve', ['by', 'reason'], true]);
    const binds = plan.binds.join('\n');
    for (const fact of ['Task T-3: Validate', 'Brief: briefs/T-3.md', 'Context manifest: briefs/T-3.context.json', 'Checks manifest: briefs/T-3.checks.json', 'Allowed paths: src/a.ts', 'Protected paths: src/core.ts']) {
      assert.match(binds, new RegExp(fact.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'u'));
    }
    assert.deepEqual(plan.body({ by: ' ivo ', reason: 'ok', verdict: 'ignored' }), { by: 'ivo', reason: 'ok' });
    assert.equal(missingField(plan, { by: 'ivo' }), 'Note for the record is required.');
    assert.equal(missingField(plan, { by: '  ', reason: 'ok' }), 'Your name is required.');
    assert.equal(missingField(plan, { by: 'ivo', reason: 'ok' }), null);
    assert.equal(plan.note, 'Brief, checks and allowed paths read and agreed.');
  });

  it('a stale approval and a blocked task without a dependency both offer approve again', () => {
    const stale = task('T-1', { status: 'stale_approval' });
    assert.deepEqual([planOf(view({ tasks: [stale] })).key, planOf(view({ tasks: [stale] })).label], ['reapprove:T-1', 'Approve again…']);
    const blocked = view({ tasks: [task('T-2', { status: 'blocked', blockedBy: [] })] });
    assert.equal(planOf(blocked).kind, 'approve');
    const waiting = view({ tasks: [task('T-2', { status: 'blocked', blockedBy: ['T-1'] })] });
    assert.equal(planFor(waiting, first(turnItems(waiting))), null, 'a task blocked by a dependency has nothing to confirm');
  });

  it('apply sends the run of the finished launch and only the name', () => {
    const done = launch('T-2', { state: 'finished', outcome: 'completed', runId: 'worker-9', worker: 'qwen' });
    const plan = planOf(view({ tasks: [task('T-2')], launches: [done] }));
    assert.deepEqual([plan.kind, plan.path, plan.fields], ['apply', 'tasks/T-2/apply', ['by']]);
    assert.deepEqual(plan.body({ by: 'ivo' }), { runId: 'worker-9', by: 'ivo' });
    assert.match(plan.binds.join('\n'), /Run worker-9 by worker qwen/);
  });

  it('review needs a verdict and a name, the evidence file is optional; stale review says it replaces the old one', () => {
    const plan = planOf(view({ tasks: [task('T-2', { applied: APPLIED, allow: ['src/a.ts'] })] }));
    assert.deepEqual([plan.kind, plan.fields], ['review', ['verdict', 'evidence', 'by']]);
    assert.equal(missingField(plan, { by: 'ivo', evidence: '' }), 'Choose a verdict.');
    assert.equal(missingField(plan, { verdict: 'accepted', by: 'ivo', evidence: '' }), null);
    assert.deepEqual(plan.body({ verdict: 'accepted', evidence: ' docs/r.md ', by: 'ivo' }), { verdict: 'accepted', evidence: 'docs/r.md', by: 'ivo' });
    assert.deepEqual(plan.body({ verdict: 'accepted', evidence: '  ', by: 'ivo' }), { verdict: 'accepted', by: 'ivo' });
    assert.match(plan.binds.join('\n'), /Applied run worker-1 \(2 files/);
    const stale = planOf(view({ tasks: [task('T-2', { status: 'stale', applied: APPLIED })] }));
    assert.equal(stale.key, 'stale:T-2');
    assert.match(stale.binds.join('\n'), /replaces that review/);
  });

  it('start has no form, sends the worker the task prefers, and nothing when it has none', () => {
    const v = (worker: string | null): ReturnType<typeof view> => view({ tasks: [task('T-2', { worker })], next: { action: 'ready', taskId: 'T-2' } });
    const preferred = planOf(v('qwen'));
    assert.deepEqual([preferred.kind, preferred.confirm, preferred.fields, preferred.label], ['start', false, [], 'Start worker qwen']);
    assert.deepEqual(preferred.body({}), { worker: 'qwen' });
    assert.deepEqual(planOf(v(null)).body({}), {});
  });

  it('offers the configured workers on start, go and send-back, with the task or default worker selected', () => {
    const workers = {
      qwen: { provider: 'p', model: 'qwen3' },
      muse: { provider: 'p', model: 'muse', isDefault: true },
    };
    const v = view({ workers });
    const started = startPlan(task('T'), null, v);
    assert.deepEqual(started.workerChoice?.options.map((option) => option.value), ['qwen', 'muse']);
    assert.equal(started.workerChoice.value, 'muse');
    assert.equal(missingField(started, {}), null);
    assert.deepEqual(started.body({}), { worker: 'muse' });
    assert.deepEqual(started.body({ worker: 'qwen' }), { worker: 'qwen' });
    assert.equal(startPlan(task('T', { worker: 'qwen' }), null, v).workerChoice?.value, 'qwen');
    assert.deepEqual(goPlan(task('T', { status: 'pending_approval' }), false, v).body({ by: 'ivo', reason: 'ok', worker: 'qwen' }), { by: 'ivo', reason: 'ok', worker: 'qwen' });
    assert.deepEqual(sendBackPlan(task('T'), 'worker-1', v).body({ by: 'ivo', remark: 'fix', worker: 'qwen' }), { runId: 'worker-1', by: 'ivo', remark: 'fix', worker: 'qwen' });
    const noDefault = startPlan(task('T'), null, view({ workers: { qwen: workers.qwen, muse: { provider: 'p', model: 'muse' } } }));
    assert.equal(noDefault.workerChoice?.value, '');
    assert.equal(missingField(noDefault, {}), 'Choose a worker.');
    assert.deepEqual(noDefault.body({}), {});
  });

  it('accepting a feature lists the accepted tasks and needs a name and a reason', () => {
    const tasks = [task('A', { status: 'accepted' }), task('B', { status: 'accepted', order: 2 })];
    const plan = planOf(view({ tasks, features: { feat: { accepted: false, stale: false, eligible: true } } }));
    assert.deepEqual([plan.kind, plan.path, plan.fields], ['accept-feature', 'features/feat/accept', ['by', 'reason']]);
    assert.match(plan.binds.join('\n'), /Accepted tasks: A, B/);
  });

  it('stop confirms, names the launch and sends an empty body', () => {
    const plan = stopPlan(launch('T-2', { id: 'launch-abc', worker: 'qwen', runId: 'worker-9' }));
    assert.deepEqual([plan.kind, plan.path, plan.confirm, plan.fields, plan.body({})], ['stop', 'launches/launch-abc/stop', true, [], {}]);
    assert.match(plan.binds.join('\n'), /run worker-9/);
  });

  it('encodes ids in route paths', () => {
    const plan = planOf(view({ tasks: [task('a/b c', { status: 'pending_approval' })] }));
    assert.equal(plan.path, 'tasks/a%2Fb%20c/approve');
  });

  it('says what happened, with the name when there is one', () => {
    const plan = planOf(view({ tasks: [task('T-3', { status: 'pending_approval' })] }));
    assert.equal(doneMessage(plan, 'ivo'), 'Approved T-3 as ivo.');
    assert.equal(doneMessage(plan, undefined), 'Approved T-3.');
  });
});

describe('what the last launch ended with', () => {
  const t = task('T-2');
  it('quotes the launcher error and its message, or the failed outcome, and nothing for a good run', () => {
    const failed = launch('T-2', { state: 'finished', errorCode: 'WORKER_PREFLIGHT_FAILED', errorMessage: 'no key' });
    assert.equal(lastLaunchNote(view({ launches: [failed] }), t), ' The last launch ended with WORKER_PREFLIGHT_FAILED: no key');
    assert.equal(lastLaunchNote(view({ launches: [launch('T-2', { state: 'finished', errorCode: 'X' })] }), t), ' The last launch ended with X');
    assert.equal(lastLaunchNote(view({ launches: [launch('T-2', { state: 'finished', outcome: 'timeout' })] }), t), ' The last run ended with outcome timeout.');
    assert.equal(lastLaunchNote(view({ launches: [launch('T-2', { state: 'finished', outcome: 'completed' })] }), t), '');
    assert.equal(lastLaunchNote(view({ launches: [launch('T-2', { state: 'running' })] }), t), '');
    assert.equal(lastLaunchNote(view(), t), '');
  });
});
