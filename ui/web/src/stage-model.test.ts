import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { boardOf, COLUMNS, partOf, stageOf, stepsOf, type StepModel } from './stage-model.js';
import { launch, reviewed, reviewLoop, reviewSettings, task, view } from './test-fixtures.js';

const APPROVAL = { by: 'ivo', reason: 'ok', approvedAt: '2026-12-01T09:00:00.000Z', current: true };
const DONE = { state: 'finished' as const, outcome: 'completed', runId: 'worker-r1', finishedAt: '2026-12-01T10:05:00.000Z' };

function where(t = task('T'), v = view({ tasks: [t] })): string {
  const stage = stageOf(v, t);
  return `${stage.column}/${stage.step ?? '-'}/${stage.tone}`;
}

describe('stageOf: every status of a task lands in a column', () => {
  it('puts a task that waits for approval in "waits for your go", also when the approval went stale', () => {
    assert.equal(where(task('T', { status: 'pending_approval' })), 'go/go/turn');
    const stale = stageOf(view(), task('T', { status: 'stale_approval' }));
    assert.deepEqual([stale.column, stale.note], ['go', 'changed since your go']);
  });

  it('puts an approved task nobody works on at the worker, waiting for the operator to start it', () => {
    assert.equal(where(task('T', { approval: APPROVAL })), 'build/build/turn');
    const sentBack = task('T', { review: { verdict: 'revision', by: 'ivo', reviewedAt: '2026-12-01T11:00:00.000Z', current: null, appliedFromRun: null } });
    assert.equal(stageOf(view({ tasks: [sentBack] }), sentBack).note, 'sent back, waits for the worker');
  });

  it('puts a task with a working launch under "worker builds", live', () => {
    const t = task('T');
    for (const state of ['starting', 'running', 'stopping'] as const) {
      assert.equal(where(t, view({ tasks: [t], launches: [launch('T', { state })] })), 'build/build/live', state);
    }
  });

  it('tells a missing dependency folder in plain words and does not suggest starting again as a fix', () => {
    const t = task('T');
    const message = "The project's dependencies are not installed: the folder node_modules is missing. Install them in the project, for example with npm ci, then start again.";
    const refused = stageOf(view({ tasks: [t], launches: [launch('T', { state: 'finished', outcome: null, errorCode: 'DEPENDENCY_MOUNT_MISSING', errorMessage: message })] }), t);
    assert.equal(refused.problem?.sentence, message);
    assert.doesNotMatch(refused.problem.sentence, /open the run/u);
    assert.equal(refused.problem.code, `DEPENDENCY_MOUNT_MISSING: ${message}`);
    const bare = stageOf(view({ tasks: [t], launches: [launch('T', { state: 'finished', outcome: null, errorCode: 'DEPENDENCY_MOUNT_MISSING' })] }), t);
    assert.match(bare.problem?.sentence ?? '', /dependencies are not installed/u);
    assert.equal(bare.problem?.code, 'DEPENDENCY_MOUNT_MISSING');
  });

  it('shows a run that failed, was stopped or was interrupted at the worker step, with a sentence and the code after it', () => {
    const t = task('T');
    const failed = stageOf(view({ tasks: [t], launches: [launch('T', { state: 'finished', outcome: 'failed' })] }), t);
    assert.deepEqual([failed.column, failed.tone, failed.note], ['build', 'problem', 'did not finish']);
    assert.match(failed.problem?.sentence ?? '', /did not manage to finish/u);
    assert.equal(failed.problem?.code, 'outcome failed');
    const stopped = stageOf(view({ tasks: [t], launches: [launch('T', { state: 'finished', outcome: 'stopped', stopRequestedAt: '2026-12-01T10:01:00.000Z' })] }), t);
    assert.equal(stopped.note, 'stopped');
    assert.match(stopped.problem?.sentence ?? '', /was stopped/u);
    const launcher = stageOf(view({ tasks: [t], launches: [launch('T', { state: 'finished', outcome: null, errorCode: 'WORKER_FAILED', errorMessage: 'no key' })] }), t);
    assert.equal(launcher.problem?.code, 'WORKER_FAILED: no key');
    const interrupted = stageOf(view({ tasks: [t], launches: [launch('T', { state: 'interrupted' })] }), t);
    assert.equal(interrupted.problem?.code, 'interrupted');
  });

  it('puts a finished run under "waits for your OK" when there is no reviewer', () => {
    const t = task('T');
    assert.equal(where(t, view({ tasks: [t], launches: [launch('T', DONE)] })), 'ok/accept/turn');
  });

  it('puts a finished run with the review loop on under "reviewer checks" until the loop has started', () => {
    const t = task('T');
    const on = reviewed(reviewSettings(), [], { tasks: [t], launches: [launch('T', DONE)] });
    assert.equal(where(t, on), 'review/review/live');
    const broken = reviewed(reviewSettings({ problem: { code: 'REVIEWER_NOT_CONFIGURED', message: 'no reviewer' } }), [], { tasks: [t], launches: [launch('T', DONE)] });
    assert.equal(where(t, broken), 'ok/accept/turn');
    const later = reviewed(reviewSettings({ armedAt: '2026-12-01T12:00:00.000Z' }), [], { tasks: [t], launches: [launch('T', DONE)] });
    assert.equal(where(t, later), 'ok/accept/turn', 'a run from before the loop was armed is never reviewed');
  });

  it('puts an applied run without a review, and a task that went stale, under "waits for your OK"', () => {
    const applied = task('T', { applied: { runId: 'worker-r1', appliedAt: '2026-12-01T10:06:00.000Z', files: 2 } });
    assert.equal(where(applied), 'ok/accept/turn');
    assert.equal(stageOf(view(), task('T', { status: 'stale' })).note, 'changed since you accepted it');
  });

  it('puts an accepted task under "done"', () => {
    assert.equal(where(task('T', { status: 'accepted' })), 'done/-/ok');
  });

  it('puts a closed or superseded task under "done", with the reason', () => {
    const closed = task('T', { status: 'closed', closure: { kind: 'closed', by: 'ivo', reason: 'x', closedAt: '2026-12-01T10:00:00.000Z', supersededBy: [] } });
    assert.deepEqual([stageOf(view(), closed).column, stageOf(view(), closed).note], ['done', 'closed']);
    const replaced = task('T', { status: 'superseded', closure: { kind: 'superseded', by: 'ivo', reason: 'x', closedAt: '2026-12-01T10:00:00.000Z', supersededBy: ['U', 'V'] } });
    assert.equal(stageOf(view(), replaced).note, 'replaced by U, V');
    assert.equal(stageOf(view(), task('T', { status: 'superseded' })).column, 'done', 'a status without a closure record still counts');
  });

  it('puts a task blocked by a dependency, and one blocked by a verdict, under "later" and says what it waits for', () => {
    const dependency = stageOf(view(), task('T', { status: 'blocked', blockedBy: ['A', 'B'] }));
    assert.deepEqual([dependency.column, dependency.step, dependency.note], ['later', null, 'needs A, B first']);
    const verdict = stageOf(view(), task('T', { status: 'blocked' }));
    assert.deepEqual([verdict.column, verdict.note], ['later', 'marked blocked in a review; needs a new go']);
  });

  it('keeps an unknown status that is ready for work in the worker column instead of losing it', () => {
    assert.equal(where(task('T', { status: 'something-new' })), 'build/build/turn');
  });
});

