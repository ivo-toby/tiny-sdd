import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ReviewLoopState, ReviewLoopSummary } from '../../src/api/review-contract.js';
import { planFor, verifyPlan } from './actions.js';
import { isLoopActive, loopLabel, loopOf, roundsWord, verificationLine } from './review-model.js';
import { taskPill, taskRows } from './rows.js';
import { first, launch, task, view } from './test-fixtures.js';
import { turnItems, yourTurnCount } from './turn.js';

const FINISHED = launch('T-1', { state: 'finished', outcome: 'completed', runId: 'worker-9', finishedAt: '2026-12-01T10:05:00.000Z' });
const COUNTS = { P0: 0, P1: 0, P2: 0, P3: 0, P4: 0 };

function loop(state: ReviewLoopState, extra: Partial<ReviewLoopSummary> = {}): ReviewLoopSummary {
  const rounds = [
    { n: 1, runId: 'worker-8', state: 'done' as const, counts: { ...COUNTS, P1: 1 }, blocking: 1, reportPath: 'docs/reviews/T-1/round-1.md' },
    { n: 2, runId: 'worker-9', state: 'done' as const, counts: { ...COUNTS, P1: 2, P4: 1 }, blocking: 2, reportPath: 'docs/reviews/T-1/round-2.md' },
  ];
  return { taskId: 'T-1', mode: 'loop', state, threshold: 'P2', maxRounds: 3, round: 2, runId: 'worker-9', rounds, reason: null, autoAccept: { requested: false, applied: false, note: null }, verification: null, updatedAt: '2026-12-01T10:06:00.000Z', ...extra };
}

function withLoop(state: ReviewLoopState, extra: Partial<ReviewLoopSummary> = {}, launches = [FINISHED]): ReturnType<typeof view> {
  return view({ tasks: [task('T-1')], launches, review: { settings: { enabled: true, threshold: 'P2', maxRounds: 3, operatorSet: true, autoAccept: { requested: false }, reviewer: { provider: 'p', model: 'm' }, problem: null, armedAt: null }, loops: { 'T-1': loop(state, extra) } } });
}

describe('loop labels', () => {
  it('say what the loop does in the words of the issue', () => {
    assert.equal(loopLabel(loop('reviewing')), 'in review, round 2');
    for (const state of ['recording', 'starting', 'awaiting_run'] as const) {
      assert.equal(loopLabel(loop(state)), 'revision running');
    }
    assert.equal(loopLabel(loop('clean')), 'review clean: accept');
    assert.equal(loopLabel(loop('limit')), 'round limit reached');
    assert.equal(loopLabel(loop('failed')), 'review failed');
  });

  it('say nothing for a loop that ended without the operator, or a review by hand', () => {
    for (const state of ['accepted', 'stopped', 'reviewed'] as const) {
      assert.equal(loopLabel(loop(state)), null);
    }
    assert.equal(loopLabel(loop('clean', { mode: 'manual' })), null);
  });

  it('tell an active loop from an ended one, and count rounds in words', () => {
    assert.equal(isLoopActive(loop('awaiting_run')), true);
    assert.equal(isLoopActive(loop('clean')), false);
    assert.equal(roundsWord(1), '1 round');
    assert.equal(roundsWord(3), '3 rounds');
    assert.equal(loopOf(view(), 'T-1'), undefined);
    assert.equal(loopOf(withLoop('clean'), 'T-1')?.state, 'clean');
  });
});

