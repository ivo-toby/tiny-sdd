import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { Result } from '../result.js';
import { fail, isRecord, ok } from '../result.js';
import { addComment } from './thread-ops.js';
import { createFeature } from './action-ops.js';
import { asks, clean, finishes, happyPath, ID, loopState, makeFeatureRig, PROJECT, setScript, target, until, type FeatureRig, type Step } from './engine-rig.js';
import { answerInterview, startInterview } from './interview-ops.js';
import { documentView, featureDetail } from './queries.js';
import { startRun } from './run-ops.js';
import { flushLedger, phaseOf, usageEntry, type StoredUsage, type UsageHost } from './usage.js';
import type { StoredFeature } from './store.js';
import { emptyFeature } from './store.js';
import type { UseFigures } from '../api/feature-contract.js';

const KEY = `${PROJECT}\u0000${ID}`;
const AT = { key: KEY, projectPath: '/p', featureId: ID };

function value<T>(result: Result<T>): T {
  if (!result.ok) {
    assert.fail(`${result.error.code}: ${result.error.message}`);
  }
  return result.value;
}

interface LedgerLine {
  readonly phase: unknown;
  readonly model: unknown;
  readonly feature: unknown;
  readonly input: unknown;
  readonly output: unknown;
  readonly cacheRead: unknown;
  readonly cacheWrite: unknown;
  readonly totalTokens: unknown;
}

/** The lines of the project's own ledger, as the CLI wrote them. */
function ledger(rig: FeatureRig): LedgerLine[] {
  try {
    return readFileSync(join(rig.repo, '.tinysdd', 'runs', 'usage.jsonl'), 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line): LedgerLine => {
        const record: unknown = JSON.parse(line);
        assert.ok(isRecord(record));
        return { phase: record['phase'], model: record['model'], feature: record['feature'], input: record['input'], output: record['output'], cacheRead: record['cacheRead'], cacheWrite: record['cacheWrite'], totalTokens: record['totalTokens'] };
      });
  } catch {
    return [];
  }
}

async function cleanBrief(options: Parameters<typeof makeFeatureRig>[0] = {}): Promise<FeatureRig> {
  const rig = makeFeatureRig(options);
  value(await createFeature(rig.engine, { projectId: PROJECT, id: ID, title: 'Broker recut' }));
  setScript(rig, happyPath(rig));
  value(await startRun(rig.engine, target('brief'), {}));
  await until(rig, () => loopState(rig, 'brief') === 'clean', 'a clean brief');
  return rig;
}

function figures(found: UseFigures | null | undefined): Omit<UseFigures, 'cacheRead' | 'cacheWrite' | 'cacheObserved'> | null {
  return found === null || found === undefined ? null : { input: found.input, output: found.output, costUsd: found.costUsd, known: found.known, unknown: found.unknown };
}

describe('the phase of a turn', () => {
  it('maps the interview and the brief to specify, the design to plan, the slices to slice, and every review to review', () => {
    assert.deepEqual(
      (['brief', 'design', 'slices'] as const).map((doc) => [phaseOf('writer', doc), phaseOf('comment', doc), phaseOf('interviewer', doc), phaseOf('reviewer', doc)]),
      [['specify', 'specify', 'specify', 'review'], ['plan', 'plan', 'plan', 'review'], ['slice', 'slice', 'slice', 'review']],
    );
  });

  it('keeps no record of a turn that failed before the model reported anything, and one of a turn that answered without numbers', () => {
    const base = { id: 'a', step: 'writer', doc: 'brief', round: 1, model: 'p/m', at: 'now' } as const;
    assert.equal(usageEntry({ ...base, outcome: 'failed', usage: null }), undefined);
    assert.equal(usageEntry({ ...base, outcome: 'stopped', usage: null }), undefined);
    const silent = usageEntry({ ...base, outcome: 'done', usage: null });
    assert.deepEqual([silent?.tokens, silent?.ledger], [null, 'skipped']);
    const failed = usageEntry({ ...base, outcome: 'failed', usage: { input: 5, output: 0, cacheRead: 0, cacheWrite: 0, cacheObserved: false, reasoning: null, costUsd: null } });
    assert.deepEqual([failed?.outcome, failed?.ledger], ['failed', 'pending']);
  });
});

