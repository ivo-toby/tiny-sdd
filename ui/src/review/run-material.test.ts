import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { writeRun } from './engine-fixtures.js';
import { buildReviewMessage, type ReviewMessageInput } from './prompt.js';
import { loadRunMaterial, runFolder } from './run-material.js';

const RUN = 'worker-2026-12-01T10-00-05-000Z-abcd1234';
const BASE = 'worker-2026-12-01T09-00-05-000Z-aaaaaaaa';

function project(): string {
  const root = makeTempDir();
  mkdirSync(root, { recursive: true });
  return root;
}

function code(result: { readonly ok: boolean; readonly error?: { readonly code: string } }): string {
  return result.ok || result.error === undefined ? 'accepted' : result.error.code;
}

describe('run material', () => {
  it('reads the brief, the paths, the changed files, the observed checks and the patch', async () => {
    const repo = project();
    writeRun(repo, RUN, 'T-1', { baseRunId: BASE });
    const material = await loadRunMaterial(repo, RUN);
    assert.ok(material.ok);
    assert.equal(material.value.taskId, 'T-1');
    assert.equal(material.value.outcome, 'completed');
    assert.equal(material.value.brief?.text, 'Make add() work.');
    assert.deepEqual(material.value.allowed, ['src/a.ts']);
    assert.deepEqual(material.value.changed, [{ path: 'src/a.ts', change: 'modified' }]);
    assert.deepEqual(material.value.observedChecks, [{ checkId: 'unit', outcome: 'passed', exitCode: 0 }]);
    assert.equal(material.value.baseRunId, BASE);
    assert.match(material.value.patch?.text ?? '', /\+y/u);
  });

  it('refuses a run id that is not a run id, and a run without a result', async () => {
    const repo = project();
    assert.equal(code(await loadRunMaterial(repo, '../../etc')), 'REVIEW_NOT_POSSIBLE');
    assert.equal(code(await loadRunMaterial(repo, RUN)), 'REVIEW_NOT_POSSIBLE');
  });

  it('cuts a huge patch and says so', async () => {
    const repo = project();
    writeRun(repo, RUN, 'T-1');
    writeFileSync(join(repo, runFolder(RUN), 'patch.diff'), '+x\n'.repeat(200_000));
    const material = await loadRunMaterial(repo, RUN);
    assert.ok(material.ok);
    assert.equal(material.value.patch?.truncated, true);
    const message = buildReviewMessage({ taskId: 'T-1', round: 1, maxRounds: 3, threshold: 'P2', material: material.value, previous: [] });
    assert.match(message, /The diff was cut here/u);
  });

  it('reads a result.json over 8 MiB, as a run with many observed check entries writes', async () => {
    const repo = project();
    writeRun(repo, RUN, 'T-1');
    const path = join(repo, runFolder(RUN), 'result.json');
    const text = readFileSync(path, 'utf8').trimEnd();
    writeFileSync(path, `${text.slice(0, -1)},"padding":"${'x'.repeat(9 * 1024 * 1024)}"}`);
    const material = await loadRunMaterial(repo, RUN);
    assert.ok(material.ok);
    assert.equal(material.value.taskId, 'T-1');
  });

  it('does not follow a patch that is a link out of the run folder', async () => {
    const repo = project();
    writeRun(repo, RUN, 'T-1');
    const outside = join(makeTempDir(), 'secret.txt');
    writeFileSync(outside, 'TOP SECRET');
    const patch = join(repo, runFolder(RUN), 'patch.diff');
    rmSync(patch);
    symlinkSync(outside, patch);
    const material = await loadRunMaterial(repo, RUN);
    assert.ok(material.ok);
    assert.equal(material.value.patch, null);
    assert.ok(!JSON.stringify(material.value).includes('TOP SECRET'));
  });
});

describe('the reviewer message', () => {
  const input = async (): Promise<ReviewMessageInput> => {
    const repo = project();
    writeRun(repo, RUN, 'T-1', { baseRunId: BASE });
    const material = await loadRunMaterial(repo, RUN);
    assert.ok(material.ok);
    return { taskId: 'T-1', round: 2, maxRounds: 3, threshold: 'P1', material: material.value, previous: [{ round: 1, reportPath: 'docs/reviews/T-1/round-1.md', findings: [{ id: 'F1', severity: 'P0', file: 'src/a.ts', line: 4, title: 'Crash', wrong: 'w', expected: 'no crash', why: 'y' }] }] };
  };

  it('names the round, the threshold, the candidate folder and the earlier findings', async () => {
    const message = buildReviewMessage(await input());
    assert.match(message, /^Review one run of task "T-1"\./u);
    assert.match(message, /Round: 2 of at most 3\./u);
    assert.match(message, /P0 to P1/u);
    assert.match(message, new RegExp(`${runFolder(RUN)}/workspace-after/`, 'u'));
    assert.match(message, /\[P0\] src\/a\.ts:4 Crash: expected no crash/u);
    assert.match(message, /builds on worker-2026-12-01T09-00-05-000Z-aaaaaaaa/u);
    assert.match(message, /feedback, not proof/u);
    assert.match(message, /End with the fenced json block\.$/u);
  });

  it('puts untrusted text between markers', async () => {
    const message = buildReviewMessage(await input());
    assert.match(message, /<brief>\nMake add\(\) work\.\n<\/brief>/u);
    assert.match(message, /<diff>\n/u);
  });
});
