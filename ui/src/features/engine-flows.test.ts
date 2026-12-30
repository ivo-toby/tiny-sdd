import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { Failure, Result } from '../result.js';
import { writeStubBinary } from '../testing.js';
import { approve, createFeature, register } from './action-ops.js';
import { clean, finding, findings, happyPath, ID, loopState, makeFeatureRig, PROJECT, receivedMessages, setScript, target, until, type FeatureRig, type Step } from './engine-rig.js';
import { documentView, featureDetail, listFeatures } from './queries.js';
import { anotherRound, decideFinding, startRun, stopRun } from './run-ops.js';
import { loadFeatures } from './store.js';

function value<T>(result: Result<T>): T {
  if (!result.ok) {
    assert.fail(`${result.error.code}: ${result.error.message}`);
  }
  return result.value;
}

function failure<T>(result: Result<T>): Failure {
  if (result.ok) {
    assert.fail('expected a refusal');
  }
  return result.error;
}

const KEY = `${PROJECT}\u0000${ID}`;

/** The writer of the brief: `answers` for the first write, and a plain copy for every revision. */
function briefSteps(rig: FeatureRig, answers: Step['answers']): Step[] {
  return [
    { when: ['Write the brief of change'], answers },
    { when: ['Revise the brief of change'], answers: [{ copy: copyBrief(rig), text: 'Revised it.' }] },
  ];
}

function copyBrief(rig: FeatureRig): { readonly from: string; readonly to: string }[] {
  return [{ from: join(rig.fixture, 'changes', ID, 'proposal.md'), to: `changes/${ID}/proposal.md` }];
}

async function newRig(options: Parameters<typeof makeFeatureRig>[0] = {}): Promise<FeatureRig> {
  const rig = makeFeatureRig(options);
  value(await createFeature(rig.engine, { projectId: PROJECT, id: ID, title: 'Broker recut' }));
  return rig;
}

function loopOf(rig: FeatureRig): NonNullable<ReturnType<FeatureRig['engine']['get']>>['docs']['brief'] {
  return rig.engine.get(KEY)?.docs.brief;
}

describe('refusals, each with its code', () => {
  it('names the setting that is missing, and refuses the same model for writer and reviewer', async () => {
    const missing = await newRig({ documentReviewer: {} });
    assert.equal(failure(await startRun(missing.engine, target('brief'), {})).code, 'DOCUMENT_REVIEWER_NOT_CONFIGURED');
    const same = await newRig({ documentReviewer: { provider: 'writer-provider', model: 'writer-model' } });
    const refusal = failure(await startRun(same.engine, target('brief'), {}));
    assert.equal(refusal.code, 'FEATURE_SAME_MODEL');
    assert.match(refusal.message, /different model/u);
    const list = value(await listFeatures(same.engine, PROJECT));
    assert.equal(list.settings.problem?.code, 'FEATURE_SAME_MODEL');
    assert.equal(loopState(same, 'brief'), 'none');
  });

  it('refuses unknown features and documents, bad ids, a later document before the earlier one, and a stage that is not ready', async () => {
    const rig = await newRig();
    assert.equal(failure(await startRun(rig.engine, target('brief', 'nothing-here'), {})).code, 'FEATURE_NOT_FOUND');
    assert.equal(failure(await startRun(rig.engine, target('brief', '../x'), {})).code, 'FEATURE_INVALID_ID');
    assert.equal(failure(await documentView(rig.engine, PROJECT, ID, 'plan')).code, 'FEATURE_DOC_UNKNOWN');
    assert.equal(failure(await startRun(rig.engine, target('design'), {})).code, 'FEATURE_NOT_POSSIBLE');
    assert.equal(failure(await startRun(rig.engine, target('slices'), {})).code, 'FEATURE_NOT_POSSIBLE');
    assert.equal(failure(await stopRun(rig.engine, target('brief'))).code, 'FEATURE_NOT_RUNNING');
    assert.equal(failure(await anotherRound(rig.engine, target('brief'), {})).code, 'FEATURE_NO_LOOP');
    assert.equal(failure(await decideFinding(rig.engine, target('brief'), { findingId: 'F1', decision: 'leave' })).code, 'FEATURE_FINDING_NOT_FOUND');
    const view = value(await documentView(rig.engine, PROJECT, ID, 'design'));
    assert.equal(view.actions.start.ok, false);
    assert.equal(view.actions.approve.ok, false);
  });

  it('lets the CLI refuse a wrong digest and a registration of unapproved documents, and keeps its codes', async () => {
    const rig = await newRig();
    setScript(rig, happyPath(rig));
    value(await startRun(rig.engine, target('brief'), {}));
    await until(rig, () => loopState(rig, 'brief') === 'clean', 'a clean brief');
    const wrong = failure(await approve(rig.engine, { ...target('brief'), by: 'ivo', digest: '0'.repeat(64) }));
    assert.equal(wrong.cli?.code, 'CHANGE_DIGEST_MISMATCH');
    assert.equal(failure(await register(rig.engine, { projectId: PROJECT, featureId: ID })).cli?.code, 'CHANGE_DOC_NOT_APPROVED');
    const view = value(await documentView(rig.engine, PROJECT, ID, 'brief'));
    value(await approve(rig.engine, { ...target('brief'), by: 'ivo', digest: view.digest ?? '' }));
    const locked = failure(await startRun(rig.engine, target('brief'), {}));
    assert.equal(locked.code, 'FEATURE_DOC_LOCKED');
    const waiting = failure(await startRun(rig.engine, target('brief'), { reopen: true }));
    assert.equal(waiting.code, 'FEATURE_WAITING');
    value(await anotherRound(rig.engine, target('brief'), { reopen: true, note: 'Rework the scope.' }));
    await rig.engine.close();
  });
});