describe('the use of a writer and a reviewer round', () => {
  it('is stored on the feature, written once to the ledger with the phase and the model, and shown on the views', async () => {
    const rig = await cleanBrief();
    const entries = rig.engine.get(KEY)?.usage ?? [];
    assert.deepEqual(entries.map((entry) => [entry.step, entry.phase, entry.round, entry.outcome, entry.ledger, entry.model]), [
      ['writer', 'specify', 1, 'done', 'recorded', 'writer-provider/writer-model'],
      ['reviewer', 'review', 1, 'done', 'recorded', 'reviewer-provider/reviewer-model'],
    ]);
    assert.deepEqual(entries[0]?.tokens, { input: 120, output: 30, cacheRead: 0, cacheWrite: 0, cacheObserved: false, reasoning: null });
    assert.equal(entries[0].costUsd, 0.0021);
    const lines = ledger(rig);
    assert.deepEqual(lines.map((line) => [line.feature, line.phase, line.model, line.input, line.output, line.cacheRead, line.cacheWrite, line.totalTokens]), [
      [ID, 'specify', 'writer-provider/writer-model', 120, 30, 0, 0, 150],
      [ID, 'review', 'reviewer-provider/reviewer-model', 120, 30, 0, 0, 150],
    ]);
    const view = value(await documentView(rig.engine, PROJECT, ID, 'brief'));
    const round = view.loop?.rounds[0];
    assert.deepEqual([figures(round?.use.writer), figures(round?.use.reviewer)], [{ input: 120, output: 30, costUsd: 0.0021, known: 1, unknown: 0 }, { input: 120, output: 30, costUsd: 0.0021, known: 1, unknown: 0 }]);
    assert.deepEqual(figures(view.usage.total), { input: 240, output: 60, costUsd: 0.0042, known: 2, unknown: 0 });
    assert.equal(view.usage.unlisted, 0);
    const detail = value(await featureDetail(rig.engine, PROJECT, ID));
    assert.equal(detail.summary.usage?.input, 240);
    assert.equal(value(await documentView(rig.engine, PROJECT, ID, 'design')).usage.total, null, 'another document has used nothing');
    await rig.engine.close();
  });

  it('is not written again by a restart', async () => {
    const rig = await cleanBrief();
    await rig.engine.close();
    const again = makeFeatureRig({ from: rig });
    again.engine.request(PROJECT);
    await again.engine.idle(PROJECT);
    assert.equal(ledger(rig).length, 2);
    assert.equal(again.engine.get(KEY)?.usage?.length, 2);
    await again.engine.close();
  });

  it('is written by the next start when a restart came before the write, and then once', async () => {
    const refusing = await cleanBrief({ client: (real) => ({ ...real, usageRecord: () => Promise.resolve(fail('FEATURE_IO', 'no')) }) });
    assert.deepEqual(ledger(refusing), []);
    refusing.engine.update(KEY, (feature) => ({ ...feature, usage: (feature.usage ?? []).map((entry) => ({ ...entry, ledger: 'pending' as const, ledgerNote: null })) }));
    await refusing.engine.close();
    const next = makeFeatureRig({ from: refusing });
    await until(next, () => ledger(next).length === 2, 'the waiting turns to be written');
    await next.engine.close();
    const third = makeFeatureRig({ from: refusing });
    third.engine.request(PROJECT);
    await third.engine.idle(PROJECT);
    assert.equal(ledger(third).length, 2);
    assert.deepEqual(third.engine.get(KEY)?.usage?.map((entry) => entry.ledger), ['recorded', 'recorded']);
    await third.engine.close();
  });

  it('does not fail the turn when the ledger refuses: the round ends clean, the failure is noted and shown as not listed', async () => {
    const rig = await cleanBrief({ client: (real) => ({ ...real, usageRecord: () => Promise.resolve(fail('FEATURE_IO', 'the ledger is read-only')) }) });
    assert.equal(loopState(rig, 'brief'), 'clean');
    const entries = rig.engine.get(KEY)?.usage ?? [];
    assert.deepEqual(entries.map((entry) => entry.ledger), ['failed', 'failed']);
    assert.match(entries[0]?.ledgerNote ?? '', /read-only/u);
    assert.ok(rig.announced.some((line) => line.includes('the ledger did not take')));
    const view = value(await documentView(rig.engine, PROJECT, ID, 'brief'));
    assert.equal(view.usage.unlisted, 2);
    assert.equal(view.usage.total?.input, 240, 'the daemon keeps its own record');
    await rig.engine.close();
  });

  it('does not fail the turn when the ledger call throws', async () => {
    const rig = await cleanBrief({ client: (real) => ({ ...real, usageRecord: () => Promise.reject(new Error('spawn failed')) }) });
    assert.equal(loopState(rig, 'brief'), 'clean');
    await rig.engine.close();
  });

  it('shows a model that reported nothing as unknown and writes nothing to the ledger for it', async () => {
    const rig = makeFeatureRig();
    value(await createFeature(rig.engine, { projectId: PROJECT, id: ID, title: 'Broker recut' }));
    const steps: Step[] = happyPath(rig).map((step) => ({ ...step, answers: step.answers.map((answer) => ({ ...answer, usage: { input: 0, output: 0 } })) }));
    setScript(rig, steps);
    value(await startRun(rig.engine, target('brief'), {}));
    await until(rig, () => loopState(rig, 'brief') === 'clean', 'a clean brief');
    assert.deepEqual(ledger(rig), []);
    const round = value(await documentView(rig.engine, PROJECT, ID, 'brief')).loop?.rounds[0];
    assert.deepEqual([figures(round?.use.writer)?.known, figures(round?.use.writer)?.unknown], [0, 1]);
    await rig.engine.close();
  });

  it('leaves the cost out when the model prices nothing', async () => {
    const rig = makeFeatureRig();
    value(await createFeature(rig.engine, { projectId: PROJECT, id: ID, title: 'Broker recut' }));
    setScript(rig, happyPath(rig).map((step) => ({ ...step, answers: step.answers.map((answer) => ({ ...answer, usage: { cost: 0 } })) })));
    value(await startRun(rig.engine, target('brief'), {}));
    await until(rig, () => loopState(rig, 'brief') === 'clean', 'a clean brief');
    assert.equal(rig.engine.get(KEY)?.usage?.[0]?.costUsd, null);
    await rig.engine.close();
  });

  it('records a stopped turn with what it used until then', async () => {
    const rig = makeFeatureRig();
    value(await createFeature(rig.engine, { projectId: PROJECT, id: ID, title: 'Broker recut' }));
    setScript(rig, [{ when: ['Write the brief of change'], answers: [{ hang: true, usage: { input: 700, output: 20 } }] }]);
    value(await startRun(rig.engine, target('brief'), {}));
    await until(rig, () => rig.engine.turnRunning, 'the writer to work');
    await new Promise((resolve) => setTimeout(resolve, 400));
    await rig.engine.close();
    const entry = rig.engine.get(KEY)?.usage?.[0];
    assert.deepEqual([entry?.outcome, entry?.tokens?.input, entry?.tokens?.output, entry?.phase], ['stopped', 700, 20, 'specify']);
    assert.equal(ledger(rig)[0]?.input, 700);
  });
});

