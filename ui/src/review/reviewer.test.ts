import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createFakePi } from '../conversations/fake-pi.js';
import { createPiHarnessFactory } from '../conversations/pi-harness.js';
import { PROMPT_FILE, readInvocation } from '../conversations/test-support.js';
import { makeTempDir } from '../testing.js';
import { writeRun } from './engine-fixtures.js';
import { parseReviewOutput } from './findings.js';
import { buildReviewMessage } from './prompt.js';
import { ReviewRun, REVIEWER_TOOLS } from './reviewer.js';
import { loadRunMaterial } from './run-material.js';
import { resolveReviewer } from './settings.js';

function refusal(result: { readonly ok: boolean; readonly error?: { readonly code: string; readonly message: string } }): { code: string; message: string } {
  return result.ok || result.error === undefined ? { code: 'accepted', message: '' } : result.error;
}

const RUN = 'worker-2026-12-01T10-00-05-000Z-abcd1234';

async function setup(brief: string, round = 1): Promise<{ root: string; repo: string; run: (timeoutMs?: number) => ReviewRun; session: string }> {
  const root = makeTempDir();
  const repo = join(root, 'repo');
  writeRun(repo, RUN, 'T-1', { brief });
  const material = await loadRunMaterial(repo, RUN);
  assert.ok(material.ok);
  const reviewer = resolveReviewer({ provider: 'anthropic', model: 'strong', piBin: createFakePi(root), thinking: 'high', envPassthrough: ['NAMED'] }, {});
  assert.ok(reviewer.ok);
  const session = join(root, 'review.jsonl');
  const message = buildReviewMessage({ taskId: 'T-1', round, maxRounds: 3, threshold: 'P2', material: material.value, previous: [] });
  return {
    root,
    repo,
    session,
    run: (timeoutMs) =>
      new ReviewRun({
        factory: createPiHarnessFactory({ graceMs: 300 }),
        projectPath: repo,
        sessionFile: session,
        reviewer: reviewer.value,
        promptFile: PROMPT_FILE,
        message,
        env: { PATH: process.env['PATH'], HOME: root, NAMED: 'x', UNNAMED_SECRET: 'y' },
        now: () => new Date(),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      }),
  };
}

describe('a review against the fake Pi', () => {
  it('starts Pi read-only in the project, with no skill, and returns the answer for the parser', async () => {
    const rig = await setup('Make add() work. @@findings-then-clean');
    const run = rig.run();
    const answer = await run.run();
    assert.ok(answer.ok, answer.ok ? '' : answer.error.message);
    const parsed = parseReviewOutput(answer.value.text);
    assert.ok(parsed.ok, parsed.ok ? '' : parsed.error.message);
    assert.equal(parsed.value.verdict, 'findings');
    assert.deepEqual(parsed.value.findings.map((finding) => finding.severity), ['P1', 'P4']);
    const seen = readInvocation(rig.session);
    assert.equal(seen.argv[seen.argv.indexOf('--tools') + 1], REVIEWER_TOOLS);
    assert.ok(!seen.argv.includes('--skill'));
    assert.ok(seen.argv.includes('--no-skills') && seen.argv.includes('--no-extensions') && seen.argv.includes('--no-mcp'));
    assert.equal(seen.cwd, rig.repo);
    assert.deepEqual(seen.envKeys, ['HOME', 'NAMED', 'PATH']);
  });

  it('answers clean in round 2 of the findings-then-clean script', async () => {
    const rig = await setup('@@findings-then-clean', 2);
    const answer = await rig.run().run();
    const parsed = answer.ok ? parseReviewOutput(answer.value.text) : answer;
    assert.ok(parsed.ok);
    assert.equal(parsed.value.verdict, 'clean');
  });

  it('gives a malformed answer back as it is, so the parser can refuse it', async () => {
    const rig = await setup('@@malformed');
    const answer = await rig.run().run();
    assert.ok(answer.ok);
    assert.equal(parseReviewOutput(answer.value.text).ok, false);
  });

  it('keeps a transcript a page can watch, and tells its listeners when it closes', async () => {
    const rig = await setup('@@findings-always');
    const run = rig.run();
    const seen: string[] = [];
    run.listeners.add((message) => seen.push(message.kind));
    await run.run();
    assert.ok(seen.includes('frame'));
    assert.equal(seen.at(-1), 'closed');
    const items = run.transcript.snapshot().items;
    assert.ok(items.some((item) => item.kind === 'tool' && item.name === 'read'));
    assert.ok(items.some((item) => item.kind === 'assistant'));
  });

  it('stops a reviewer that hangs at its time limit', async () => {
    const rig = await setup('@@hang');
    const started = Date.now();
    const answer = await rig.run(600).run();
    assert.equal(refusal(answer).code, 'REVIEW_RUN_FAILED');
    assert.match(refusal(answer).message, /did not finish within/u);
    assert.ok(Date.now() - started < 8000);
  });

  it('stops on the operator\'s request and says it was stopped', async () => {
    const rig = await setup('@@hang');
    const run = rig.run(60_000);
    const done = run.run();
    await new Promise((resolve) => setTimeout(resolve, 400));
    await run.stop();
    const answer = await done;
    assert.equal(run.wasStopped, true);
    assert.match(refusal(answer).message, /stopped/u);
  });

  it('fails when Pi cannot be started', async () => {
    const rig = await setup('x');
    const reviewer = resolveReviewer({ provider: 'p', model: 'm', piBin: join(rig.root, 'missing-pi') }, {});
    assert.ok(reviewer.ok);
    const run = new ReviewRun({ factory: createPiHarnessFactory(), projectPath: rig.repo, sessionFile: rig.session, reviewer: reviewer.value, promptFile: PROMPT_FILE, message: 'hi', env: {}, now: () => new Date() });
    const answer = await run.run();
    assert.notEqual(refusal(answer).code, 'accepted');
    assert.match(refusal(answer).message, /reviewer/u);
  });
});