describe('rounds', () => {
  it('sends blocking findings back to the writer and ends clean; a finding below the threshold is shown, and "send" starts a round for it', async () => {
    const rig = await newRig();
    setScript(rig, [
      ...briefSteps(rig, [{ copy: copyBrief(rig), text: 'Wrote it.' }]),
      { when: ['Review the brief'], answers: [{ text: findings(finding('F1', 'P1'), finding('F2', 'P4')) }, { text: findings(finding('F3', 'P4')) }, { text: clean() }] },
    ]);
    value(await startRun(rig.engine, target('brief'), { instruction: 'A broker between two systems.' }));
    await until(rig, () => loopState(rig, 'brief') === 'clean', 'a clean brief');
    const view = value(await documentView(rig.engine, PROJECT, ID, 'brief'));
    assert.equal(view.loop?.rounds.length, 2);
    assert.deepEqual(view.loop.rounds[0]?.findings.map((item) => [item.id, item.aboveThreshold]), [['F1', true], ['F2', false]]);
    assert.deepEqual(view.below.map((item) => [item.id, item.decision]), [['F3', null]]);
    assert.ok(receivedMessages(rig).some((message) => message.includes('Problem F1') && message.includes('Revise the brief')));
    // The small remark of the first check went along with the serious one, without a decision of the operator.
    assert.ok(receivedMessages(rig).some((message) => message.includes('Problem F1') && message.includes('Problem F2')));
    assert.ok(existsSync(join(rig.repo, 'docs', 'reviews', 'features', ID, 'brief-round-1.md')));
    const reviewerSessions = readdirSync(join(rig.dataDir, 'features', PROJECT, 'sessions')).filter((name) => name.endsWith('-brief-reviewer.jsonl'));
    assert.equal(reviewerSessions.length, 1);
    const left = value(await decideFinding(rig.engine, target('brief'), { findingId: 'F3', decision: 'leave' }));
    assert.equal(left.loop.state, 'clean');
    assert.equal(failure(await decideFinding(rig.engine, target('brief'), { findingId: 'F1', decision: 'send' })).code, 'FEATURE_FINDING_NOT_FOUND');
    const sent = value(await decideFinding(rig.engine, target('brief'), { findingId: 'F3', decision: 'send' }));
    assert.equal(sent.loop.state, 'writing');
    await until(rig, () => loopState(rig, 'brief') === 'clean' && (loopOf(rig)?.rounds.length ?? 0) === 3, 'the round for the sent finding');
    assert.ok(receivedMessages(rig).some((message) => message.includes('sent by the operator') && message.includes('Problem F3')));
    assert.equal(failure(await decideFinding(rig.engine, target('brief'), { findingId: 'F3', decision: 'leave' })).code, 'FEATURE_FINDING_NOT_FOUND');
    await rig.engine.close();
  });

  it('waits at the round limit with the findings visible, and another round raises the limit', async () => {
    const rig = await newRig({ review: { maxRounds: 2 } });
    setScript(rig, [
      ...briefSteps(rig, [{ copy: copyBrief(rig), text: 'Wrote it.' }]),
      { when: ['Review the brief'], answers: [{ text: findings(finding('F1', 'P1')) }, { text: findings(finding('F2', 'P0')) }, { text: clean() }] },
    ]);
    value(await startRun(rig.engine, target('brief'), {}));
    await until(rig, () => loopState(rig, 'brief') === 'limit', 'the round limit');
    const view = value(await documentView(rig.engine, PROJECT, ID, 'brief'));
    assert.equal(view.loop?.reason?.code, 'ROUND_LIMIT');
    assert.equal(view.loop.used, 2);
    assert.equal(view.loop.maxRounds, 2);
    assert.deepEqual(view.loop.rounds[1]?.findings.map((item) => item.id), ['F2']);
    assert.equal(view.actions.round.ok, true);
    assert.equal(view.actions.start.ok, false);
    const summary = value(await listFeatures(rig.engine, PROJECT)).features[0];
    assert.equal(summary?.waits.step, 'limit');
    assert.deepEqual(summary.findings, { aboveThreshold: 1, belowThreshold: 0, belowOpen: 0 });
    value(await anotherRound(rig.engine, target('brief'), { note: 'Make the scope explicit.' }));
    await until(rig, () => loopState(rig, 'brief') === 'clean', 'a clean end after another round');
    assert.equal(loopOf(rig)?.maxRounds, 3);
    await rig.engine.close();
  });

  it('stops a run on request, and a stopped run starts again', async () => {
    const rig = await newRig();
    setScript(rig, [
      ...briefSteps(rig, [{ hang: true }, { copy: copyBrief(rig), text: 'Wrote it.' }]),
      { when: ['Review the brief'], answers: [{ text: clean() }] },
    ]);
    value(await startRun(rig.engine, target('brief'), {}));
    await until(rig, () => rig.engine.runOf(KEY, 'brief') !== undefined, 'the writer to run');
    assert.equal(failure(await startRun(rig.engine, target('brief'), {})).code, 'FEATURE_BUSY');
    assert.equal(failure(await approve(rig.engine, { ...target('brief'), by: 'ivo', digest: '1'.repeat(64) })).code, 'FEATURE_BUSY');
    value(await stopRun(rig.engine, target('brief')));
    await until(rig, () => rig.engine.runOf(KEY, 'brief') === undefined, 'the writer to end');
    assert.equal(loopState(rig, 'brief'), 'stopped');
    value(await startRun(rig.engine, target('brief'), {}));
    await until(rig, () => loopState(rig, 'brief') === 'clean', 'a clean brief');
    await rig.engine.close();
  });
});

