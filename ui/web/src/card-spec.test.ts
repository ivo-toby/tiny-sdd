import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { featureCard, plainTitle, taskCard, type ButtonSpec, type CardSpec } from './card-spec.js';
import { launch, reviewed, reviewLoop, reviewSettings, task, view } from './test-fixtures.js';
import { turnItems } from './turn.js';

const APPROVAL = { by: 'ivo', reason: 'ok', approvedAt: '2026-12-01T09:00:00.000Z', current: true };
const SUMMARY = { source: 'operator' as const, built: '- It prints changes.', doneWhen: '- 9 tests pass.' };
const WORKERS = { coder: { provider: 'p', model: 'inkling-2-mini' } };

function cardFor(v: ReturnType<typeof view>, taskId = 'T'): CardSpec {
  const item = turnItems(v).find((candidate) => candidate.taskId === taskId);
  const found = v.tasks.find((candidate) => candidate.id === taskId);
  assert.ok(item !== undefined && found !== undefined, 'the task has an item');
  return taskCard('p', v, item, found);
}

const labels = (buttons: readonly ButtonSpec[]): string[] => buttons.map((button) => button.label);

describe('the card of a part that waits for your go', () => {
  const t = task('T', { status: 'pending_approval', title: 'The check command', summary: SUMMARY, worker: 'coder', order: 1 });
  const spec = cardFor(view({ tasks: [t], workers: WORKERS }));

  it('talks about the part, not about the process', () => {
    assert.equal(spec.heading, 'Part 1 of 1: The check command');
    assert.equal(spec.tag, 'YOUR TURN');
    assert.deepEqual(spec.left.map((section) => section.title), ['What gets built', 'Done when']);
    assert.equal(spec.right?.title, 'What happens when you say go');
    assert.doesNotMatch(JSON.stringify([spec.heading, spec.intro, spec.left, spec.right]), /pending_approval|APPROVE|manifest|protected/u);
  });

  it('has the one-click go first and the smaller choices after it', () => {
    assert.deepEqual(labels(spec.buttons), ['Go: build this part', 'Read the full brief', 'Approve without starting', 'Not yet']);
    const [go] = spec.buttons;
    assert.ok(go?.type === 'plan' && go.primary && go.plan.kind === 'go' && go.plan.path === 'tasks/T/go');
    assert.equal(spec.identity?.note, 'Brief, checks and allowed paths read and agreed.');
  });

  it('offers a worker picker when the project has several workers', () => {
    const workers = { coder: { provider: 'p', model: 'inkling-2-mini' }, spare: { provider: 'p', model: 'other', isDefault: true } };
    const many = cardFor(view({ tasks: [task('T', { status: 'pending_approval' })], workers }));
    const [go] = many.buttons;
    assert.ok(go?.type === 'plan' && go.plan.kind === 'go');
    assert.deepEqual(go.plan.workerChoice?.options.map((option) => option.value), ['coder', 'spare']);
    assert.equal(go.plan.workerChoice.value, 'spare');
    assert.equal(many.right?.lines[0]?.[0]?.text, '→ the worker you choose builds it');
  });

  it('keeps files, manifests and the command in the technical details', () => {
    assert.ok(spec.details.some((row) => row.term === 'Brief' && row.value === 'briefs/T.md'));
    assert.ok(spec.details.some((row) => row.term === 'Protected paths'));
    assert.match(spec.command, /task approve --id T/u);
  });

  it('asks for a new go when the approval went stale, and says so', () => {
    const stale = cardFor(view({ tasks: [task('T', { status: 'stale_approval', approval: { ...APPROVAL, current: false } })] }));
    assert.match(stale.intro ?? '', /needs your go again/u);
    assert.equal(stale.buttons[0]?.label, 'Go again: build this part');
  });

  it('says there is no summary instead of showing nothing, and uses the outcome paragraph as it is', () => {
    const bare = cardFor(view({ tasks: [task('T', { status: 'pending_approval' })] }));
    assert.deepEqual(bare.left.map((section) => section.kind), ['text']);
    const fallback = cardFor(view({ tasks: [task('T', { status: 'pending_approval', summary: { source: 'outcome', built: 'It does a thing.', doneWhen: null } })] }));
    assert.deepEqual(fallback.left.map((section) => section.title), ['What gets built']);
    assert.ok(fallback.left[0]?.kind === 'markdown' && fallback.left[0].caption !== null);
  });
});

