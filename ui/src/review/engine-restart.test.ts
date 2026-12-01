import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { findingsAnswer, makeLaunch, makeVerification, NOW, OPERATOR_LABEL } from './engine-fixtures.js';
import { completeLastLaunch, finishedRun, makeRig, PROJECT, RUN_1, RUN_2, state, TASK, until, type Rig } from './engine-rig.js';
import { newRound } from './loop-model.js';
import { loadLoops, saveLoop, type LoopState, type StoredLoop, type StoredRound } from './store.js';

const FINDING = { id: 'F1', severity: 'P1' as const, file: 'src/a.ts', line: 1, title: 'Problem F1', wrong: 'w', expected: 'e', why: 'y' };
const LAUNCH_1 = 'launch-aaaaaaaa-0000-0000-0000-000000000000';
const NEW_LAUNCH = 'launch-restart-0000-0000-0000-000000000000';

function doneRound(patch: Partial<StoredRound> = {}): StoredRound {
  return { ...newRound(1, RUN_1, 'anthropic/strong-model', NOW), state: 'done', finishedAt: NOW, verdict: 'findings', summary: 's', findings: [FINDING], counts: { P0: 0, P1: 1, P2: 0, P3: 0, P4: 0 }, reportPath: `docs/reviews/${TASK}/round-1.md`, ...patch };
}

/** A loop as an earlier daemon left it in the middle of a step. */
function stored(state: LoopState, patch: Partial<StoredLoop> = {}): StoredLoop {
  return {
    schemaVersion: 1,
    projectId: PROJECT,
    taskId: TASK,
    mode: 'loop',
    state,
    threshold: 'P2',
    maxRounds: 3,
    label: OPERATOR_LABEL,
    worker: 'small',
    runId: RUN_1,
    launchId: LAUNCH_1,
    lastSeenReviewAt: null,
    intentAt: NOW,
    rounds: [doneRound()],
    reason: null,
    autoAcceptRequested: false,
    autoAccept: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...patch,
  };
}

/** A daemon that stopped with this loop on disk, and the one that starts after it. */
function restart(loop: StoredLoop, options: Parameters<typeof makeRig>[0] = {}): Rig {
  const before = makeRig();
  finishedRun(before);
  assert.equal(saveLoop(before.dataDir, loop).ok, true);
  return makeRig({ ...options, from: before });
}

const OUR_REVISION = { verdict: 'revision', by: OPERATOR_LABEL, reviewedAt: '2026-12-01T11:00:00.000Z', current: null, appliedFromRun: null };

describe('restart: reviewing', () => {
  it('starts the reviewer again for a round that had no answer, and counts the attempt', async () => {
    const rig = restart(stored('reviewing', { rounds: [{ ...newRound(1, RUN_1, 'anthropic/strong-model', NOW), attempts: 1 }] }), { script: () => findingsAnswer([]) });
    await until(rig, () => state(rig) === 'clean', 'the review to finish');
    assert.equal(rig.starts.count, 1);
    assert.equal(rig.engine.loopOf(PROJECT, TASK)?.rounds[0]?.state, 'done');
  });

  it('gives up after two starts of the same round', async () => {
    const rig = restart(stored('reviewing', { rounds: [{ ...newRound(1, RUN_1, 'anthropic/strong-model', NOW), attempts: 2 }] }));
    await until(rig, () => state(rig) === 'failed', 'giving up');
    assert.equal(rig.starts.count, 0);
    assert.match(rig.engine.loopOf(PROJECT, TASK)?.reason?.message ?? '', /started 2 times/u);
  });

  it('does not ask the reviewer again when the answer was already judged and saved', async () => {
    const rig = restart(stored('reviewing'), { script: () => findingsAnswer([]) });
    await until(rig, () => state(rig) === 'awaiting_run', 'the revision run');
    assert.equal(rig.starts.count, 0);
    assert.equal(rig.client.reviews.length, 1);
  });
});

describe('restart: recording', () => {
  it('records the revision when the CLI has not seen it', async () => {
    const rig = restart(stored('recording'));
    await until(rig, () => state(rig) === 'awaiting_run', 'the revision run');
    assert.equal(rig.client.reviews.length, 1);
    assert.equal(rig.client.starts.length, 1);
  });

  it('does not record again when the CLI already holds the loop\'s revision', async () => {
    const before = makeRig();
    finishedRun(before);
    before.project.setTask(TASK, { review: OUR_REVISION });
    saveLoop(before.dataDir, stored('recording', { rounds: [doneRound({ recorded: 'pending' })] }));
    const rig = makeRig({ from: before });
    await until(rig, () => state(rig) === 'awaiting_run', 'the revision run');
    assert.equal(rig.client.reviews.length, 0);
    assert.equal(rig.client.starts.length, 1);
  });

  it('does not take another operator\'s revision for its own', async () => {
    const before = makeRig();
    finishedRun(before);
    before.project.setTask(TASK, { review: { ...OUR_REVISION, by: 'someone else' } });
    saveLoop(before.dataDir, stored('recording'));
    const rig = makeRig({ from: before });
    await until(rig, () => state(rig) === 'stopped', 'letting go');
    assert.equal(rig.client.reviews.length, 0);
  });
});

