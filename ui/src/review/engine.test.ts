import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { CRASH, findingsAnswer, HANG, makeLaunch, makeTask, makeVerification, OPERATOR_LABEL, writeRun } from './engine-fixtures.js';
import { completeLastLaunch, finishedRun, makeRig, PROJECT, reportFile, RUN_1, RUN_2, RUN_3, state, TASK, until, type Rig } from './engine-rig.js';
import type { ReviewLoopView } from '../api/review-contract.js';
import type { Launch, Task } from '../tinysdd/types.js';
import { readArmedAt } from './store.js';

const P1 = [{ id: 'F1', class: 'P1' }];
const P2 = [{ id: 'F2', class: 'P2' }];
const P3 = [{ id: 'F3', class: 'P3' }];

/** Findings in round 1, clean in round 2. */
function loopOf(rig: Rig, taskId = TASK): ReviewLoopView {
  const loop = rig.engine.loopOf(PROJECT, taskId);
  assert.ok(loop !== null, 'the task has a loop');
  return loop;
}

const FINDINGS_THEN_CLEAN = (round: number): string => findingsAnswer(round === 1 ? P1 : []);

async function toClean(rig: Rig): Promise<void> {
  finishedRun(rig);
  await until(rig, () => state(rig) === 'awaiting_run', 'the revision run to start');
  completeLastLaunch(rig, RUN_2);
  await until(rig, () => state(rig) === 'clean', 'the clean end');
}

describe('review loop: the way through', () => {
  it('reviews a finished run, records a revision, starts the next run on it, and ends clean at the operator', async () => {
    const rig = makeRig({ script: FINDINGS_THEN_CLEAN });
    await toClean(rig);
    assert.deepEqual(rig.client.calls.map((call) => call.replace(/ evidence.*/u, '')), [`review ${TASK} revision`, `start ${TASK} base=${RUN_1}`, `verify ${TASK} ${RUN_2}`]);
    assert.equal(rig.client.reviews[0]?.by, OPERATOR_LABEL);
    assert.equal(rig.client.reviews[0].evidence, `docs/reviews/${TASK}/round-1.md`);
    assert.equal(rig.client.starts[0]?.worker, 'small');
    const loop = loopOf(rig);
    assert.equal(loop.round, 2);
    assert.deepEqual(loop.rounds.map((round) => [round.n, round.runId, round.state, round.verdict]), [[1, RUN_1, 'done', 'findings'], [2, RUN_2, 'done', 'clean']]);
    assert.deepEqual(loop.rounds[0]?.counts, { P0: 0, P1: 1, P2: 0, P3: 0, P4: 0 });
    assert.equal(loop.reason, null);
    assert.match(reportFile(rig, 1), /\[P1\] Problem F1/u);
    assert.match(reportFile(rig, 2), /Findings: none/u);
  });

  it('never records accepted and never applies when the review ends clean', async () => {
    const rig = makeRig({ script: FINDINGS_THEN_CLEAN });
    await toClean(rig);
    assert.ok(rig.client.calls.every((call) => !call.includes('accepted') && !call.startsWith('apply')));
    assert.equal(rig.project.tasks[0]?.applied, null);
  });

  it('gives the reviewer the run material, the round and the earlier findings', async () => {
    const rig = makeRig({ script: FINDINGS_THEN_CLEAN });
    await toClean(rig);
    const [first, second] = rig.starts.messages;
    assert.match(first ?? '', /Round: 1 of at most 3/u);
    assert.match(first ?? '', /Make add\(\) work\./u);
    assert.match(first ?? '', /workspace-after/u);
    assert.match(first ?? '', /unit: passed/u);
    assert.match(second ?? '', /Round: 2 of at most 3/u);
    assert.match(second ?? '', /Round 1 \(report: docs\/reviews\/T-1\/round-1\.md\)/u);
    assert.match(second ?? '', /\[P1\] src\/a\.ts:1 Problem F1/u);
    assert.match(second ?? '', /builds on/u);
  });

  it('stops at the round limit with the open findings and records nothing after the last round', async () => {
    const rig = makeRig({ review: { enabled: true, operator: 'ivo', maxRounds: 2 }, script: () => findingsAnswer(P1) });
    finishedRun(rig);
    await until(rig, () => state(rig) === 'awaiting_run', 'run 2 to start');
    completeLastLaunch(rig, RUN_2);
    await until(rig, () => state(rig) === 'limit', 'the round limit');
    const loop = loopOf(rig);
    assert.equal(loop.reason?.code, 'ROUND_LIMIT');
    assert.equal(loop.rounds.length, 2);
    assert.equal(rig.client.reviews.length, 1);
    assert.equal(rig.client.starts.length, 1);
  });

  it('sends back only findings at or above the threshold', async () => {
    const rig = makeRig({ script: () => findingsAnswer([...P3, ...P2]) });
    finishedRun(rig);
    await until(rig, () => state(rig) === 'awaiting_run', 'a revision for the P2');
    const strict = makeRig({ review: { enabled: true, operator: 'ivo', threshold: 'P1' }, script: () => findingsAnswer([...P3, ...P2]) });
    finishedRun(strict);
    await until(strict, () => state(strict) === 'clean', 'a clean end below the threshold');
    assert.deepEqual(strict.client.calls, [`verify ${TASK} ${RUN_1}`]);
    assert.match(reportFile(strict, 1), /Reported, not required/u);
  });
});