describe('the card of a part that waits for your OK', () => {
  const finished = launch('T', { state: 'finished', outcome: 'completed', runId: 'worker-r1' });
  const round = { n: 1, runId: 'worker-r1', state: 'done' as const, counts: null, blocking: 0, reportPath: 'docs/reviews/T/round-1.md' };

  it('shows what came out and has OK first, then the changes and the way to send it back', () => {
    const t = task('T', { approval: APPROVAL, title: 'The check command' });
    const v = reviewed(reviewSettings(), [reviewLoop('T', 'clean', { rounds: [round] })], { tasks: [t], launches: [finished] });
    const spec = cardFor(v);
    assert.equal(spec.intro, 'It is built and reviewed.');
    assert.deepEqual(spec.left.map((section) => section.title), ['What came out']);
    assert.equal(spec.right?.title, 'What happens when you say OK');
    assert.deepEqual(labels(spec.buttons), ['OK: take it into the project', 'Look at the changes', 'Send it back with a remark…']);
    const [ok] = spec.buttons;
    assert.ok(ok?.type === 'plan' && ok.plan.kind === 'ok' && ok.plan.fields.join() === 'by', 'the newest report is the evidence, so no file is asked for');
    assert.equal(spec.identity?.evidence, 'docs/reviews/T/round-1.md');
    assert.equal(spec.sendBack?.path, 'tasks/T/send-back');
  });

  it('asks for the evidence file when there is no report (the review loop is off) and never offers one it does not have', () => {
    const t = task('T', { approval: APPROVAL });
    const spec = cardFor(view({ tasks: [t], launches: [finished] }));
    assert.equal(spec.intro, 'It is built.');
    const [ok] = spec.buttons;
    assert.ok(ok?.type === 'plan' && ok.plan.fields.join() === 'by,evidence');
    assert.equal(spec.identity?.evidence, null);
  });

  it('offers to run the checks when they have not been run again', () => {
    const t = task('T', { approval: APPROVAL });
    const spec = cardFor(view({ tasks: [t], launches: [finished] }));
    const section = spec.left[0];
    assert.ok(section?.kind === 'outcome' && section.verify?.path === 'tasks/T/verify');
  });

  it('puts the decision at the round limit in front, with OK anyway as the smaller choice', () => {
    const t = task('T', { approval: APPROVAL });
    const limit = reviewLoop('T', 'limit', { rounds: [{ ...round, blocking: 2 }], reason: { code: 'ROUND_LIMIT', message: 'two open' } });
    const spec = cardFor(reviewed(reviewSettings(), [limit], { tasks: [t], launches: [finished] }));
    assert.equal(spec.intro, 'The review needs your decision.');
    assert.deepEqual(labels(spec.buttons), ['Send it back with a remark…', 'OK anyway: take it into the project', 'Look at the changes']);
    assert.equal(spec.problem?.code, 'ROUND_LIMIT: two open');
  });

  it('asks again for the OK when the task went stale', () => {
    const spec = cardFor(view({ tasks: [task('T', { status: 'stale', applied: { runId: 'worker-r1', appliedAt: '2026-12-01T10:00:00.000Z', files: 1 } })] }));
    assert.match(spec.intro ?? '', /^It changed since you accepted it/u);
    assert.equal(spec.buttons[0]?.label, 'OK: take it into the project');
  });
});