describe('the writer stays in its folder', () => {
  it('stops the stage when a file outside changes/<id>/ was written, names it, reverts nothing and never reviews', async () => {
    const rig = await newRig();
    setScript(rig, [
      ...briefSteps(rig, [{ copy: copyBrief(rig), write: [{ path: join(rig.repo, 'README.md'), text: 'changed by the writer' }, { path: join(rig.repo, 'evil.txt'), text: 'x' }], text: 'Wrote it.' }]),
      { when: ['Review the brief'], answers: [{ text: clean() }] },
    ]);
    value(await startRun(rig.engine, target('brief'), {}));
    await until(rig, () => loopState(rig, 'brief') === 'failed', 'the guard to stop the stage');
    const loop = loopOf(rig);
    assert.equal(loop?.reason?.code, 'FEATURE_OUTSIDE_WRITE');
    assert.deepEqual(loop.reason.paths, ['README.md', 'evil.txt']);
    assert.equal(readFileSync(join(rig.repo, 'README.md'), 'utf8'), 'changed by the writer');
    assert.equal(loop.rounds[0]?.review.state, 'pending');
    assert.ok(!existsSync(join(rig.repo, 'docs', 'reviews', 'features')));
    assert.equal(value(await documentView(rig.engine, PROJECT, ID, 'brief')).loop?.reason?.paths?.length, 2);
    await rig.engine.close();
  });

  it('cannot check a project that is not a git repository, and says so instead of trusting the writer', async () => {
    const rig = await newRig({ git: false });
    setScript(rig, briefSteps(rig, [{ copy: copyBrief(rig), text: 'Wrote it.' }]));
    value(await startRun(rig.engine, target('brief'), {}));
    await until(rig, () => loopState(rig, 'brief') === 'failed', 'the guard to refuse');
    assert.equal(loopOf(rig)?.reason?.code, 'FEATURE_GUARD_UNAVAILABLE');
    await rig.engine.close();
  });
});

