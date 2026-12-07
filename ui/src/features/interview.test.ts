import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { InterviewView } from '../api/interview-contract.js';
import type { Failure, Result } from '../result.js';
import { writeStubBinary } from '../testing.js';
import { createFeature } from './action-ops.js';
import { asks, clean, finishes, ID, loopState, makeFeatureRig, PROJECT, receivedMessages, setScript, target, until, type FeatureRig, type Step } from './engine-rig.js';
import { answerInterview, createFromFile, discardInterview, enoughInterview, retryInterview, startInterview } from './interview-ops.js';
import { loadInterviews } from './interview-store.js';
import { documentView, listFeatures } from './queries.js';
import { startRun } from './run-ops.js';

const SENTENCE = 'Notify me on Telegram when a pull request gets a review';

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

function turn(n: number, ...answers: Step['answers'][number][]): Step {
  return { when: [`Interview turn: question ${String(n)} of`], answers };
}

/** The writer of the brief, and a clean reviewer, as for the document loop. */
function documentSteps(rig: FeatureRig): Step[] {
  return [
    { when: ['Write the brief of change'], answers: [{ copy: [{ from: join(rig.fixture, 'changes', ID, 'proposal.md'), to: `changes/${ID}/proposal.md` }], text: 'Wrote proposal.md.' }] },
    { when: ['Review the brief'], answers: [{ text: clean() }] },
  ];
}

async function interviewViews(rig: FeatureRig): Promise<readonly InterviewView[]> {
  return value(await listFeatures(rig.engine, PROJECT)).interviews;
}

async function start(rig: FeatureRig, sentence = SENTENCE): Promise<string> {
  return value(await startInterview(rig.engine, { projectId: PROJECT, sentence })).id;
}

async function phase(rig: FeatureRig, id: string): Promise<string> {
  return (await interviewViews(rig)).find((item) => item.id === id)?.phase ?? 'gone';
}

async function untilPhase(rig: FeatureRig, id: string, wanted: string): Promise<void> {
  let seen = '';
  await until(rig, () => {
    seen = rig.engine.interview(PROJECT, id)?.phase ?? 'gone';
    return { turn: 'thinking', question: 'asking', failed: 'failed', finishing: 'finishing', created: 'created', gone: 'gone' }[seen] === wanted;
  }, `the interview to be ${wanted} (it is ${seen})`);
}

async function answer(rig: FeatureRig, id: string, question: number, body: { option?: number; text?: string; delegate?: true }): Promise<InterviewView> {
  return value(await answerInterview(rig.engine, { projectId: PROJECT, interviewId: id }, { question, ...body }));
}

function newRig(options: Parameters<typeof makeFeatureRig>[0] = {}): FeatureRig {
  return makeFeatureRig(options);
}

/** What the brief writer was told. */
function writerMessage(rig: FeatureRig): string {
  const found = receivedMessages(rig).find((message) => message.startsWith('Write the brief of change'));
  assert.notEqual(found, undefined, 'the brief writer was asked');
  return found ?? '';
}

function turns(rig: FeatureRig): string[] {
  return receivedMessages(rig).filter((message) => message.startsWith('Interview turn'));
}