describe('the use of an interview and of a comment answer', () => {
  it('keeps the interviewer turns until the feature exists, then records them for it as specify', async () => {
    const rig = makeFeatureRig();
    setScript(rig, [
      { when: ['Interview turn: question 1 of'], answers: [{ text: asks('Who uses it?') }] },
      { when: ['Interview turn: question 2 of'], answers: [{ text: finishes() }] },
      ...happyPath(rig).slice(0, 1),
      { when: ['Review the brief'], answers: [{ text: clean() }] },
    ]);
    const started = value(await startInterview(rig.engine, { projectId: PROJECT, sentence: 'Notify me on Telegram' }));
    await until(rig, () => rig.engine.interview(PROJECT, started.id)?.phase === 'question', 'the first question');
    assert.equal(rig.engine.interview(PROJECT, started.id)?.usage?.length, 1, 'kept on the interview: it has no feature yet');
    assert.deepEqual(ledger(rig), []);
    value(await answerInterview(rig.engine, { projectId: PROJECT, interviewId: started.id }, { question: 1, option: 0 }));
    await until(rig, () => loopState(rig, 'brief') === 'clean', 'the brief to end clean');
    const steps = (rig.engine.get(KEY)?.usage ?? []).map((entry: StoredUsage) => [entry.step, entry.phase, entry.ledger]);
    assert.deepEqual(steps, [['interviewer', 'specify', 'recorded'], ['interviewer', 'specify', 'recorded'], ['writer', 'specify', 'recorded'], ['reviewer', 'review', 'recorded']]);
    assert.equal(ledger(rig).length, 4);
    assert.deepEqual(rig.engine.interview(PROJECT, started.id)?.usage, [], 'handed over, not kept twice');
    const view = value(await documentView(rig.engine, PROJECT, ID, 'brief'));
    assert.equal(view.usage.interview?.input, 240);
    await rig.engine.close();
  });

  it('records the writer\'s answer to a comment with the phase of its document', async () => {
    const rig = await cleanBrief();
    const file = `changes/${ID}/proposal.md`;
    const quote = readFileSync(join(rig.repo, file), 'utf8').split('\n')[0] ?? '';
    setScript(rig, [...happyPath(rig), { when: ['The operator selected a passage'], answers: [{ text: 'It is fine as it is.' }] }]);
    value(await addComment(rig.engine, { projectId: PROJECT, featureId: ID, doc: 'brief', file, quote, text: 'Is this precise?' }));
    await until(rig, () => (rig.engine.get(KEY)?.usage ?? []).some((entry) => entry.step === 'comment'), 'the answer to be recorded');
    const comment = rig.engine.get(KEY)?.usage?.find((entry) => entry.step === 'comment');
    assert.deepEqual([comment?.phase, comment?.doc, comment?.round], ['specify', 'brief', null]);
    await until(rig, () => ledger(rig).length === 3, 'the comment answer in the ledger');
    assert.equal(value(await documentView(rig.engine, PROJECT, ID, 'brief')).usage.comments?.input, 120);
    await rig.engine.close();
  });
});