describe('a restart in the middle of a round', () => {
  it('resumes the stored loop: the writer is started again once, and the round ends clean', async () => {
    const rig = await newRig();
    setScript(rig, [
      ...briefSteps(rig, [{ hang: true }, { copy: copyBrief(rig), text: 'Wrote it.' }]),
      { when: ['Review the brief'], answers: [{ text: clean() }] },
    ]);
    value(await startRun(rig.engine, target('brief'), {}));
    await until(rig, () => rig.engine.turnRunning, 'the writer to work on its prompt');
    await rig.engine.close();
    const stored = loadFeatures(rig.dataDir, PROJECT);
    const saved = value(stored).features[0]?.docs.brief;
    assert.equal(saved?.state, 'writing');
    assert.equal(saved.rounds[0]?.writer.attempts, 1);
    const restarted = makeFeatureRig({ from: rig });
    await until(restarted, () => loopState(restarted, 'brief') === 'clean', 'the resumed round to end clean');
    assert.equal(restarted.engine.get(KEY)?.docs.brief?.rounds[0]?.writer.attempts, 2);
    assert.equal(restarted.engine.get(KEY)?.docs.brief?.rounds.length, 1);
    await restarted.engine.close();
  });

  it('gives up after two starts of the same turn instead of looping on a writer that never finishes', async () => {
    const rig = await newRig();
    setScript(rig, briefSteps(rig, [{ hang: true }]));
    value(await startRun(rig.engine, target('brief'), {}));
    await until(rig, () => rig.engine.runOf(KEY, 'brief') !== undefined, 'the first writer to run');
    await rig.engine.close();
    const second = makeFeatureRig({ from: rig });
    await until(second, () => second.engine.runOf(KEY, 'brief') !== undefined, 'the second writer to run');
    await second.engine.close();
    const third = makeFeatureRig({ from: rig });
    await until(third, () => loopState(third, 'brief') === 'failed', 'the cap');
    assert.equal(third.engine.get(KEY)?.docs.brief?.reason?.code, 'REVIEW_RUN_FAILED');
    await third.engine.close();
  });
});

describe('an older tinysdd CLI', () => {
  it('is named once, with the missing subcommands, and nothing runs', async () => {
    const root = (await newRig()).root;
    const old = writeStubBinary(root, 'old-tinysdd', '{"ok":true,"data":{"help":"tinysdd change <subcommand> [flags]\\\\n\\\\n  validate  Validate a change file.\\\\n  export    Export a slice bundle."}}');
    const rig = makeFeatureRig({ supportBinary: old });
    const refusal = failure(await listFeatures(rig.engine, PROJECT));
    assert.equal(refusal.code, 'TINYSDD_CHANGE_UNSUPPORTED');
    assert.match(refusal.message, /upgrade the CLI/u);
    assert.deepEqual(refusal.details, { missing: ['new', 'list', 'status', 'approve', 'skip', 'register'], binary: { path: old, version: 'test' } });
    assert.equal(failure(await createFeature(rig.engine, { projectId: PROJECT, id: 'x', title: 'x' })).code, 'TINYSDD_CHANGE_UNSUPPORTED');
    assert.equal(failure(await featureDetail(rig.engine, PROJECT, ID)).code, 'TINYSDD_CHANGE_UNSUPPORTED');
    assert.equal(failure(await startRun(rig.engine, target('brief'), {})).code, 'TINYSDD_CHANGE_UNSUPPORTED');
    await rig.engine.close();
  });
});

describe('the snapshot part of the document loop', () => {
  it('is announced when the list the loop read changed, so the page learns what waits without another event', async () => {
    const rig = makeFeatureRig();
    value(await createFeature(rig.engine, { projectId: PROJECT, id: ID, title: 'Broker recut' }));
    const before = rig.project.announced;
    await until(rig, () => rig.engine.listOf(PROJECT)?.entries.length === 1, 'the list to be read');
    assert.ok(rig.project.announced > before, 'the first read of a changed list announces');
    const after = rig.project.announced;
    rig.engine.request(PROJECT);
    await rig.engine.idle(PROJECT);
    assert.equal(rig.project.announced, after, 'a read that finds the same list is quiet');
    await rig.engine.close();
  });
});