describe('restart: starting', () => {
  it('starts the next run on the reviewed one', async () => {
    const rig = restart(stored('starting'));
    await until(rig, () => state(rig) === 'awaiting_run', 'the revision run');
    assert.equal(rig.client.starts[0]?.baseRun, RUN_1);
    assert.equal(rig.client.starts.length, 1);
  });

  it('adopts a launch the earlier daemon started but did not note, and starts no second one', async () => {
    const before = makeRig();
    finishedRun(before);
    before.project.addLaunch(makeLaunch(NEW_LAUNCH, TASK, { state: 'running', outcome: null, startedAt: '2026-12-01T10:30:00.000Z' }));
    saveLoop(before.dataDir, stored('starting', { intentAt: '2026-12-01T10:20:00.000Z' }));
    const rig = makeRig({ from: before });
    await until(rig, () => state(rig) === 'awaiting_run', 'adopting');
    assert.equal(rig.client.starts.length, 0);
    const saved = loadLoops(rig.dataDir, PROJECT);
    assert.equal(saved.ok && saved.value.loops[0]?.launchId, NEW_LAUNCH);
  });
});

describe('restart: awaiting_run', () => {
  it('goes on to the next round when the run completed meanwhile', async () => {
    const rig = restart(stored('awaiting_run', { launchId: NEW_LAUNCH }), { script: () => findingsAnswer([]) });
    rig.project.addLaunch(makeLaunch(NEW_LAUNCH, TASK, { state: 'running', outcome: null, startedAt: '2026-12-01T10:30:00.000Z' }));
    completeLastLaunch(rig, RUN_2);
    await until(rig, () => state(rig) === 'clean', 'the clean end');
    assert.deepEqual(rig.engine.loopOf(PROJECT, TASK)?.rounds.map((round) => round.n), [1, 2]);
  });

  it('waits while the run still works', async () => {
    const rig = restart(stored('awaiting_run', { launchId: NEW_LAUNCH }));
    rig.project.addLaunch(makeLaunch(NEW_LAUNCH, TASK, { state: 'running', outcome: null, startedAt: '2026-12-01T10:30:00.000Z' }));
    await until(rig, () => rig.announced.length >= 0, 'a pass');
    assert.equal(state(rig), 'awaiting_run');
  });

  it('fails when the launch is interrupted', async () => {
    const rig = restart(stored('awaiting_run', { launchId: NEW_LAUNCH }));
    rig.project.addLaunch(makeLaunch(NEW_LAUNCH, TASK, { state: 'interrupted', outcome: null }));
    await until(rig, () => state(rig) === 'failed', 'failing');
    assert.match(rig.engine.loopOf(PROJECT, TASK)?.reason?.message ?? '', /interrupted/u);
  });

  it('fails when the launch is gone for longer than the grace time, not before', async () => {
    const fresh = restart(stored('awaiting_run', { launchId: NEW_LAUNCH, updatedAt: new Date(Date.parse(NOW) + 20).toISOString() }));
    await until(fresh, () => fresh.announced.length >= 0, 'a pass');
    assert.equal(state(fresh), 'awaiting_run');
    const old = restart(stored('awaiting_run', { launchId: NEW_LAUNCH, updatedAt: '2026-11-01T00:00:00.000Z' }));
    await until(old, () => state(old) === 'failed', 'failing');
    assert.equal(old.engine.loopOf(PROJECT, TASK)?.reason?.code, 'LAUNCH_MISSING');
  });
});

describe('restart: verifying', () => {
  const clean = { rounds: [doneRound({ findings: [], verdict: 'clean', counts: { P0: 0, P1: 0, P2: 0, P3: 0, P4: 0 } })] };

  it('runs the checks when the earlier daemon recorded none', async () => {
    const rig = restart(stored('verifying', clean));
    await until(rig, () => state(rig) === 'clean', 'the verification');
    assert.deepEqual(rig.client.calls, [`verify ${TASK} ${RUN_1}`]);
    assert.equal(rig.engine.loopOf(PROJECT, TASK)?.verification?.status, 'passed');
  });

  it('adopts a current verification recorded after the step began, and does not run the checks again', async () => {
    const before = makeRig();
    finishedRun(before);
    before.project.setTask(TASK, { verifications: [makeVerification(RUN_1, 'passed', { verifiedAt: '2026-12-01T10:05:00.000Z' })] });
    saveLoop(before.dataDir, stored('verifying', { ...clean, autoAcceptRequested: true, intentAt: '2026-12-01T10:00:00.000Z' }));
    const rig = makeRig({ from: before });
    await until(rig, () => state(rig) === 'accepted', 'accepted');
    assert.deepEqual(rig.client.calls.map((call) => call.split(' ')[0]), ['apply', 'review']);
  });

  it('does not adopt a verification from before the step began or one that is not current', async () => {
    for (const patch of [{ verifiedAt: '2026-12-01T09:00:00.000Z' }, { current: false, staleReasons: ['candidate'] }]) {
      const before = makeRig();
      finishedRun(before);
      before.project.setTask(TASK, { verifications: [makeVerification(RUN_1, 'passed', { verifiedAt: '2026-12-01T10:05:00.000Z', ...patch })] });
      saveLoop(before.dataDir, stored('verifying', { ...clean, intentAt: '2026-12-01T10:00:00.000Z' }));
      const rig = makeRig({ from: before });
      await until(rig, () => state(rig) === 'clean', 'the verification');
      assert.deepEqual(rig.client.calls, [`verify ${TASK} ${RUN_1}`]);
    }
  });
});