describe('review loop: when it does not start', () => {
  it('does nothing while the loop is off, and leaves no mark', async () => {
    const rig = makeRig({ review: { operator: 'ivo' } });
    finishedRun(rig);
    await until(rig, () => rig.engine.snapshotData(PROJECT) !== undefined, 'a pass');
    assert.equal(state(rig), 'none');
    assert.equal(readArmedAt(rig.dataDir, PROJECT), undefined);
    assert.equal(rig.starts.count, 0);
  });

  it('says which key to set when there is no operator or no reviewer, and starts no loop', async () => {
    const noOperator = makeRig({ review: { enabled: true } });
    finishedRun(noOperator);
    await until(noOperator, () => noOperator.engine.snapshotData(PROJECT)?.settings.problem !== null, 'the problem');
    assert.equal(noOperator.engine.snapshotData(PROJECT)?.settings.problem?.code, 'REVIEW_OPERATOR_MISSING');
    assert.match(noOperator.engine.snapshotData(PROJECT)?.settings.problem?.message ?? '', /"review.operator"/u);
    const noReviewer = makeRig({ reviewer: {} });
    finishedRun(noReviewer);
    await until(noReviewer, () => noReviewer.engine.snapshotData(PROJECT)?.settings.problem !== null, 'the problem');
    assert.equal(noReviewer.engine.snapshotData(PROJECT)?.settings.problem?.code, 'REVIEWER_NOT_CONFIGURED');
    assert.equal(state(noOperator), 'none');
    assert.equal(state(noReviewer), 'none');
    assert.equal(noOperator.starts.count + noReviewer.starts.count, 0);
  });

  it('does not review a run that began before the loop was switched on', async () => {
    const rig = makeRig({ script: () => findingsAnswer([]) });
    rig.project.addTask(makeTask(TASK));
    writeRun(rig.repo, RUN_1, TASK);
    rig.project.addLaunch(makeLaunch('launch-old-0000-0000-0000-000000000000', TASK, { runId: RUN_1, startedAt: '2026-01-01T00:00:00.000Z' }));
    await until(rig, () => readArmedAt(rig.dataDir, PROJECT) !== undefined, 'arming');
    await rig.engine.idle(PROJECT);
    assert.equal(state(rig), 'none');
  });

  it('skips runs that did not complete, tasks that are applied, not ready or already reviewed after the run', async () => {
    const rig = makeRig();
    const cases: [Partial<Task>, Partial<Launch>][] = [
      [{}, { outcome: 'timeout' }],
      [{}, { errorCode: 'LAUNCH_FAILED' }],
      [{}, { state: 'running' as const, outcome: null }],
      [{ applied: { runId: RUN_1, appliedAt: 'x', files: 1 } }, {}],
      [{ status: 'stale_approval' }, {}],
      [{ review: { verdict: 'revision', by: 'ivo', reviewedAt: '2026-12-01T13:00:00.000Z', current: null, appliedFromRun: null } }, {}],
    ];
    for (const [index, [patch, launch]] of cases.entries()) {
      const id = `T-skip-${String(index)}`;
      rig.project.addTask(makeTask(id, patch));
      rig.project.addLaunch(makeLaunch(`launch-skip${String(index)}-0000-0000-0000-000000000000`, id, { runId: RUN_1, ...launch }));
    }
    await until(rig, () => readArmedAt(rig.dataDir, PROJECT) !== undefined, 'arming');
    await rig.engine.idle(PROJECT);
    assert.equal(rig.starts.count, 0);
    assert.deepEqual(Object.keys(rig.engine.snapshotData(PROJECT)?.loops ?? {}), []);
  });

  it('reviews a task once: a later run after a finished loop is not picked up', async () => {
    const rig = makeRig({ script: () => findingsAnswer([]) });
    finishedRun(rig);
    await until(rig, () => state(rig) === 'clean', 'clean');
    finishedRun(rig, RUN_3);
    await rig.engine.idle(PROJECT);
    rig.engine.request(PROJECT);
    await rig.engine.idle(PROJECT);
    assert.equal(rig.starts.count, 1);
  });
});

