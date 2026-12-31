import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Launch, TaskVerification, TaskVerificationCheck } from '../../src/api/contract.js';
import type { ReviewRoundSummary } from '../../src/api/review-contract.js';
import { goFacts, lineText, okFacts, outcomeLines, roughDuration, startsAfter, typicalRunTime, workerOf, type FactLine } from './facts-model.js';
import { launch, reviewed, reviewLoop, reviewSettings, task, view } from './test-fixtures.js';

const text = (lines: readonly FactLine[]): string[] => lines.map((line) => line.map((segment) => segment.text).join(''));
const WORKERS = { coder: { provider: 'p', model: 'inkling-2-mini' } };
const MANY = { coder: WORKERS.coder, spare: { provider: 'p', model: 'other' } };

function ran(worker: string, minutes: number, startedAt: string, outcome = 'completed'): Launch {
  const start = Date.parse(startedAt);
  return launch(`t-${startedAt}`, { id: `launch-${startedAt}`, worker, state: 'finished', outcome, startedAt, finishedAt: new Date(start + minutes * 60_000).toISOString() });
}

describe('roughDuration', () => {
  it('says it the way a person does', () => {
    assert.equal(roughDuration(10_000), 'under a minute');
    assert.equal(roughDuration(120_000), '2 min');
    assert.equal(roughDuration(5 * 60_000 + 20_000), '5 min');
    assert.equal(roughDuration(80 * 60_000), '80 min');
    assert.equal(roughDuration(100 * 60_000), '1 h 40 min');
    assert.equal(roughDuration(120 * 60_000), '2 h');
  });
});

describe('typicalRunTime', () => {
  it('has no figure without an earlier completed run of this worker', () => {
    assert.equal(typicalRunTime(view(), 'coder'), null);
    assert.equal(typicalRunTime(view({ launches: [ran('coder', 3, '2026-12-01T10:00:00.000Z', 'failed'), ran('spare', 3, '2026-12-01T11:00:00.000Z')] }), 'coder'), null, 'only completed runs of this worker count');
    assert.equal(typicalRunTime(view({ launches: [launch('x', { worker: 'coder', state: 'running' })] }), 'coder'), null);
    assert.equal(typicalRunTime(view(), null), null);
  });

  it('takes no run that lasted more than a day for a basis', () => {
    assert.equal(typicalRunTime(view({ launches: [ran('coder', 4320, '2026-12-01T10:00:00.000Z')] }), 'coder'), null);
  });

  it('takes the median of the newest completed runs of the worker', () => {
    const launches = [ran('coder', 2, '2026-12-01T10:00:00.000Z'), ran('coder', 10, '2026-12-01T11:00:00.000Z'), ran('coder', 4, '2026-12-01T12:00:00.000Z')];
    assert.deepEqual(typicalRunTime(view({ launches }), 'coder'), { runs: 3, medianMs: 4 * 60_000 });
  });
});