describe('the other cards', () => {
  it('offers to start the worker for an approved part, and again after a failed run', () => {
    const t = task('T', { approval: APPROVAL });
    const fresh = cardFor(view({ tasks: [t], next: { action: 'ready', taskId: 'T' } }));
    assert.equal(fresh.buttons[0]?.label, 'Start the worker');
    assert.match(fresh.intro ?? '', /no worker is running/u);
    const failed = cardFor(view({ tasks: [t], next: { action: 'ready', taskId: 'T' }, launches: [launch('T', { state: 'finished', outcome: 'failed' })] }));
    assert.equal(failed.buttons[0]?.label, 'Start the worker again');
    assert.equal(failed.problem?.code, 'outcome failed');
  });

  it('continues from the sent-back run when the worker starts after a remark', () => {
    const review = { verdict: 'revision', by: 'ivo', reviewedAt: '2026-12-01T11:00:00.000Z', current: null, appliedFromRun: null };
    const t = task('T', { approval: APPROVAL, review });
    const spec = cardFor(view({ tasks: [t], next: { action: 'ready', taskId: 'T' }, launches: [launch('T', { state: 'finished', outcome: 'completed', runId: 'worker-r1', finishedAt: '2026-12-01T10:30:00.000Z' })] }));
    const [start] = spec.buttons;
    assert.ok(start?.type === 'plan');
    assert.deepEqual(start.plan.body({}), { baseRun: 'worker-r1' });
    assert.match(spec.intro ?? '', /sent back with your remark/u);
  });

  it('says what a blocked part waits for, with nothing to press, and offers a new go when a verdict blocked it', () => {
    const dependency = cardFor(view({ tasks: [task('A', { status: 'ready' }), task('T', { status: 'blocked', blockedBy: ['A'] })] }), 'T');
    assert.match(dependency.intro ?? '', /waits for A to be accepted first/u);
    assert.deepEqual(labels(dependency.buttons), ['Open A']);
    assert.equal(dependency.tag, 'WAITING');
    const verdict = cardFor(view({ tasks: [task('T', { status: 'blocked' })] }));
    assert.equal(verdict.buttons[0]?.label, 'Go again: build this part');
  });

  it('shows a feature that is ready to accept in the same language', () => {
    const v = view({ tasks: [task('A', { status: 'accepted', feature: 'f' })], features: { f: { accepted: false, stale: false, eligible: true } } });
    const item = turnItems(v).find((candidate) => candidate.kind === 'accept-feature');
    assert.ok(item !== undefined);
    const spec = featureCard('p', v, item);
    assert.equal(spec?.heading, 'Feature f is ready to accept');
    assert.equal(spec.buttons[0]?.label, 'Accept the feature');
    assert.equal(spec.right?.title, 'What happens when you accept');
  });
});

describe('plainTitle', () => {
  it('drops "Task brief:", "Task:" and the task id from the front of a title', () => {
    assert.equal(plainTitle('Task brief: check command', 'T-007'), 'check command');
    assert.equal(plainTitle('Task T-007: check command', 'T-007'), 'check command');
    assert.equal(plainTitle('T-007 - check command', 'T-007'), 'check command');
    assert.equal(plainTitle('Task brief: T-007: check command', 'T-007'), 'check command');
    assert.equal(plainTitle('check command', 'T-007'), 'check command');
  });

  it('is null when nothing but the label or the id is left', () => {
    assert.equal(plainTitle(null, 'T-007'), null);
    assert.equal(plainTitle('Task brief:', 'T-007'), null);
    assert.equal(plainTitle('T-007', 'T-007'), null);
  });

  it('puts the part and the plain title in the heading and leaves the id to its own label', () => {
    const t = task('T-007', { status: 'pending_approval', title: 'Task brief: check command', order: 1 });
    const v = view({ tasks: [t] });
    const item = turnItems(v).find((candidate) => candidate.taskId === 'T-007');
    assert.ok(item !== undefined);
    assert.equal(taskCard('p', v, item, t).heading, 'Part 1 of 1: check command');
  });
});