describe('an interview from one sentence to a started brief stage', () => {
  it('asks one question at a time, creates the feature through the CLI and hands the whole interview to the brief writer', async () => {
    const rig = newRig();
    setScript(rig, [
      turn(1, { text: asks('Who uses it?', ['Only me', 'My team'], 4) }),
      turn(2, { text: asks('What should the message say?', ['The title', 'The title and link']) }),
      turn(3, { text: asks('Which notification channel?', ['Telegram', 'Email']) }),
      turn(4, { text: finishes({ open: ['What happens when Telegram is down?'] }) }),
      ...documentSteps(rig),
    ]);
    const id = await start(rig);
    // The model may already have answered by the time the phase is read, so only the end state is asserted.
    assert.ok(['thinking', 'asking'].includes(await phase(rig, id)));
    await untilPhase(rig, id, 'asking');
    const first = (await interviewViews(rig))[0];
    assert.equal(first?.current, 1);
    assert.deepEqual(first.progress, { n: 1, about: 4, max: 8 });
    assert.deepEqual(first.questions[0]?.options, ['Only me', 'My team']);
    assert.equal(first.model, 'writer-provider/writer-model');
    await answer(rig, id, 1, { option: 0 });
    await untilPhase(rig, id, 'asking');
    await answer(rig, id, 2, { text: 'The title, the author and the link.' });
    await untilPhase(rig, id, 'asking');
    const third = await answer(rig, id, 3, { delegate: true });
    assert.equal(third.delegated, 1);
    await untilPhase(rig, id, 'created');
    await until(rig, () => loopState(rig, 'brief') === 'clean', 'the brief stage to end clean');

    const writer = writerMessage(rig);
    assert.ok(writer.includes(SENTENCE));
    assert.ok(writer.includes('Q1: Who uses it?') && writer.includes('A1: Only me'));
    assert.ok(writer.includes('A2: The title, the author and the link.'));
    assert.ok(writer.includes('Decisions left to the writer') && writer.includes('Q3: Which notification channel?'));
    assert.ok(writer.includes('What happens when Telegram is down?') && writer.includes('Open questions'));
    assert.ok(turns(rig)[2]?.includes('A1:') === true && turns(rig)[2]?.includes('Only me') === true);
    assert.ok(existsSync(join(rig.repo, 'changes', ID, 'proposal.md')));

    const list = value(await listFeatures(rig.engine, PROJECT));
    assert.deepEqual(list.interviews, [], 'an interview that made its feature is not "in progress"');
    const doc = value(await documentView(rig.engine, PROJECT, ID, 'brief'));
    assert.equal(doc.interview?.id, id);
    assert.equal(doc.interview.phase, 'created');
    assert.equal(doc.interview.featureId, ID);
    assert.equal(doc.interview.questions.length, 3);
    assert.equal(value(await documentView(rig.engine, PROJECT, ID, 'design')).interview, null);
    await rig.engine.close();
  });

  it('makes the id unique when the proposed one is taken', async () => {
    const rig = newRig();
    value(await createFeature(rig.engine, { projectId: PROJECT, id: ID, title: 'Already here' }));
    setScript(rig, [turn(1, { text: finishes() }), { when: ['Write the brief of change "broker-recut-2"'], answers: [{ hang: true }] }]);
    const id = await start(rig);
    await untilPhase(rig, id, 'created');
    assert.equal(rig.engine.interview(PROJECT, id)?.featureId, `${ID}-2`);
    assert.ok(existsSync(join(rig.repo, 'changes', `${ID}-2`)));
    await rig.engine.close();
  });
});