describe('review loop: when something fails', () => {
  it('fails a malformed, missing or cut-off answer and records nothing', async () => {
    for (const answer of ['I looked, all fine.', '```json\n{"tinysddReview":1', `${findingsAnswer([])}\nBye`]) {
      const rig = makeRig({ script: () => answer });
      finishedRun(rig);
      await until(rig, () => state(rig) === 'failed', 'a failed review');
      assert.equal(loopOf(rig).reason?.code, 'REVIEW_OUTPUT_INVALID');
      assert.equal(rig.client.calls.length, 0);
      assert.equal(loopOf(rig).rounds[0]?.state, 'failed');
    }
  });

  it('stops a reviewer that hangs, after its time limit', async () => {
    const rig = makeRig({ script: () => HANG, timeoutMs: 80 });
    finishedRun(rig);
    await until(rig, () => state(rig) === 'failed', 'the time limit');
    assert.equal(loopOf(rig).reason?.code, 'REVIEW_RUN_FAILED');
    assert.match(loopOf(rig).reason?.message ?? '', /did not finish within/u);
  });

  it('fails when the reviewer process dies', async () => {
    const rig = makeRig({ script: () => CRASH });
    finishedRun(rig);
    await until(rig, () => state(rig) === 'failed', 'a failed review');
    assert.match(loopOf(rig).reason?.message ?? '', /ended before it answered/u);
  });

  it('fails when the run folder cannot be read', async () => {
    const rig = makeRig();
    rig.project.addTask(makeTask(TASK));
    rig.project.addLaunch(makeLaunch('launch-nofolder-0000-0000-0000-000000000000', TASK, { runId: RUN_1 }));
    await until(rig, () => state(rig) === 'failed', 'a failed review');
    assert.equal(loopOf(rig).reason?.code, 'REVIEW_NOT_POSSIBLE');
  });

  it('fails with the CLI refusal when the revision cannot be recorded, and does not start a run', async () => {
    const rig = makeRig({ script: () => findingsAnswer(P1) });
    rig.client.failing = { review: 'TASK_APPLIED: refused' };
    finishedRun(rig);
    await until(rig, () => state(rig) === 'failed', 'a failed record');
    assert.match(loopOf(rig).reason?.message ?? '', /TASK_APPLIED: refused/u);
    assert.equal(rig.client.starts.length, 0);
  });

  it('fails with the CLI refusal when the next run cannot start', async () => {
    const rig = makeRig({ script: () => findingsAnswer(P1) });
    rig.client.failing = { start: 'WORKER_BUSY' };
    finishedRun(rig);
    await until(rig, () => state(rig) === 'failed', 'a failed start');
    assert.match(loopOf(rig).reason?.message ?? '', /WORKER_BUSY/u);
  });

  it('fails when the revision run does not complete, or is interrupted, or vanishes', async () => {
    for (const patch of [{ outcome: 'timeout' }, { errorCode: 'SPAWN_FAILED', outcome: null }, { state: 'interrupted' as const, outcome: null }]) {
      const rig = makeRig({ script: () => findingsAnswer(P1) });
      finishedRun(rig);
      await until(rig, () => state(rig) === 'awaiting_run', 'a revision run');
      const launch = rig.project.launches.at(-1);
      rig.project.setLaunch(launch?.id ?? '', { state: 'finished', ...patch });
      await until(rig, () => state(rig) === 'failed', 'a failed run');
      assert.equal(loopOf(rig).reason?.code, 'RUN_NOT_COMPLETED');
    }
  });
});

