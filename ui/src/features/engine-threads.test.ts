import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import type { ThreadView } from '../api/feature-contract.js';
import type { Failure, Result } from '../result.js';
import { createFeature } from './action-ops.js';
import { clean, ID, loopState, makeFeatureRig, PROJECT, setScript, target, until, type FeatureRig, type Step } from './engine-rig.js';
import { documentView } from './queries.js';
import { startRun } from './run-ops.js';
import { addComment, rejectProposal, replyThread, resolveThread, takeProposal } from './thread-ops.js';
import { loadFeatures } from './store.js';

const FENCE = '```';
const FILE = `changes/${ID}/proposal.md`;
/** The first line of the brief the scripted writer copies into the project. */
const FIRST = (readFileSync(fileURLToPath(new URL('../../../examples/artifact-format/changes/broker-recut/proposal.md', import.meta.url)), 'utf8').split('\n')[0]) ?? '';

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

function proposal(block: Record<string, unknown>, prose = 'My answer.'): string {
  return `${prose}\n\n${FENCE}json\n${JSON.stringify({ tinysddProposal: 1, ...block })}\n${FENCE}\n`;
}

function steps(rig: FeatureRig, answers: Step['answers']): Step[] {
  const copy = [{ from: join(rig.fixture, 'changes', ID, 'proposal.md'), to: FILE }];
  return [
    { when: ['Write the brief of change'], answers: [{ copy, text: 'Wrote it.' }] },
    { when: ['Review the brief of change'], answers: [{ text: clean() }] },
    { when: ['The operator selected a passage'], answers },
  ];
}

/** A brief that was written and reviewed clean, and the first line of it. */
async function briefRig(answers: Step['answers']): Promise<{ readonly rig: FeatureRig; readonly first: string }> {
  const rig = makeFeatureRig();
  value(await createFeature(rig.engine, { projectId: PROJECT, id: ID, title: 'Broker recut' }));
  setScript(rig, steps(rig, answers));
  value(await startRun(rig.engine, target('brief'), {}));
  await until(rig, () => loopState(rig, 'brief') === 'clean', 'a clean brief');
  return { rig, first: readFileSync(join(rig.repo, FILE), 'utf8').split('\n')[0] ?? '' };
}

async function viewOf(rig: FeatureRig, id: string): Promise<ThreadView> {
  const found = value(await documentView(rig.engine, PROJECT, ID, 'brief')).threads.find((thread) => thread.id === id);
  assert.ok(found !== undefined);
  return found;
}

async function comment(rig: FeatureRig, quote: string, text = 'Is this precise enough?'): Promise<string> {
  return value(await addComment(rig.engine, { projectId: PROJECT, featureId: ID, doc: 'brief', file: FILE, quote, text })).id;
}

const on = (threadId: string): { readonly projectId: string; readonly featureId: string; readonly doc: 'brief'; readonly threadId: string } => ({ projectId: PROJECT, featureId: ID, doc: 'brief', threadId });