describe('changing an earlier answer', () => {
  it('drops what came after it and continues the interview from there', async () => {
    const rig = newRig();
    setScript(rig, [
      turn(1, { text: asks('Who uses it?', ['Only me', 'My team']) }),
      turn(2, { text: asks('Which channel?', ['Telegram', 'Email']) }, { text: asks('Which team size?', ['Two', 'Ten']) }),
      turn(3, { text: asks('How often?', ['Always', 'Daily']) }),
    ]);
    const id = await start(rig);
    await untilPhase(rig, id, 'asking');
    await answer(rig, id, 1, { option: 0 });
    await untilPhase(rig, id, 'asking');
    await answer(rig, id, 2, { option: 1 });
    await untilPhase(rig, id, 'asking');
    assert.equal(rig.engine.interview(PROJECT, id)?.questions.length, 3);
    const changed = await answer(rig, id, 1, { option: 1 });
    assert.equal(changed.questions.length, 1, 'the later questions are gone at once');
    assert.equal(changed.questions[0]?.answer?.text, 'My team');
    await untilPhase(rig, id, 'asking');
    const after = rig.engine.interview(PROJECT, id);
    assert.deepEqual(after?.questions.map((item) => item.text), ['Who uses it?', 'Which team size?']);
    const last = turns(rig).at(-1);
    assert.ok(last?.includes('My team') === true && !last.includes('Which channel?'), 'the model is told the new answer and none of the dropped ones');
    const same = await answer(rig, id, 1, { option: 1 });
    assert.equal(same.questions.length, 2, 'the same answer again changes nothing');
    await rig.engine.close();
  });

  it('stops a model turn that runs for the old answers and ignores its reply', async () => {
    const rig = newRig();
    setScript(rig, [turn(1, { text: asks('Who uses it?', ['Only me', 'My team']) }), turn(2, { hang: true }, { text: asks('Fresh question?', ['A', 'B']) })]);
    const id = await start(rig);
    await untilPhase(rig, id, 'asking');
    await answer(rig, id, 1, { option: 0 });
    await until(rig, () => rig.engine.interviewRun(PROJECT, id) !== undefined && turns(rig).length === 2, 'the second turn to run');
    await answer(rig, id, 1, { option: 1 });
    await untilPhase(rig, id, 'asking');
    assert.deepEqual(rig.engine.interview(PROJECT, id)?.questions.map((item) => item.text), ['Who uses it?', 'Fresh question?']);
    await rig.engine.close();
  });

  it('refuses what is not a question of the interview, a suggested answer that does not exist, and an empty answer', async () => {
    const rig = newRig();
    setScript(rig, [turn(1, { text: asks('Who uses it?') })]);
    const id = await start(rig);
    await untilPhase(rig, id, 'asking');
    const at = { projectId: PROJECT, interviewId: id };
    assert.equal(failure(await answerInterview(rig.engine, at, { question: 7, text: 'x' })).code, 'INTERVIEW_NOT_POSSIBLE');
    assert.equal(failure(await answerInterview(rig.engine, at, { question: 1, option: 5 })).code, 'INTERVIEW_NOT_POSSIBLE');
    assert.equal(failure(await answerInterview(rig.engine, at, { question: 1, text: '   ' })).code, 'INVALID_BODY');
    assert.equal(failure(await answerInterview(rig.engine, { projectId: PROJECT, interviewId: 'i-000000000000' }, { question: 1, text: 'x' })).code, 'INTERVIEW_NOT_FOUND');
    assert.equal(failure(await answerInterview(rig.engine, { projectId: PROJECT, interviewId: '../x' }, { question: 1, text: 'x' })).code, 'INTERVIEW_NOT_FOUND');
    await rig.engine.close();
  });
});

describe('ending early, and the maximum', () => {
  it('"Enough, write the brief" ends the interview with what there is, with a title made from the sentence', async () => {
    const rig = newRig();
    setScript(rig, [turn(1, { text: asks('Who uses it?') }), turn(2, { text: asks('Which channel?') }), ...documentSteps(rig)]);
    const id = await start(rig);
    await untilPhase(rig, id, 'asking');
    await answer(rig, id, 1, { text: 'Only me' });
    await untilPhase(rig, id, 'asking');
    const ended = value(await enoughInterview(rig.engine, { projectId: PROJECT, interviewId: id }));
    assert.equal(ended.end?.reason, 'enough');
    assert.equal(ended.questions.length, 1, 'the question nobody answered is dropped');
    await untilPhase(rig, id, 'created');
    const created = rig.engine.interview(PROJECT, id)?.featureId ?? '';
    assert.equal(created, 'notify-me-on-telegram-when-a-pull-request-gets-a-review');
    await until(rig, () => rig.engine.get(`${PROJECT}\u0000${created}`)?.docs.brief !== undefined && receivedMessages(rig).some((message) => message.startsWith('Write the brief')), 'the brief writer to be asked');
    const writer = writerMessage(rig);
    assert.ok(writer.includes('Enough, write the brief') && writer.includes('A1: Only me'));
    assert.ok(!writer.includes('Which channel?'));
    await rig.engine.close();
  });

  it('can be ended before any question was answered', async () => {
    const rig = newRig();
    setScript(rig, [turn(1, { hang: true }), { when: ['Write the brief of change'], answers: [{ hang: true }] }]);
    const id = await start(rig);
    await until(rig, () => rig.engine.interviewRun(PROJECT, id) !== undefined, 'the first turn to run');
    value(await enoughInterview(rig.engine, { projectId: PROJECT, interviewId: id }));
    await untilPhase(rig, id, 'created');
    assert.equal(rig.engine.interview(PROJECT, id)?.questions.length, 0);
    await rig.engine.close();
  });

  it('ends by itself at the maximum number of questions, and says so, without asking the model again', async () => {
    const rig = newRig({ review: { maxQuestions: 2 } });
    setScript(rig, [turn(1, { text: asks('One?') }), turn(2, { text: asks('Two?') }), turn(3, { text: asks('Three?') }), ...documentSteps(rig)]);
    const id = await start(rig);
    await untilPhase(rig, id, 'asking');
    assert.equal((await interviewViews(rig))[0]?.maxQuestions, 2);
    await answer(rig, id, 1, { text: 'a' });
    await untilPhase(rig, id, 'asking');
    const second = await answer(rig, id, 2, { text: 'b' });
    assert.equal(second.end?.reason, 'maximum');
    await untilPhase(rig, id, 'created');
    await until(rig, () => receivedMessages(rig).some((message) => message.startsWith('Write the brief')), 'the brief writer to be asked');
    assert.equal(turns(rig).length, 2, 'no third turn');
    const writer = writerMessage(rig);
    assert.ok(writer.includes('reached its maximum number of questions'));
    await rig.engine.close();
  });

  it('applies a maximum lowered while a question waits: the next answer ends it', async () => {
    let max = 5;
    const rig = newRig();
    const config = rig.engine.deps.config;
    Object.defineProperty(config, 'review', { get: () => ({ maxQuestions: max }) });
    setScript(rig, [turn(1, { text: asks('One?') }), turn(2, { text: asks('Two?') }), ...documentSteps(rig)]);
    const id = await start(rig);
    await untilPhase(rig, id, 'asking');
    await answer(rig, id, 1, { text: 'a' });
    await untilPhase(rig, id, 'asking');
    max = 2;
    const ended = await answer(rig, id, 2, { text: 'b' });
    assert.equal(ended.end?.reason, 'maximum');
    await rig.engine.close();
  });
});