describe('review loop: the operator', () => {
  it('stops a running review from the page, and the round says stopped', async () => {
    const rig = makeRig({ script: () => HANG });
    finishedRun(rig);
    await until(rig, () => rig.engine.liveRun(PROJECT, TASK) !== undefined, 'a running review');
    const stopped = await rig.engine.stop(PROJECT, TASK);
    assert.equal(stopped.ok, true);
    await until(rig, () => rig.engine.liveRun(PROJECT, TASK) === undefined, 'the review to end');
    assert.equal(state(rig), 'stopped');
    assert.equal(loopOf(rig).rounds[0]?.state, 'stopped');
    assert.equal(loopOf(rig).reason?.code, 'OPERATOR_STOPPED');
    assert.equal(rig.client.calls.length, 0);
  });

  it('stops a loop that waits for a run; a second stop finds nothing to stop', async () => {
    const rig = makeRig({ script: () => findingsAnswer(P1) });
    finishedRun(rig);
    await until(rig, () => state(rig) === 'awaiting_run', 'a revision run');
    assert.equal((await rig.engine.stop(PROJECT, TASK)).ok, true);
    assert.equal(state(rig), 'stopped');
    const again = await rig.engine.stop(PROJECT, TASK);
    assert.equal(again.ok ? 'ok' : again.error.code, 'REVIEW_NOT_FOUND');
    completeLastLaunch(rig, RUN_2);
    await until(rig, () => true, 'a pass');
    await rig.engine.idle(PROJECT);
    assert.equal(state(rig), 'stopped');
    assert.equal(rig.starts.count, 1);
  });

  it('lets go of the task when the operator applies, reviews, closes or restarts it by hand', async () => {
    const takeovers: [string, (rig: Rig) => void][] = [
      ['apply', (rig) => { rig.project.setTask(TASK, { applied: { runId: RUN_1, appliedAt: 'x', files: 1 } }); }],
      ['review', (rig) => { rig.project.setTask(TASK, { review: { verdict: 'revision', by: 'someone', reviewedAt: '2026-12-01T20:00:00.000Z', current: null, appliedFromRun: null } }); }],
      ['close', (rig) => { rig.project.setTask(TASK, { status: 'closed', closure: { kind: 'closed', by: 'x', closedAt: 'x', reason: 'x', supersededBy: [] } }); }],
      ['status', (rig) => { rig.project.setTask(TASK, { status: 'stale_approval' }); }],
      ['removed', (rig) => { rig.project.clearTasks(); }],
    ];
    for (const [name, act] of takeovers) {
      const rig = makeRig({ script: () => findingsAnswer(P1) });
      finishedRun(rig);
      await until(rig, () => state(rig) === 'awaiting_run', `a revision run (${name})`);
      act(rig);
      await until(rig, () => state(rig) === 'stopped', `the loop to let go (${name})`);
      assert.ok(['OPERATOR_TOOK_OVER', 'TASK_CLOSED', 'TASK_NOT_READY', 'TASK_GONE'].includes(loopOf(rig).reason?.code ?? ''), name);
    }
  });

  it('stops active loops when the project switches the loop off', async () => {
    const rig = makeRig({ script: () => findingsAnswer(P1) });
    finishedRun(rig);
    await until(rig, () => state(rig) === 'awaiting_run', 'a revision run');
    const off = makeRig({ from: rig, review: { enabled: false } });
    await until(off, () => state(off) === 'stopped', 'the loop to stop');
    assert.equal(off.engine.loopOf(PROJECT, TASK)?.reason?.code, 'REVIEW_DISABLED');
    assert.equal(readArmedAt(rig.dataDir, PROJECT), undefined);
  });

  it('reviews a run by hand: one more round, no revision recorded, ends reviewed', async () => {
    const rig = makeRig({ review: {}, script: () => findingsAnswer(P1) });
    finishedRun(rig);
    const started = await rig.engine.startManual(PROJECT, TASK, RUN_1);
    assert.equal(started.ok, true);
    await until(rig, () => state(rig) === 'reviewed', 'a manual review');
    assert.equal(loopOf(rig).mode, 'manual');
    assert.equal(loopOf(rig).rounds[0]?.verdict, 'findings');
    assert.equal(rig.client.calls.length, 0);
    assert.equal(existsSync(join(rig.repo, 'docs/reviews', TASK, 'round-1.md')), true);
    const again = await rig.engine.startManual(PROJECT, TASK, RUN_1);
    assert.equal(again.ok, true);
    await until(rig, () => loopOf(rig).rounds.length === 2 && state(rig) === 'reviewed', 'a second manual review');
    assert.deepEqual(readdirSync(join(rig.repo, 'docs/reviews', TASK)).sort(), ['round-1.md', 'round-2.md']);
  });

  it('refuses a manual review of another task, an unknown run, a busy task, an unconfigured reviewer', async () => {
    const rig = makeRig({ review: { operator: 'ivo' }, script: () => HANG });
    finishedRun(rig);
    finishedRun(rig, RUN_2, 'T-2');
    const code = async (taskId: string, runId: string): Promise<string> => {
      const result = await rig.engine.startManual(PROJECT, taskId, runId);
      return result.ok ? 'ok' : result.error.code;
    };
    assert.equal(await code(TASK, RUN_2), 'REVIEW_NOT_POSSIBLE');
    assert.equal(await code(TASK, 'worker-none'), 'REVIEW_NOT_POSSIBLE');
    assert.equal(await code(TASK, '../x'), 'REVIEW_NOT_POSSIBLE');
    assert.equal(await code(TASK, RUN_3), 'REVIEW_NOT_POSSIBLE');
    assert.equal(await code(TASK, RUN_1), 'ok');
    await until(rig, () => rig.engine.liveRun(PROJECT, TASK) !== undefined, 'a running review');
    assert.equal(await code(TASK, RUN_1), 'REVIEW_BUSY');
    await rig.engine.stop(PROJECT, TASK);
    const none = makeRig({ reviewer: {} });
    finishedRun(none);
    const refused = await none.engine.startManual(PROJECT, TASK, RUN_1);
    assert.equal(refused.ok ? 'ok' : refused.error.code, 'REVIEWER_NOT_CONFIGURED');
  });
});