describe('Your turn with a loop', () => {
  it('asks nothing while the loop works, though a finished run could be applied', () => {
    assert.deepEqual(turnItems(withLoop('reviewing')), []);
    assert.deepEqual(turnItems(withLoop('awaiting_run')), []);
  });

  it('puts a clean ending first, with the apply command and its plan', () => {
    const v = withLoop('clean');
    const item = first(turnItems(v));
    assert.equal(item.kind, 'review-clean');
    assert.equal(item.title, 'Review finished clean after 2 rounds: accept?');
    assert.match(item.command, /task apply --id T-1 --run worker-9/u);
    assert.equal(planFor(v, item)?.kind, 'apply');
    assert.equal(yourTurnCount(turnItems(v)), 1);
  });

  it('shows the auto-accept note on a clean ending', () => {
    const item = first(turnItems(withLoop('clean', { autoAccept: { requested: true, applied: false, note: 'Auto-accept is on, but this daemon cannot run checks by itself.' } })));
    assert.match(item.detail, /cannot run checks/u);
  });

  it('says what the independent checks found on the accept item, and never calls a failed run verified', () => {
    const passed = { status: 'passed' as const, runId: 'worker-9', at: 'x', checks: [{ id: 'unit', outcome: 'passed' }, { id: 'lint', outcome: 'passed' }], note: null };
    const ok = first(turnItems(withLoop('clean', { verification: passed })));
    assert.equal(ok.title, 'Review finished clean after 2 rounds: accept?');
    assert.match(ok.detail, /^Checks run independently of the worker passed \(unit, lint\)\./u);
    const failed = { ...passed, status: 'failed' as const, checks: [{ id: 'unit', outcome: 'timed_out' }, { id: 'lint', outcome: 'passed' }], note: 'Failed: unit timed out.' };
    const bad = first(turnItems(withLoop('clean', { verification: failed, autoAccept: { requested: true, applied: false, note: 'Auto-accept did not apply: x Nothing was applied or accepted.' } })));
    assert.match(bad.title, /the independent checks did not pass: accept\?$/u);
    assert.match(bad.detail, /did not pass: unit timed out\./u);
    assert.match(bad.detail, /Nothing was applied or accepted\./u);
    assert.match(verificationLine({ ...passed, status: 'not_run', checks: [], note: 'runner missing' }), /could not be run independently of the worker: runner missing/u);
  });

  it('plans the Verify button for one run: no confirmation, the run id in the body', () => {
    const plan = verifyPlan(task('T-1'), 'worker-9', false);
    assert.equal(plan.kind, 'verify');
    assert.equal(plan.confirm, false);
    assert.equal(plan.label, 'Verify');
    assert.equal(plan.path, 'tasks/T-1/verify');
    assert.deepEqual(plan.body({}), { runId: 'worker-9' });
    assert.equal(verifyPlan(task('T-1'), 'worker-9', true).label, 'Verify again');
  });

  it('reports the round limit with the open findings, and a failure with its reason', () => {
    const limit = first(turnItems(withLoop('limit')));
    assert.equal(limit.kind, 'review-limit');
    assert.match(limit.detail, /2 findings at or above P2/u);
    const failed = first(turnItems(withLoop('failed', { reason: { code: 'REVIEW_OUTPUT_INVALID', message: 'The reviewer ended without its result block.' } })));
    assert.equal(failed.kind, 'review-failed');
    assert.equal(failed.detail, 'The reviewer ended without its result block.');
  });

  it('is back to the plain apply item once the loop was stopped or a review was made by hand', () => {
    assert.equal(first(turnItems(withLoop('stopped'))).kind, 'apply');
    assert.equal(first(turnItems(withLoop('clean', { mode: 'manual' }))).kind, 'apply');
  });
});

describe('the overview row of a loop', () => {
  it('shows the loop instead of "running" and "waits for you"', () => {
    const working = withLoop('awaiting_run', {}, [launch('T-1', { runId: null })]);
    assert.deepEqual(taskPill(first(working.tasks), working, turnItems(working)), { tone: 'running', label: 'revision running' });
    const clean = withLoop('clean');
    assert.deepEqual(taskPill(first(clean.tasks), clean, turnItems(clean)), { tone: 'turn', label: 'review clean: accept' });
    const limit = withLoop('limit');
    assert.deepEqual(first(taskRows(limit)).pill, { tone: 'turn', label: 'round limit reached' });
  });
});