describe('a reply that does not parse, and a turn that fails', () => {
  it('shows an unparseable reply as a plain question with no suggested answers, and asks nothing again by itself', async () => {
    const rig = newRig();
    setScript(rig, [turn(1, { text: 'What is the one thing this must do? I could not format this as a block.' }, { text: asks('Never asked?') })]);
    const id = await start(rig);
    await untilPhase(rig, id, 'asking');
    const [shown] = await interviewViews(rig);
    assert.equal(shown?.questions[0]?.structured, false);
    assert.deepEqual(shown.questions[0].options, []);
    assert.equal(shown.questions[0].text, 'What is the one thing this must do? I could not format this as a block.');
    assert.equal(shown.progress?.about, null);
    assert.equal(turns(rig).length, 1, 'no silent retry');
    await rig.engine.close();
  });

  it('shows a failed turn with its error, and "Try again" asks again', async () => {
    const rig = newRig({ runTimeoutMs: 700 });
    setScript(rig, [turn(1, { hang: true }, { text: asks('Who uses it?') })]);
    const id = await start(rig);
    await untilPhase(rig, id, 'failed');
    const [failed] = await interviewViews(rig);
    assert.equal(failed?.failure?.code, 'REVIEW_RUN_FAILED');
    assert.match(failed.failure.message, /interviewer did not finish/u);
    assert.equal(failed.failedAt, 'turn');
    assert.equal(failure(await answerInterview(rig.engine, { projectId: PROJECT, interviewId: id }, { question: 1, text: 'x' })).code, 'INTERVIEW_NOT_POSSIBLE');
    const retried = value(retryInterview(rig.engine, { projectId: PROJECT, interviewId: id }));
    assert.equal(retried.phase, 'thinking');
    await untilPhase(rig, id, 'asking');
    assert.equal(failure(retryInterview(rig.engine, { projectId: PROJECT, interviewId: id })).code, 'INTERVIEW_NOT_POSSIBLE');
    await rig.engine.close();
  });

  it('lets the operator write the brief from what there is after a failed turn', async () => {
    const rig = newRig({ runTimeoutMs: 700 });
    setScript(rig, [turn(1, { text: asks('Who uses it?') }), turn(2, { hang: true }), ...documentSteps(rig)]);
    const id = await start(rig);
    await untilPhase(rig, id, 'asking');
    await answer(rig, id, 1, { text: 'Only me' });
    await untilPhase(rig, id, 'failed');
    value(await enoughInterview(rig.engine, { projectId: PROJECT, interviewId: id }));
    await untilPhase(rig, id, 'created');
    await until(rig, () => loopState(rig, 'brief', rig.engine.interview(PROJECT, id)?.featureId ?? '') !== 'none', 'the brief stage');
    await rig.engine.close();
  });

  it('treats an empty reply as a failed turn', async () => {
    const rig = newRig();
    setScript(rig, [turn(1, { text: '   ' })]);
    const id = await start(rig);
    await untilPhase(rig, id, 'failed');
    assert.equal((await interviewViews(rig))[0]?.failure?.code, 'REVIEW_OUTPUT_INVALID');
    await rig.engine.close();
  });
});