function verificationOf(loop: ReviewLoopView): NonNullable<ReviewLoopView['verification']> {
  assert.ok(loop.verification !== null, 'the loop recorded a verification');
  return loop.verification;
}

describe('review loop: independent verification and auto-accept', () => {
  const AUTO = { enabled: true, operator: 'ivo', autoAccept: true };
  const stateCalls = (rig: ReturnType<typeof makeRig>): string[] => rig.client.calls.filter((call) => !call.startsWith('verify')).map((call) => call.replace(/ evidence=.*? by=/u, ' by='));

  it('verifies the clean run and applies and records accepted with the delegated label when the checks passed', async () => {
    const rig = makeRig({ review: AUTO, script: FINDINGS_THEN_CLEAN });
    finishedRun(rig);
    await until(rig, () => state(rig) === 'awaiting_run', 'a revision run');
    completeLastLaunch(rig, RUN_2);
    await until(rig, () => state(rig) === 'accepted', 'accepted');
    assert.deepEqual(rig.client.calls.slice(2).map((call) => call.replace(/ evidence=.*? by=/u, ' by=')), [`verify ${TASK} ${RUN_2}`, `apply ${TASK} ${RUN_2} by=${OPERATOR_LABEL}`, `review ${TASK} accepted by=${OPERATOR_LABEL}`]);
    assert.equal(rig.client.calls.filter((call) => call.startsWith('verify')).length, 1, 'only the clean run is verified');
    const loop = loopOf(rig);
    assert.equal(loop.autoAccept.applied, true);
    assert.equal(verificationOf(loop).status, 'passed');
    assert.equal(verificationOf(loop).runId, RUN_2);
  });

  it('verifies a clean run without the setting, shows the result and leaves apply and accept to the operator', async () => {
    const rig = makeRig({ script: () => findingsAnswer([]) });
    finishedRun(rig);
    await until(rig, () => state(rig) === 'clean', 'clean');
    assert.deepEqual(rig.client.calls, [`verify ${TASK} ${RUN_1}`]);
    const loop = loopOf(rig);
    assert.equal(loop.autoAccept.requested, false);
    assert.equal(verificationOf(loop).status, 'passed');
    assert.deepEqual(verificationOf(loop).checks, [{ id: 'unit', outcome: 'passed' }]);
  });

  it('stops at the operator, applying and accepting nothing, when a check fails', async () => {
    const rig = makeRig({ review: AUTO, verify: 'failed', script: () => findingsAnswer([]) });
    finishedRun(rig);
    await until(rig, () => state(rig) === 'clean', 'clean');
    assert.deepEqual(stateCalls(rig), []);
    const loop = loopOf(rig);
    assert.equal(verificationOf(loop).status, 'failed');
    assert.match(verificationOf(loop).note ?? '', /unit failed/u);
    assert.equal(loop.autoAccept.applied, false);
    assert.match(loop.autoAccept.note ?? '', /did not pass \(unit failed\).*Nothing was applied or accepted/u);
  });

  it('stops at the operator with the reason when the checks cannot run', async () => {
    const rig = makeRig({ review: AUTO, verify: 'refused', script: () => findingsAnswer([]) });
    rig.client.failing = { verify: 'the host check runner is unavailable' };
    finishedRun(rig);
    await until(rig, () => state(rig) === 'clean', 'clean');
    assert.deepEqual(stateCalls(rig), []);
    const loop = loopOf(rig);
    assert.equal(verificationOf(loop).status, 'not_run');
    assert.match(verificationOf(loop).note ?? '', /host check runner is unavailable/u);
    assert.match(loop.autoAccept.note ?? '', /could not be run independently/u);
  });

  it('never accepts at the round limit, even with passing checks', async () => {
    const rig = makeRig({ review: { ...AUTO, maxRounds: 1 }, script: () => findingsAnswer([{ id: 'F1', class: 'P1' }]) });
    finishedRun(rig);
    await until(rig, () => state(rig) === 'limit', 'the round limit');
    assert.deepEqual(rig.client.calls, []);
  });

  it('fails with the CLI refusal when apply or accept is refused', async () => {
    for (const failing of [{ apply: 'RUN_MALFORMED' }, { accept: 'APPLY_REQUIRED' }]) {
      const rig = makeRig({ review: AUTO, script: () => findingsAnswer([]) });
      rig.client.failing = failing;
      finishedRun(rig);
      await until(rig, () => state(rig) === 'failed', 'failed');
      assert.match(loopOf(rig).reason?.message ?? '', /RUN_MALFORMED|APPLY_REQUIRED/u);
    }
  });

  it('does not apply when the passed verification went stale before the apply', async () => {
    const rig = makeRig({ review: AUTO, script: () => findingsAnswer([]) });
    finishedRun(rig);
    // The candidate changes the moment the verification is recorded: the CLI reports it as not current.
    const original = rig.client.verifyRun.bind(rig.client);
    rig.client.verifyRun = async (path, request) => {
      const result = await original(path, request);
      rig.project.setTask(TASK, { verifications: [makeVerification(RUN_1, 'passed', { current: false, staleReasons: ['candidate'] })] });
      return result;
    };
    await until(rig, () => state(rig) === 'clean', 'held at the operator');
    assert.deepEqual(stateCalls(rig), []);
    assert.match(loopOf(rig).autoAccept.note ?? '', /did not pass|not current any more/u);
  });
});

describe('review loop: one step at a time per project', () => {
  it('reviews two tasks one after the other', async () => {
    const rig = makeRig({ script: () => findingsAnswer([]) });
    finishedRun(rig, RUN_1, 'T-a');
    finishedRun(rig, RUN_2, 'T-b');
    await until(rig, () => state(rig, 'T-a') === 'clean' && state(rig, 'T-b') === 'clean', 'both reviews');
    assert.equal(rig.starts.count, 2);
    assert.equal(rig.starts.most, 1);
  });
});