describe('feedback on a selection: a proposal, taken exactly once', () => {
  it('shows the proposal as old and new text, applies it only on take, records a version, and refuses a second take', async () => {
    const { rig, first } = await briefRig([{ text: proposal({ explanation: 'Say it plainly.', file: FILE, old: FIRST, new: 'A plain first line.' }) }]);
    assert.equal(first, FIRST);
    const id = await comment(rig, first);
    await until(rig, () => rig.engine.get(`${PROJECT}\u0000${ID}`)?.threads[0]?.state === 'proposed', 'the writer to propose');
    const thread = await viewOf(rig, id);
    assert.deepEqual([thread.proposal?.old, thread.proposal?.new, thread.proposal?.applicable], [first, 'A plain first line.', { ok: true }]);
    assert.equal(thread.messages.length, 2);
    assert.equal(readFileSync(join(rig.repo, FILE), 'utf8').split('\n')[0], first);
    const before = value(await documentView(rig.engine, PROJECT, ID, 'brief'));
    const taken = value(await takeProposal(rig.engine, { ...on(id), proposalId: thread.proposal?.id ?? '' }));
    assert.equal(taken.state, 'taken');
    assert.equal(readFileSync(join(rig.repo, FILE), 'utf8').split('\n')[0], 'A plain first line.');
    const after = value(await documentView(rig.engine, PROJECT, ID, 'brief'));
    assert.notEqual(after.digest, before.digest);
    assert.equal(after.version, before.version + 1);
    assert.equal(after.changedSinceReview, true);
    assert.equal(failure(await takeProposal(rig.engine, { ...on(id), proposalId: thread.proposal?.id ?? '' })).code, 'FEATURE_PROPOSAL_MISSING');
    await rig.engine.close();
  });

  it('refuses to take a proposal for a document that changed after the writer saw it, and rejecting leaves the file alone', async () => {
    const { rig, first } = await briefRig([{ text: proposal({ explanation: 'Change it.', file: FILE, old: FIRST, new: 'Another line.' }) }]);
    const id = await comment(rig, first);
    await until(rig, () => rig.engine.get(`${PROJECT}\u0000${ID}`)?.threads[0]?.state === 'proposed', 'the proposal');
    const proposalId = (await viewOf(rig, id)).proposal?.id ?? '';
    const path = join(rig.repo, FILE);
    writeFileSync(path, `${readFileSync(path, 'utf8')}\nAn edit by the operator.\n`);
    const view = await viewOf(rig, id);
    assert.equal(view.proposal?.applicable?.ok, false);
    assert.equal(failure(await takeProposal(rig.engine, { ...on(id), proposalId })).code, 'FEATURE_PROPOSAL_STALE');
    const rejected = value(await rejectProposal(rig.engine, { ...on(id), proposalId }));
    assert.equal(rejected.state, 'rejected');
    assert.ok(!readFileSync(path, 'utf8').includes('Another line.'));
    assert.equal(failure(await rejectProposal(rig.engine, { ...on(id), proposalId })).code, 'FEATURE_PROPOSAL_MISSING');
    await rig.engine.close();
  });

  it('does not apply a quote that occurs twice, and does not apply a file outside the document', async () => {
    const ambiguous = await briefRig([{ text: proposal({ explanation: 'Edit.', file: FILE, old: 'and', new: 'AND' }) }, { text: proposal({ explanation: 'Edit.', file: 'README.md', old: 'a', new: 'b' }) }]);
    assert.ok(readFileSync(join(ambiguous.rig.repo, FILE), 'utf8').split('and').length > 2);
    const id = await comment(ambiguous.rig, 'and');
    await until(ambiguous.rig, () => ambiguous.rig.engine.get(`${PROJECT}\u0000${ID}`)?.threads[0]?.state === 'failed', 'the ambiguous quote to be refused');
    assert.equal((await viewOf(ambiguous.rig, id)).failure?.code, 'FEATURE_QUOTE_AMBIGUOUS');
    const second = await comment(ambiguous.rig, 'x');
    await until(ambiguous.rig, () => threadStateOf(ambiguous.rig, second) === 'failed', 'the foreign file to be refused');
    assert.equal((await viewOf(ambiguous.rig, second)).failure?.code, 'FEATURE_FILE_INVALID');
    await ambiguous.rig.engine.close();
  });

  it('keeps an answer without a change as a note, refuses an answer without the block, and a reply asks again', async () => {
    const { rig, first } = await briefRig([{ text: proposal({ explanation: 'It is fine as it is.', file: null, old: null, new: null }) }, { text: 'No block at all.' }, { text: proposal({ explanation: 'Fixed.', file: FILE, old: 'x-not-there', new: 'y' }) }]);
    const id = await comment(rig, first);
    await until(rig, () => threadStateOf(rig, id) === 'noted', 'a noted thread');
    assert.deepEqual((await viewOf(rig, id)).messages.map((message) => message.role), ['operator', 'writer']);
    value(await replyThread(rig.engine, on(id), 'Are you sure?'));
    await until(rig, () => threadStateOf(rig, id) === 'failed', 'the missing block to be refused');
    assert.equal((await viewOf(rig, id)).failure?.code, 'FEATURE_PROPOSAL_INVALID');
    value(await replyThread(rig.engine, on(id), 'Try again.'));
    await until(rig, () => rig.engine.get(`${PROJECT}\u0000${ID}`)?.threads[0]?.failure?.code === 'FEATURE_QUOTE_NOT_FOUND', 'the stale quote');
    assert.equal((await viewOf(rig, id)).failure?.code, 'FEATURE_QUOTE_NOT_FOUND');
    assert.equal(value(await resolveThread(rig.engine, on(id))).state, 'resolved');
    await rig.engine.close();
  });

  it('refuses a comment on a file that is not the document, without text, or on a thread that does not exist', async () => {
    const { rig } = await briefRig([{ text: 'x' }]);
    assert.equal(failure(await addComment(rig.engine, { projectId: PROJECT, featureId: ID, doc: 'brief', file: 'README.md', quote: 'x', text: 'y' })).code, 'FEATURE_FILE_INVALID');
    assert.equal(failure(await addComment(rig.engine, { projectId: PROJECT, featureId: ID, doc: 'brief', file: FILE, quote: 'x', text: '  ' })).code, 'FEATURE_NOT_POSSIBLE');
    assert.equal(failure(await replyThread(rig.engine, on('t-nothing'), 'hi')).code, 'FEATURE_THREAD_NOT_FOUND');
    assert.equal(failure(await takeProposal(rig.engine, { ...on('t-nothing'), proposalId: 'p' })).code, 'FEATURE_THREAD_NOT_FOUND');
    await rig.engine.close();
  });

  it('answers the question after a restart in the middle of the writer', async () => {
    const { rig, first } = await briefRig([{ hang: true }, { text: proposal({ explanation: 'Say it plainly.', file: FILE, old: FIRST, new: 'Plain.' }) }]);
    const id = await comment(rig, first);
    await until(rig, () => threadStateOf(rig, id) === 'answering' && rig.engine.turnRunning, 'the writer to work on the question');
    await rig.engine.close();
    const saved = value(loadFeatures(rig.dataDir, PROJECT)).features[0]?.threads[0];
    assert.equal(saved?.attempts, 1);
    const restarted = makeFeatureRig({ from: rig });
    await until(restarted, () => threadStateOf(restarted, id) === 'proposed', 'the resumed question to be answered');
    assert.equal(restarted.engine.get(`${PROJECT}\u0000${ID}`)?.threads[0]?.attempts, 2);
    await restarted.engine.close();
  });
});

function threadStateOf(rig: FeatureRig, id: string): string | undefined {
  return rig.engine.get(`${PROJECT}\u0000${ID}`)?.threads.find((thread) => thread.id === id)?.state;
}