describe('stageOf: the review loop', () => {
  const t = task('T', { approval: APPROVAL });
  const column = (state: Parameters<typeof reviewLoop>[1], patch = {}): string => where(t, reviewed(reviewSettings(), [reviewLoop('T', state, patch)], { tasks: [t] }));

  it('follows where a working loop is', () => {
    assert.equal(column('reviewing'), 'review/review/live');
    assert.equal(column('verifying'), 'review/review/live');
    assert.equal(column('recording'), 'build/build/live');
    assert.equal(column('starting'), 'build/build/live');
    assert.equal(column('awaiting_run'), 'build/build/live');
    assert.equal(column('applying'), 'review/review/live');
    assert.equal(column('accepting'), 'review/review/live');
  });

  it('puts a clean review under "waits for your OK"', () => {
    assert.equal(column('clean'), 'ok/accept/turn');
  });

  it('shows the round limit at the review step with a way forward', () => {
    const stage = stageOf(reviewed(reviewSettings(), [reviewLoop('T', 'limit', { rounds: [{ n: 1, runId: 'r', state: 'done', counts: null, blocking: 1, reportPath: null }, { n: 2, runId: 'r', state: 'done', counts: null, blocking: 1, reportPath: null }], reason: { code: 'ROUND_LIMIT', message: 'two still open' } })], { tasks: [t] }), t);
    assert.deepEqual([stage.column, stage.step, stage.tone], ['review', 'review', 'problem']);
    assert.match(stage.problem?.sentence ?? '', /after 2 rounds, the most you allowed/u);
    assert.match(stage.problem?.sentence ?? '', /send it back with a remark/u);
    assert.equal(stage.problem?.code, 'ROUND_LIMIT: two still open');
  });

  it('shows a failed review at the review step, and a failed revision run at the worker step', () => {
    assert.equal(column('failed', { reason: { code: 'REVIEW_RUN_FAILED', message: 'x' } }), 'review/review/problem');
    assert.equal(column('failed', { reason: { code: 'RUN_NOT_COMPLETED', message: 'x' } }), 'build/build/problem');
  });

  it('ignores a loop that ended some other way, and a review by hand that is not working', () => {
    for (const state of ['stopped', 'reviewed', 'accepted'] as const) {
      assert.equal(column(state), 'build/build/turn', state);
    }
  });
});