describe('goFacts: what happens when you say go', () => {
  const t = task('T', { worker: 'coder', dependents: ['U'] });
  const next = task('U', { status: 'blocked', blockedBy: ['T'], dependsOn: ['T'] });

  it('names the worker and its model, and says where the result goes, with the review loop off', () => {
    const v = view({ tasks: [t, next], workers: WORKERS });
    assert.deepEqual(text(goFacts(v, t)), ['→ coder (inkling-2-mini) builds it', '→ it comes back here for your OK', '→ then U can start']);
  });

  it('adds the reviewer model and the most rounds when the loop is on', () => {
    const v = reviewed(reviewSettings(), [], { tasks: [t], workers: WORKERS });
    assert.deepEqual(text(goFacts(v, t)).slice(0, 3), ['→ coder (inkling-2-mini) builds it', '→ mistral-large-4 reviews it, up to 3 rounds', '→ it comes back here for your OK']);
  });

  it('says that a clean review with passing checks is accepted by itself when auto-accept is on', () => {
    const v = reviewed(reviewSettings({ autoAccept: { requested: true }, maxRounds: 1 }), [], { tasks: [t], workers: WORKERS });
    const lines = text(goFacts(v, t));
    assert.equal(lines[1], '→ mistral-large-4 reviews it, up to 1 round');
    assert.equal(lines[2], '→ a clean review with passing checks is accepted by itself; anything else comes back here for your OK');
  });

  it('says that a switched-on review cannot start, with the daemon reason, instead of promising a review', () => {
    const v = reviewed(reviewSettings({ problem: { code: 'REVIEWER_NOT_CONFIGURED', message: 'Set reviewer.model.' } }), [], { tasks: [t], workers: WORKERS });
    assert.equal(text(goFacts(v, t))[1], '→ the review is switched on but cannot start: Set reviewer.model.');
  });

  it('gives a duration only when earlier runs of that worker in the project exist', () => {
    const none = view({ tasks: [t], workers: WORKERS });
    assert.doesNotMatch(text(goFacts(none, t))[0] ?? '', /about|last time/u);
    const once = view({ tasks: [t], workers: WORKERS, launches: [ran('coder', 3, '2026-12-01T10:00:00.000Z')] });
    assert.equal(text(goFacts(once, t))[0], '→ coder (inkling-2-mini) builds it, last time it took 3 min');
    const often = view({ tasks: [t], workers: WORKERS, launches: [ran('coder', 3, '2026-12-01T10:00:00.000Z'), ran('coder', 5, '2026-12-01T11:00:00.000Z')] });
    assert.equal(text(goFacts(often, t))[0], '→ coder (inkling-2-mini) builds it, usually about 4 min');
  });

  it('falls back to the worker the project names as default, else the only worker, else "the default worker"', () => {
    const plain = task('P');
    const named = { coder: { provider: 'p', model: 'inkling-2-mini' }, spare: { provider: 'p', model: 'other', isDefault: true } };
    assert.deepEqual(workerOf(view({ workers: named }), plain), { name: 'spare', model: 'other' });
    assert.equal(text(goFacts(view({ tasks: [plain], workers: named }), plain))[0], '→ the worker you choose builds it');
    assert.deepEqual(workerOf(view({ workers: named }), task('Q', { worker: 'coder' })), { name: 'coder', model: 'inkling-2-mini' });
  });

  it('names the only worker, and leaves the line open when the project has several workers to choose from', () => {
    const plain = task('P');
    assert.deepEqual(workerOf(view({ workers: WORKERS }), plain), { name: 'coder', model: 'inkling-2-mini' });
    assert.deepEqual(workerOf(view({ workers: MANY }), plain), { name: null, model: null });
    assert.equal(text(goFacts(view({ tasks: [plain], workers: WORKERS }), plain))[0], '→ coder (inkling-2-mini) builds it');
    assert.equal(text(goFacts(view({ tasks: [plain], workers: MANY }), plain))[0], '→ the worker you choose builds it');
  });

  it('lists a dependent only when this task is the last thing it waits for', () => {
    const waitsForTwo = task('W', { status: 'blocked', blockedBy: ['T', 'X'], dependsOn: ['T', 'X'] });
    const x = task('X', { status: 'ready' });
    const both = task('T', { dependents: ['W', 'U'] });
    const v = view({ tasks: [both, waitsForTwo, next, x] });
    assert.deepEqual(startsAfter(v, both).map((item) => item.id), ['U']);
    const accepted = view({ tasks: [both, waitsForTwo, next, { ...x, status: 'accepted' }] });
    assert.deepEqual(startsAfter(accepted, both).map((item) => item.id), ['W', 'U']);
    assert.equal(text(goFacts(accepted, both)).at(-1), '→ then W and U can start');
  });
});

describe('okFacts: what happens when you say OK', () => {
  it('says the files go in, the part is done and what asks for your go next', () => {
    const t = task('T', { feature: 'f', dependents: ['U'] });
    const u = task('U', { feature: 'f', status: 'blocked', blockedBy: ['T'], dependsOn: ['T'] });
    assert.deepEqual(text(okFacts(view({ tasks: [t, u] }), t)), ['→ the files go into your project', '→ this part is recorded as accepted by you', '→ U asks for your go']);
  });

  it('says a dependent that is already approved can start, and that applied files are already in', () => {
    const t = task('T', { feature: 'f', dependents: ['U'], applied: { runId: 'r', appliedAt: '2026-12-01T10:00:00.000Z', files: 1 } });
    const u = task('U', { feature: 'f', status: 'blocked', blockedBy: ['T'], dependsOn: ['T'], approval: { by: 'a', reason: 'b', approvedAt: '2026-12-01T10:00:00.000Z', current: true } });
    assert.deepEqual(text(okFacts(view({ tasks: [t, u] }), t)), ['→ the files are already in your project', '→ this part is recorded as accepted by you', '→ U can start']);
  });

  it('says the feature is ready to accept when this is its last open part', () => {
    const t = task('T', { feature: 'f' });
    const done = task('D', { feature: 'f', status: 'accepted' });
    assert.equal(text(okFacts(view({ tasks: [t, done] }), t)).at(-1), '→ feature f is then ready to accept');
  });
});