describe('a restart in the middle of a turn', () => {
  it('asks the turn again, once, and goes on', async () => {
    const rig = newRig();
    setScript(rig, [turn(1, { hang: true }, { text: asks('Who uses it?') })]);
    const id = await start(rig);
    await until(rig, () => rig.engine.interviewRun(PROJECT, id) !== undefined, 'the model to work');
    await rig.engine.close();
    const saved = value(loadInterviews(rig.dataDir, PROJECT)).interviews[0];
    assert.equal(saved?.phase, 'turn');
    assert.equal(saved.attempts, 1);
    const restarted = makeFeatureRig({ from: rig });
    await until(restarted, () => restarted.engine.interview(PROJECT, id)?.phase === 'question', 'the turn to be answered');
    assert.equal(restarted.engine.interview(PROJECT, id)?.attempts, 2);
    assert.equal(restarted.engine.interview(PROJECT, id)?.questions[0]?.text, 'Who uses it?');
    await restarted.engine.close();
  });

  it('gives up after two starts of the same turn, and says what to do', async () => {
    const rig = newRig();
    setScript(rig, [turn(1, { hang: true })]);
    const id = await start(rig);
    await until(rig, () => rig.engine.interviewRun(PROJECT, id) !== undefined, 'the first turn');
    await rig.engine.close();
    const second = makeFeatureRig({ from: rig });
    await until(second, () => second.engine.interviewRun(PROJECT, id) !== undefined, 'the second turn');
    await second.engine.close();
    const third = makeFeatureRig({ from: rig });
    await until(third, () => third.engine.interview(PROJECT, id)?.phase === 'failed', 'the cap');
    assert.equal(third.engine.interview(PROJECT, id)?.failure?.code, 'REVIEW_RUN_FAILED');
    assert.match(third.engine.interview(PROJECT, id)?.failure?.message ?? '', /Try again/u);
    await third.engine.close();
  });

  it('keeps a waiting question, its answers and the maximum across a restart', async () => {
    const rig = newRig();
    setScript(rig, [turn(1, { text: asks('Who uses it?', ['Only me', 'My team'], 5) })]);
    const id = await start(rig);
    await untilPhase(rig, id, 'asking');
    await answer(rig, id, 1, { option: 1 });
    await rig.engine.close();
    const restarted = makeFeatureRig({ from: rig });
    setScript(restarted, [turn(2, { text: asks('Which channel?') })]);
    await until(restarted, () => restarted.engine.interview(PROJECT, id)?.phase === 'question', 'the second question');
    const [shown] = (await interviewViews(restarted));
    assert.equal(shown?.questions[0]?.answer?.text, 'My team');
    assert.equal(shown.questions.length, 2);
    await restarted.engine.close();
  });

  it('resumes an interview that was ending: the feature is made and the brief started', async () => {
    const rig = newRig();
    setScript(rig, [turn(1, { text: finishes() }), { when: ['Write the brief of change'], answers: [{ hang: true }] }]);
    const id = await start(rig);
    await untilPhase(rig, id, 'created');
    await rig.engine.close();
    const restarted = makeFeatureRig({ from: rig });
    await until(restarted, () => restarted.engine.get(`${PROJECT}\u0000${ID}`)?.docs.brief !== undefined, 'the brief loop to be loaded');
    assert.equal(restarted.engine.interview(PROJECT, id)?.phase, 'created');
    assert.equal(readdirSync(join(rig.repo, 'changes')).filter((name) => name.startsWith(ID)).length, 1);
    await restarted.engine.close();
  });
});