describe('stepsOf: the steps follow the project settings', () => {
  const t = task('T', { status: 'pending_approval' });
  const text = (steps: readonly StepModel[]): string[] => steps.map((step) => `${String(step.number)} ${step.who}: ${step.what} [${step.state}]`);

  it('has four steps with the review loop on, the first one current at the start', () => {
    const steps = stepsOf(reviewed(reviewSettings(), [], { tasks: [t] }), t);
    assert.deepEqual(text(steps), ['1 You: Say go [now]', '2 Worker: Builds it [todo]', '3 Reviewer: Checks it [todo]', '4 You: Accept the result [todo]']);
  });

  it('has no reviewer step with the review loop off, and numbers the steps again', () => {
    for (const v of [view({ tasks: [t] }), reviewed(reviewSettings({ enabled: false }), [], { tasks: [t] })]) {
      assert.deepEqual(text(stepsOf(v, t)), ['1 You: Say go [now]', '2 Worker: Builds it [todo]', '3 You: Accept the result [todo]']);
    }
  });

  it('says on step 4 that auto-accept happens by itself, only when it is on and a reviewer exists', () => {
    const detail = (v: ReturnType<typeof view>): string | null => stepsOf(v, t).find((step) => step.id === 'accept')?.detail ?? null;
    assert.equal(detail(reviewed(reviewSettings({ autoAccept: { requested: true } }), [], { tasks: [t] })), 'Happens by itself when the review is clean and the checks pass.');
    assert.equal(detail(reviewed(reviewSettings(), [], { tasks: [t] })), null);
    assert.equal(detail(reviewed(reviewSettings({ enabled: false, autoAccept: { requested: true } }), [], { tasks: [t] })), null);
  });

  it('marks the finished steps done and the current one now', () => {
    const built = task('T', { approval: APPROVAL });
    const v = reviewed(reviewSettings(), [reviewLoop('T', 'clean')], { tasks: [built] });
    assert.deepEqual(text(stepsOf(v, built)), ['1 You: Say go [done]', '2 Worker: Builds it [done]', '3 Reviewer: Checks it [done]', '4 You: Accept the result [now]']);
  });

  it('marks the step where a run failed, or a review hit its limit, as the problem', () => {
    const failed = task('T', { approval: APPROVAL });
    const v = view({ tasks: [failed], launches: [launch('T', { state: 'finished', outcome: 'failed' })] });
    assert.deepEqual(text(stepsOf(v, failed)), ['1 You: Say go [done]', '2 Worker: Builds it [problem]', '3 You: Accept the result [todo]']);
    const limit = reviewed(reviewSettings(), [reviewLoop('T', 'limit')], { tasks: [failed] });
    assert.equal(stepsOf(limit, failed)[2]?.state, 'problem');
  });

  it('shows every step done for an accepted task and none current for a task that waits for another', () => {
    const accepted = task('T', { status: 'accepted' });
    assert.ok(stepsOf(view({ tasks: [accepted] }), accepted).every((step) => step.state === 'done'));
    const waiting = task('T', { status: 'blocked', blockedBy: ['A'] });
    assert.ok(stepsOf(view({ tasks: [waiting] }), waiting).every((step) => step.state === 'todo'));
  });
});

describe('boardOf', () => {
  it('always has the six columns, in order, with an empty one empty', () => {
    const board = boardOf(view());
    assert.deepEqual(board.map((column) => column.column), [...COLUMNS]);
    assert.deepEqual(board.map((column) => column.label), ['waits for your go', 'worker builds', 'reviewer checks', 'waits for your OK', 'done', 'later']);
    assert.ok(board.every((column) => column.chips.length === 0));
  });

  it('puts every task in exactly one column, in the order the tasks run', () => {
    const tasks = [
      task('d', { status: 'accepted', order: 4 }),
      task('c', { status: 'pending_approval', order: 3 }),
      task('b', { status: 'blocked', blockedBy: ['c'], order: 2 }),
      task('a', { status: 'accepted', order: 1 }),
      task('e', { status: 'closed', closure: { kind: 'closed', by: 'x', reason: 'x', closedAt: '2026-12-01T10:00:00.000Z', supersededBy: [] }, order: 5 }),
    ];
    const board = boardOf(view({ tasks }));
    const by = Object.fromEntries(board.map((column) => [column.column, column.chips.map((chip) => chip.taskId)]));
    assert.deepEqual(by, { go: ['c'], build: [], review: [], ok: [], done: ['a', 'd', 'e'], later: ['b'] });
    assert.equal(board.flatMap((column) => column.chips).length, tasks.length);
    assert.equal(board.find((column) => column.column === 'later')?.chips[0]?.note, 'needs c first');
  });
});

describe('partOf', () => {
  it('counts a part among the parts that are still live, in running order', () => {
    const tasks = [task('b', { order: 2 }), task('a', { order: 1 }), task('x', { status: 'closed', order: 3, closure: { kind: 'closed', by: 'x', reason: 'x', closedAt: '2026-12-01T10:00:00.000Z', supersededBy: [] } })];
    assert.deepEqual(partOf(view({ tasks }), tasks[0] ?? task('b')), { number: 2, of: 2 });
    assert.equal(partOf(view({ tasks }), tasks[2] ?? task('x')), null);
  });
});