describe('writing waiting turns to the ledger', () => {
  function host(entries: readonly StoredUsage[], calls: string[]): UsageHost {
    let feature: StoredFeature = { ...emptyFeature(PROJECT, ID, 'now'), usage: entries };
    return {
      deps: {
        client: {
          usageRecord: async (_path, request) => {
            calls.push(request.model);
            await new Promise((resolve) => setTimeout(resolve, 5));
            return ok(undefined);
          },
        },
        announce: () => undefined,
      },
      get: () => feature,
      update: (_key, change) => {
        feature = change(feature);
        return feature;
      },
    };
  }

  function entry(id: string, ledgerState: StoredUsage['ledger']): StoredUsage {
    return { id, at: 'now', step: 'writer', doc: 'brief', round: 1, phase: 'specify', model: id, outcome: 'done', tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, reasoning: null }, costUsd: null, ledger: ledgerState, ledgerNote: null };
  }

  it('writes each waiting turn once, also when two flushes run at the same time', async () => {
    const calls: string[] = [];
    const h = host([entry('a', 'pending'), entry('b', 'pending'), entry('c', 'pending')], calls);
    await Promise.all([flushLedger(h, AT), flushLedger(h, AT)]);
    await flushLedger(h, AT);
    assert.deepEqual(calls.sort(), ['a', 'b', 'c']);
    assert.deepEqual(h.get(KEY)?.usage?.map((item) => item.ledger), ['recorded', 'recorded', 'recorded']);
  });

  it('never repeats a write that a restart cut off: it is marked as possibly missing', async () => {
    const calls: string[] = [];
    const h = host([entry('cut', 'recording')], calls);
    await flushLedger(h, AT);
    assert.deepEqual(calls, []);
    const marked = h.get(KEY)?.usage?.[0];
    assert.equal(marked?.ledger, 'failed');
    assert.match(marked.ledgerNote ?? '', /may be missing/u);
  });
});