describe('discarding', () => {
  it('removes the interview and its files, and stops a model turn that runs', async () => {
    const rig = newRig();
    setScript(rig, [turn(1, { hang: true })]);
    const id = await start(rig);
    await until(rig, () => rig.engine.interviewRun(PROJECT, id) !== undefined, 'the turn to run');
    value(await discardInterview(rig.engine, { projectId: PROJECT, interviewId: id }));
    await until(rig, () => rig.engine.interviewRun(PROJECT, id) === undefined, 'the turn to stop');
    assert.deepEqual(await interviewViews(rig), []);
    assert.deepEqual(value(loadInterviews(rig.dataDir, PROJECT)).interviews, []);
    assert.equal(failure(await discardInterview(rig.engine, { projectId: PROJECT, interviewId: id })).code, 'INTERVIEW_NOT_FOUND');
    assert.ok(!readdirSync(join(rig.dataDir, 'features', PROJECT, 'sessions')).some((name) => name.startsWith(id)));
    await rig.engine.close();
  });

  it('keeps an interview whose feature exists', async () => {
    const rig = newRig();
    setScript(rig, [turn(1, { text: finishes() }), { when: ['Write the brief of change'], answers: [{ hang: true }] }]);
    const id = await start(rig);
    await untilPhase(rig, id, 'created');
    assert.equal(failure(await discardInterview(rig.engine, { projectId: PROJECT, interviewId: id })).code, 'INTERVIEW_NOT_POSSIBLE');
    await rig.engine.close();
  });
});

describe('the refusals before anything is typed', () => {
  it('names the controller that is missing, the reviewer that is missing, and the same model for both', async () => {
    const noController = newRig({ noController: true });
    assert.equal(failure(await startInterview(noController.engine, { projectId: PROJECT, sentence: SENTENCE })).code, 'CONTROLLER_NOT_CONFIGURED');
    assert.equal(noController.engine.interviews(PROJECT).length, 0);
    const noReviewer = newRig({ documentReviewer: {} });
    assert.equal(failure(await startInterview(noReviewer.engine, { projectId: PROJECT, sentence: SENTENCE })).code, 'DOCUMENT_REVIEWER_NOT_CONFIGURED');
    const same = newRig({ documentReviewer: { provider: 'writer-provider', model: 'writer-model' } });
    assert.equal(failure(await startInterview(same.engine, { projectId: PROJECT, sentence: SENTENCE })).code, 'FEATURE_SAME_MODEL');
    assert.equal(value(await listFeatures(same.engine, PROJECT)).settings.problem?.code, 'FEATURE_SAME_MODEL');
  });

  it('refuses an older CLI for the interview and for a brief that exists already, and an empty sentence', async () => {
    const root = (newRig()).root;
    const old = writeStubBinary(root, 'old-tinysdd', '{"ok":true,"data":{"help":"tinysdd change <subcommand> [flags]\\\\n\\\\n  validate  Validate a change file.\\\\n  export    Export a slice bundle."}}');
    const rig = makeFeatureRig({ supportBinary: old });
    assert.equal(failure(await startInterview(rig.engine, { projectId: PROJECT, sentence: SENTENCE })).code, 'TINYSDD_CHANGE_UNSUPPORTED');
    assert.equal(failure(await createFromFile(rig.engine, { projectId: PROJECT, title: 'T', file: 'README.md' })).code, 'TINYSDD_CHANGE_UNSUPPORTED');
    const fine = newRig();
    assert.equal(failure(await startInterview(fine.engine, { projectId: PROJECT, sentence: '   ' })).code, 'INVALID_BODY');
    assert.equal(failure(await startInterview(fine.engine, { projectId: 'nothing', sentence: SENTENCE })).code, 'PROJECT_NOT_FOUND');
  });

  it('fails the ending, not the interview, when the writer is not configured by then, and "Try again" finishes it', async () => {
    const rig = newRig();
    setScript(rig, [turn(1, { text: asks('Who uses it?') }), ...documentSteps(rig)]);
    const id = await start(rig);
    await untilPhase(rig, id, 'asking');
    const config = rig.engine.deps.config;
    let reviewer: { provider?: string; model?: string } | undefined;
    Object.defineProperty(config, 'documentReviewer', { get: () => reviewer ?? { provider: 'reviewer-provider', model: 'reviewer-model', piBin: rig.engine.deps.config.controller()?.piBin, envPassthrough: ['FAKE_PI_SCRIPT'] } });
    reviewer = {};
    value(await enoughInterview(rig.engine, { projectId: PROJECT, interviewId: id }));
    await untilPhase(rig, id, 'failed');
    const stored = rig.engine.interview(PROJECT, id);
    assert.equal(stored?.failedAt, 'finish');
    assert.equal(stored.failure?.code, 'DOCUMENT_REVIEWER_NOT_CONFIGURED');
    assert.equal(failure(await answerInterview(rig.engine, { projectId: PROJECT, interviewId: id }, { question: 1, text: 'other' })).code, 'INTERVIEW_NOT_POSSIBLE');
    reviewer = undefined;
    value(retryInterview(rig.engine, { projectId: PROJECT, interviewId: id }));
    await untilPhase(rig, id, 'created');
    await rig.engine.close();
  });
});