describe('restart: applying and accepting', () => {
  const auto = { autoAcceptRequested: true };
  const verified = (rig: Rig): void => {
    rig.project.setTask(TASK, { verifications: [makeVerification(RUN_1, 'passed')] });
  };

  it('stops at the operator, applying nothing, when no current passed verification backs the apply', async () => {
    const rig = restart(stored('applying', auto));
    await until(rig, () => state(rig) === 'clean', 'held at the operator');
    assert.equal(rig.client.calls.length, 0);
    assert.match(rig.engine.loopOf(PROJECT, TASK)?.autoAccept.note ?? '', /not current any more/u);
  });

  it('applies, then records accepted', async () => {
    const before = makeRig();
    finishedRun(before);
    verified(before);
    saveLoop(before.dataDir, stored('applying', { ...auto, rounds: [doneRound({ findings: [], verdict: 'clean', counts: { P0: 0, P1: 0, P2: 0, P3: 0, P4: 0 } })] }));
    const rig = makeRig({ from: before });
    await until(rig, () => state(rig) === 'accepted', 'accepted');
    assert.deepEqual(rig.client.calls.map((call) => call.split(' ')[0]), ['apply', 'review']);
  });

  it('does not apply twice when the CLI already holds the apply', async () => {
    const before = makeRig();
    finishedRun(before);
    before.project.setTask(TASK, { applied: { runId: RUN_1, appliedAt: NOW, files: 1 }, verifications: [makeVerification(RUN_1, 'passed')] });
    saveLoop(before.dataDir, stored('applying', auto));
    const rig = makeRig({ from: before });
    await until(rig, () => state(rig) === 'accepted', 'accepted');
    assert.deepEqual(rig.client.calls.map((call) => call.split(' ')[0]), ['review']);
  });

  it('does not accept twice when the CLI already holds the acceptance', async () => {
    const before = makeRig();
    finishedRun(before);
    before.project.setTask(TASK, { applied: { runId: RUN_1, appliedAt: NOW, files: 1 }, review: { ...OUR_REVISION, verdict: 'accepted' } });
    saveLoop(before.dataDir, stored('accepting', auto));
    const rig = makeRig({ from: before });
    await until(rig, () => state(rig) === 'accepted', 'accepted');
    assert.equal(rig.client.calls.length, 0);
  });
});

describe('restart: ended loops and damaged files', () => {
  it('keeps every ended state as it was, and does nothing for it', async () => {
    for (const ended of ['clean', 'limit', 'failed', 'stopped', 'accepted', 'reviewed'] as const) {
      const rig = restart(stored(ended));
      await until(rig, () => rig.engine.snapshotData(PROJECT) !== undefined, 'a pass');
      await rig.engine.idle(PROJECT);
      assert.equal(state(rig), ended);
      assert.equal(rig.client.calls.length + rig.starts.count, 0);
    }
  });

  it('skips a loop file it cannot read, says so, and keeps the file', async () => {
    const rig = restart(stored('clean'));
    const folder = join(rig.dataDir, 'reviews', PROJECT, 'loops');
    writeFileSync(join(folder, 'broken.json'), '{ nope');
    mkdirSync(join(folder, 'dir.json'));
    const again = makeRig({ from: rig });
    await until(again, () => again.announced.length > 0, 'the notice');
    assert.match(again.announced.join(' '), /broken\.json/u);
    assert.equal(state(again), 'clean');
    assert.equal(loadLoops(rig.dataDir, PROJECT).ok, true);
  });

  it('refuses a loop file with an unknown state', () => {
    const rig = restart(stored('clean'));
    const loaded = loadLoops(rig.dataDir, PROJECT);
    assert.equal(loaded.ok && loaded.value.loops.length, 1);
    const odd = { ...stored('clean'), state: 'dancing' };
    writeFileSync(join(rig.dataDir, 'reviews', PROJECT, 'loops', 'odd.json'), JSON.stringify(odd));
    const again = loadLoops(rig.dataDir, PROJECT);
    assert.equal(again.ok && again.value.skipped.includes('odd.json'), true);
  });
});