describe('outcomeLines: what came out', () => {
  const t = task('T', { approval: { by: 'a', reason: 'b', approvedAt: '2026-12-01T10:00:00.000Z', current: true } });
  const check = (id: string, outcome = 'passed'): TaskVerificationCheck => ({ id, outcome, exitCode: 0, timedOut: false, durationMs: 1, truncated: false, tail: '' });
  const verified = (status: 'passed' | 'failed', checks: TaskVerificationCheck[], current = true): TaskVerification => ({ verificationId: 'v', runId: 'worker-r1', status, verifiedAt: '2026-12-01T10:10:00.000Z', current, staleReasons: [], checks });
  const finished = launch('T', { state: 'finished', outcome: 'completed', runId: 'worker-r1' });
  const lines = (v: ReturnType<typeof view>, change: Parameters<typeof outcomeLines>[2] = null): string[] => outcomeLines(v, v.tasks[0] ?? t, change).map(lineText);

  it('says the checks have not been run again when there is no verification', () => {
    assert.equal(lines(view({ tasks: [t], launches: [finished] }))[0], 'The checks have not been run again since the worker finished.');
  });

  it('reports a passed verification of the run, a failed one, and one that no longer fits', () => {
    const base = { launches: [finished] };
    assert.equal(lines(view({ ...base, tasks: [{ ...t, verifications: [verified('passed', [check('a'), check('b')])] }] }))[0], 'All 2 checks pass, run again after the worker finished.');
    assert.equal(lines(view({ ...base, tasks: [{ ...t, verifications: [verified('failed', [check('a'), check('b', 'failed')])] }] }))[0], '1 of 2 checks fail after the worker finished: b.');
    assert.match(lines(view({ ...base, tasks: [{ ...t, verifications: [verified('passed', [check('a')], false)] }] }))[0] ?? '', /files changed since: run them again/u);
  });

  it('uses the verification of another run of the task for nothing', () => {
    const other = { ...verified('passed', [check('a')]), runId: 'worker-other' };
    assert.equal(lines(view({ launches: [finished], tasks: [{ ...t, verifications: [other] }] }))[0], 'The checks have not been run again since the worker finished.');
  });

  it('takes the loop verification of the clean run when the task has none', () => {
    const loop = reviewLoop('T', 'clean', { verification: { status: 'passed', runId: 'worker-r1', at: '2026-12-01T10:10:00.000Z', checks: [{ id: 'unit', outcome: 'passed' }], note: null }, rounds: [{ n: 1, runId: 'worker-r1', state: 'done', counts: { P0: 0, P1: 0, P2: 0, P3: 1, P4: 0 }, blocking: 0, reportPath: 'docs/reviews/T/round-1.md' }] });
    assert.deepEqual(lines(reviewed(reviewSettings(), [loop], { tasks: [t], launches: [finished] })), ['The one check passes, run again after the worker finished.', 'The reviewer found nothing serious in 1 round; 1 small remark noted.']);
  });

  it('counts the rounds and the problems that were fixed on the way', () => {
    const round = (n: number, blocking: number): ReviewRoundSummary => ({ n, runId: 'r', state: 'done', counts: null, blocking, reportPath: null });
    const loop = reviewLoop('T', 'clean', { rounds: [round(1, 3), round(2, 0)] });
    assert.equal(lines(reviewed(reviewSettings(), [loop], { tasks: [t], launches: [finished] }))[1], 'The reviewer found nothing serious in 2 rounds; 3 problems from earlier rounds were fixed.');
    const limit = reviewLoop('T', 'limit', { rounds: [round(1, 2), round(2, 2)] });
    assert.equal(lines(reviewed(reviewSettings(), [limit], { tasks: [t], launches: [finished] }))[1], 'The reviewer still sees 2 problems after 2 rounds.');
  });

  it('says plainly that no second model looked at it when there is no reviewer', () => {
    assert.equal(lines(view({ tasks: [t], launches: [finished] }))[1], 'No second model looked at this: the decision is yours.');
  });

  it('adds the size of the change and whether it stays inside the agreed paths', () => {
    const ok = lines(view({ tasks: [t], launches: [finished] }), { files: 2, added: 118, removed: 4, outside: [], unknownScope: false });
    assert.equal(ok[2], '2 files changed, +118 −4, all inside the agreed paths.');
    const out = lines(view({ tasks: [t], launches: [finished] }), { files: 1, added: 1, removed: 0, outside: ['src/other.ts'], unknownScope: false });
    assert.equal(out[2], '1 file changed, +1 −0, but 1 file outside the agreed paths: src/other.ts.');
    const unknown = lines(view({ tasks: [t], launches: [finished] }), { files: 1, added: 1, removed: 0, outside: [], unknownScope: true });
    assert.match(unknown[2] ?? '', /could not be compared/u);
    assert.equal(lines(view({ tasks: [t], launches: [finished] })).length, 2, 'no size line before the change is known');
  });
});