describe('a brief that exists already', () => {
  it('creates the feature with the file as proposal.md and leaves the brief a draft the operator can send to review', async () => {
    const rig = newRig();
    const text = readFileSync(join(rig.fixture, 'changes', ID, 'proposal.md'), 'utf8');
    writeFileSync(join(rig.repo, 'my-brief.md'), text);
    const created = value(await createFromFile(rig.engine, { projectId: PROJECT, title: 'Broker recut', file: 'my-brief.md' }));
    assert.equal(created.id, 'broker-recut');
    assert.equal(readFileSync(join(rig.repo, 'changes', created.id, 'proposal.md'), 'utf8'), text);
    const view = value(await documentView(rig.engine, PROJECT, created.id, 'brief'));
    assert.equal(view.state, 'draft');
    assert.equal(view.loop, null);
    assert.equal(view.actions.approve.ok, true);
    assert.equal(view.interview, null);
    const list = value(await listFeatures(rig.engine, PROJECT));
    assert.equal(list.features[0]?.waits.step, 'start');
    setScript(rig, [{ when: ['Review the brief'], answers: [{ text: clean() }] }]);
    value(await startRun(rig.engine, target('brief'), { reviewOnly: true }));
    await until(rig, () => loopState(rig, 'brief') === 'clean', 'the brief to be reviewed as it is');
    assert.equal(readFileSync(join(rig.repo, 'changes', created.id, 'proposal.md'), 'utf8'), text, 'a review only changes nothing');
    await rig.engine.close();
  });

  it('makes the id unique, and refuses a file that is not a brief of the project', async () => {
    const rig = newRig();
    writeFileSync(join(rig.repo, 'a.md'), '# Brief\n');
    const first = value(await createFromFile(rig.engine, { projectId: PROJECT, title: 'Same title', file: 'a.md' }));
    const second = value(await createFromFile(rig.engine, { projectId: PROJECT, title: 'Same title', file: 'a.md' }));
    assert.deepEqual([first.id, second.id], ['same-title', 'same-title-2']);
    writeFileSync(join(rig.repo, 'empty.md'), '  \n');
    assert.equal(failure(await createFromFile(rig.engine, { projectId: PROJECT, title: 'T', file: 'empty.md' })).code, 'FEATURE_FILE_INVALID');
    assert.equal(failure(await createFromFile(rig.engine, { projectId: PROJECT, title: 'T', file: 'missing.md' })).code, 'FILE_NOT_FOUND');
    assert.equal(failure(await createFromFile(rig.engine, { projectId: PROJECT, title: 'T', file: '../outside.md' })).code, 'FEATURE_FILE_INVALID');
    assert.equal(failure(await createFromFile(rig.engine, { projectId: PROJECT, title: 'T', file: '.git/config' })).code, 'FEATURE_FILE_INVALID');
    assert.equal(failure(await createFromFile(rig.engine, { projectId: PROJECT, title: 'T', file: '/etc/hostname' })).code, 'FEATURE_FILE_INVALID');
    assert.equal(readdirSync(join(rig.repo, 'changes')).length, 2, 'a refused file creates no change');
  });
});
