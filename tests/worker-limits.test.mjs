import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DEFAULT_TIMEOUT_MS, benchmarkWorker, parseLimitOption, validateConfigDocument } from '../src/config.mjs';
import { applyProfileLimits, benchmarkLimitsView, firstWriteProfileNotice, isMeasuredProfile, validateRegistryFields } from '../src/model-registry.mjs';
import { continuationFor } from '../src/outcomes.mjs';
import { piRuntimePreflight } from '../src/pi-environment.mjs';

const card = { suite: 'bench', harness: 'h', date: '2026-01-01', variant: 'v', split: 'all', exercises: 1, repeats: 1, pass1: 0.5, pass2: 0.5 };
const RUN = { timeoutMs: 3_600_000, maxToolCalls: 400, maxCheckRuns: 12, idleMs: 900_000 };

function workerLimits(raw) {
  return validateConfigDocument({ schemaVersion: 1, workers: { pi: { type: 'pi', provider: 'p', model: 'm', ...(raw === undefined ? {} : { limits: raw }) } } }).workers.pi.limits;
}

test('the jev and benchmark default timeout stays at 10 minutes', () => {
  assert.equal(DEFAULT_TIMEOUT_MS, 600_000);
});

test('a real run defaults to an hour, 400 tool calls and a 15-minute idle stop', () => {
  assert.deepEqual(workerLimits(undefined), RUN);
  assert.deepEqual(workerLimits({}), RUN);
});

test('an old config with explicit limits stays valid and keeps its values', () => {
  assert.deepEqual(workerLimits({ timeoutMs: 600_000, maxToolCalls: 100 }), { timeoutMs: 600_000, maxToolCalls: 100, maxCheckRuns: 12, idleMs: 600_000 });
});

test('an explicit short timeout caps the default idle limit at that timeout', () => {
  assert.equal(workerLimits({ timeoutMs: 60_000 }).idleMs, 60_000);
});

test('the default idle limit depends on the worker type: 15 minutes for Pi, 45 for OpenCode, never above the timeout', () => {
  const opencode = (raw) => validateConfigDocument({ schemaVersion: 1, workers: { oc: { type: 'opencode', provider: 'p', model: 'm', opencodeConfig: '/abs/opencode.json', ...(raw === undefined ? {} : { limits: raw }) } } }).workers.oc.limits;
  assert.equal(workerLimits(undefined).idleMs, 900_000);
  assert.equal(opencode(undefined).idleMs, 2_700_000);
  assert.equal(opencode({ timeoutMs: 1_800_000 }).idleMs, 1_800_000);
  assert.equal(opencode({ idleMs: 600_000 }).idleMs, 600_000);
  assert.equal(workerLimits({ timeoutMs: 1_200_000 }).idleMs, 900_000);
});

test('a measured profile firstWriteMs is not used for a real run, and the provenance and a notice say so', () => {
  const applied = applyProfileLimits(RUN, { timeoutMs: 600_000, firstWriteMs: 120_000 }, [], { worker: 'w', profile: 'gemma-v1', measured: true });
  assert.equal(applied.limits.firstWriteMs, undefined);
  assert.equal(applied.provenance.firstWriteMs.effective, null);
  assert.match(applied.provenance.firstWriteMs.note, /does not set a real-run firstWriteMs/u);
  assert.equal(firstWriteProfileNotice(applied.provenance, 'gemma-v1'), 'profile gemma-v1 measured firstWriteMs 120000 is not used for a real run; set firstWriteMs on the worker to use it');
  const unmeasured = applyProfileLimits(RUN, { timeoutMs: 600_000, firstWriteMs: 120_000 }, [], { worker: 'w', profile: 'p', measured: false });
  assert.equal(unmeasured.limits.firstWriteMs, 120_000);
  assert.equal(firstWriteProfileNotice(unmeasured.provenance, 'p'), null);
});

test('a profile timeout that is shorter than the default idle limit caps that default too', () => {
  const limits = { timeoutMs: 3_600_000, maxToolCalls: 400, maxCheckRuns: 12, idleMs: 2_700_000 };
  const applied = applyProfileLimits(limits, { timeoutMs: 600_000 }, [], { worker: 'w', profile: 'p', measured: false });
  assert.equal(applied.limits.idleMs, 600_000);
});

test('an explicit idle limit may not exceed an explicit timeout, and both are capped at four hours', () => {
  assert.throws(() => workerLimits({ timeoutMs: 600_000, idleMs: 900_000 }), { code: 'CONFIG_INVALID', message: /idleMs must not exceed timeoutMs/u });
  assert.equal(workerLimits({ timeoutMs: 1_200_000, idleMs: 900_000 }).idleMs, 900_000);
  assert.throws(() => workerLimits({ idleMs: 14_400_001 }), { code: 'CONFIG_INVALID' });
  assert.throws(() => workerLimits({ idleMs: null }), { code: 'CONFIG_INVALID' });
  assert.equal(workerLimits({ timeoutMs: 14_400_000 }).timeoutMs, 14_400_000);
  assert.throws(() => workerLimits({ timeoutMs: 14_400_001 }), { code: 'CONFIG_INVALID' });
});

test('worker set flags accept the new ranges and "default", and refuse the rest', () => {
  assert.equal(parseLimitOption('--idle-ms', '900000'), 900_000);
  assert.equal(parseLimitOption('--idle-ms', 'default'), 'default');
  assert.equal(parseLimitOption('--timeout-ms', '14400000'), 14_400_000);
  assert.equal(parseLimitOption('--max-tool-calls', '400'), 400);
  for (const [flag, raw] of [['--idle-ms', '0'], ['--idle-ms', '14400001'], ['--timeout-ms', '14400001'], ['--max-tool-calls', '10001'], ['--idle-ms', '1.5']]) {
    assert.throws(() => parseLimitOption(flag, raw), { code: 'INVALID_ARGUMENT' }, `${flag} ${raw}`);
  }
});

test('a measured profile is measured by its status, or by its benchmark cards when it has no status', () => {
  assert.equal(isMeasuredProfile({ status: 'baseline' }), true);
  assert.equal(isMeasuredProfile({ status: 'tested-improved' }), true);
  assert.equal(isMeasuredProfile({ status: 'tested-inconclusive' }), true);
  assert.equal(isMeasuredProfile({ status: 'proposed', benchmarks: [card] }), false);
  assert.equal(isMeasuredProfile({ status: 'proposed' }), false);
  assert.equal(isMeasuredProfile({ benchmarks: [card] }), true);
  assert.equal(isMeasuredProfile({}), false);
});

test('profile ranges are the worker ranges, and a profile idle limit may not exceed its timeout', () => {
  const ok = validateRegistryFields({ limits: { timeoutMs: 14_400_000, maxToolCalls: 10_000, idleMs: 900_000, maxCheckRuns: 20 } }, 'p');
  assert.deepEqual(ok.limits, { timeoutMs: 14_400_000, maxToolCalls: 10_000, idleMs: 900_000, maxCheckRuns: 20 });
  assert.throws(() => validateRegistryFields({ limits: { timeoutMs: 14_400_001 } }, 'p'), { code: 'PROFILE_INVALID' });
  assert.throws(() => validateRegistryFields({ limits: { maxToolCalls: 10_001 } }, 'p'), { code: 'PROFILE_INVALID' });
  assert.throws(() => validateRegistryFields({ limits: { timeoutMs: 600_000, idleMs: 900_000 } }, 'p'), { code: 'PROFILE_INVALID', message: /idleMs must not exceed timeoutMs/u });
});

// The four cases of the limit order, for one limit: worker explicit, unmeasured
// profile, measured profile, and no profile.
test('an explicit worker value wins over any profile value', () => {
  const applied = applyProfileLimits({ ...RUN, timeoutMs: 1_200_000 }, { timeoutMs: 300_000 }, ['timeoutMs'], { worker: 'w', profile: 'p', measured: false });
  assert.equal(applied.limits.timeoutMs, 1_200_000);
  assert.deepEqual(applied.provenance.timeoutMs, { measured: 300_000, effective: 1_200_000, source: 'worker' });
  const measured = applyProfileLimits({ ...RUN, timeoutMs: 1_200_000 }, { timeoutMs: 7_200_000 }, ['timeoutMs'], { worker: 'w', profile: 'p', measured: true });
  assert.equal(measured.limits.timeoutMs, 1_200_000);
});

test('an unmeasured profile value applies as written, even below the default', () => {
  const applied = applyProfileLimits({ ...RUN }, { timeoutMs: 300_000, maxToolCalls: 50 }, [], { worker: 'w', profile: 'p', measured: false });
  assert.equal(applied.limits.timeoutMs, 300_000);
  assert.equal(applied.limits.maxToolCalls, 50);
  assert.deepEqual(applied.provenance.timeoutMs, { measured: 300_000, effective: 300_000, source: 'profile' });
});

test('a measured profile value raises a default but never lowers it', () => {
  const lower = applyProfileLimits({ ...RUN }, { timeoutMs: 600_000 }, [], { worker: 'w', profile: 'p', measured: true });
  assert.equal(lower.limits.timeoutMs, 3_600_000);
  assert.deepEqual(lower.provenance.timeoutMs, { measured: 600_000, effective: 3_600_000, source: 'default' });
  const higher = applyProfileLimits({ ...RUN }, { timeoutMs: 7_200_000 }, [], { worker: 'w', profile: 'p', measured: true });
  assert.equal(higher.limits.timeoutMs, 7_200_000);
  assert.deepEqual(higher.provenance.timeoutMs, { measured: 7_200_000, effective: 7_200_000, source: 'profile' });
});

test('a measured profile firstWriteMs is benchmark-only and does not apply to a real run', () => {
  const applied = applyProfileLimits({ ...RUN }, { firstWriteMs: 300_000 }, [], { worker: 'w', profile: 'p', measured: true });
  assert.equal(applied.limits.firstWriteMs, undefined);
  assert.deepEqual(applied.provenance.firstWriteMs, { measured: 300_000, effective: null, source: 'default', note: 'a measured profile does not set a real-run firstWriteMs; set firstWriteMs on the worker to use it' });
});

test('with no profile value the run default is kept', () => {
  assert.deepEqual(applyProfileLimits({ ...RUN }, {}, [], { worker: 'w', profile: 'p' }).limits, RUN);
});

test('an explicit worker idle limit that exceeds the profile timeout is refused', () => {
  assert.throws(() => applyProfileLimits({ ...RUN, idleMs: 1_200_000 }, { timeoutMs: 600_000 }, ['idleMs'], { worker: 'w', profile: 'p', measured: false }), { code: 'PROFILE_LIMIT_CONFLICT', message: /idleMs 1200000 must not exceed timeoutMs 600000/u });
});

test('benchmarks pin the old limits: worker value, then profile value as written, then 10 minutes and 100 calls, with no idle stop', () => {
  assert.deepEqual(benchmarkLimitsView({ timeoutMs: 600_000, maxToolCalls: 100, maxCheckRuns: 12, idleMs: 900_000 }, undefined, [], { worker: 'w' }), { timeoutMs: 600_000, maxToolCalls: 100, maxCheckRuns: 12, idleMs: null });
  assert.deepEqual(
    benchmarkLimitsView({ timeoutMs: 1_200_000, maxToolCalls: 400, maxCheckRuns: 12, idleMs: 900_000 }, { timeoutMs: 300_000, maxToolCalls: 50, maxCheckRuns: 7, firstWriteMs: 120_000 }, ['maxToolCalls'], { worker: 'w' }),
    { timeoutMs: 300_000, maxToolCalls: 400, maxCheckRuns: 7, idleMs: null, firstWriteMs: 120_000 },
  );
  assert.throws(() => benchmarkLimitsView({ timeoutMs: 600_000, maxToolCalls: 100, maxCheckRuns: 12, idleMs: 900_000 }, { firstWriteMs: 700_000 }, [], { worker: 'w', profile: 'p' }), {
    code: 'PROFILE_LIMIT_CONFLICT',
    message: /firstWriteMs 700000 must stay below timeoutMs 600000 \(profile p\); benchmarks use timeoutMs 600000 unless the worker sets timeoutMs/u,
  });
});

test('benchmarkWorker hands benchmarks the pinned limits, and the run limits stay on the worker', () => {
  const resolved = { worker: { type: 'pi', limits: RUN }, benchmarkLimits: { timeoutMs: 600_000, maxToolCalls: 100, maxCheckRuns: 12, idleMs: null } };
  assert.deepEqual(benchmarkWorker(resolved).limits, resolved.benchmarkLimits);
  assert.deepEqual(resolved.worker.limits, RUN);
});

test('continuationFor names the continue command only for a run that stopped at a continuable limit with changes', () => {
  const base = { runId: 'worker-2026-01-01T00-00-00-000Z-abcd', taskId: 'task-a', worker: 'coder', changedPaths: [{ path: 'src/a.txt', change: 'modified' }] };
  const command = 'tinysdd worker start --task task-a --worker coder --base-run worker-2026-01-01T00-00-00-000Z-abcd';
  for (const outcome of ['timeout', 'tool_limit', 'no_progress', 'response_token_limit', 'stopped', 'raw_output_limit']) {
    assert.deepEqual(continuationFor({ ...base, outcome }), { continueWith: command }, outcome);
  }
  for (const outcome of ['completed', 'failed', undefined]) assert.equal(continuationFor({ ...base, outcome }), null, String(outcome));
  assert.deepEqual(continuationFor({ ...base, outcome: 'timeout', scopeViolations: [{ path: 'x' }] }), { continueWith: null, continueNote: 'the candidate has a scope violation, and a base run must be scope-clean' });
  assert.deepEqual(continuationFor({ ...base, outcome: 'timeout', changedPaths: [] }), { continueWith: null, continueNote: 'the run changed no files, so there is nothing to continue from' });
});

test('a failed run continues only when its model call failed; other failures leave no candidate to continue', () => {
  const base = { runId: 'r1', taskId: 't', worker: 'w', changedPaths: [{ path: 'src/a.txt', change: 'modified' }] };
  assert.equal(continuationFor({ ...base, outcome: 'failed', failureCause: 'model-call' }).continueWith, 'tinysdd worker start --task t --worker w --base-run r1');
  for (const failureCause of ['missing-tools', 'check-channel', 'process', undefined]) {
    assert.equal(continuationFor({ ...base, outcome: 'failed', failureCause }), null, String(failureCause));
  }
});

test('continuationFor names the profile and the project when the run was given them', () => {
  const base = { runId: 'r1', taskId: 't', worker: 'w', outcome: 'timeout', changedPaths: [{ path: 'src/a.txt', change: 'modified' }] };
  assert.equal(continuationFor({ ...base, profile: 'gemma-v1', project: '../repo' }).continueWith, 'tinysdd worker start --task t --worker w --profile gemma-v1 --project ../repo --base-run r1');
  assert.equal(continuationFor({ ...base, project: '/srv/my project' }).continueWith, "tinysdd worker start --task t --worker w --project '/srv/my project' --base-run r1");
});

test('an empty newest run continues from the chain with a note; two in a row give no command', () => {
  const base = { runId: 'r3', taskId: 't', worker: 'w', outcome: 'timeout' };
  const changed = [{ path: 'src/a.txt', change: 'modified' }];
  // r3 added nothing; r2 (the base) and r1 changed src/a.txt.
  const oneEmpty = continuationFor({ ...base, changedPaths: [], baseRun: { id: 'r2', paths: ['src/a.txt'], chain: [{ id: 'r1', paths: ['src/a.txt'] }, { id: 'r2', paths: ['src/a.txt'] }] } });
  assert.equal(oneEmpty.continueWith, 'tinysdd worker start --task t --worker w --base-run r3');
  assert.match(oneEmpty.continueNote, /^the newest run changed no files \(1 run in a row added nothing\)/u);
  // r3 and r2 added nothing; r1 changed src/a.txt.
  const twoEmpty = continuationFor({ ...base, changedPaths: [], baseRun: { id: 'r2', paths: ['src/a.txt'], chain: [{ id: 'r1', paths: ['src/a.txt'] }, { id: 'r2', paths: [] }] } });
  assert.equal(twoEmpty.continueWith, null);
  assert.match(twoEmpty.continueNote, /^2 runs in a row changed no files.*change the slice, context, worker or limit/u);
  // A base with no chain is one link: r3 empty on top of a changed r2 is one run in a row.
  assert.equal(continuationFor({ ...base, changedPaths: [], baseRun: { id: 'r2', paths: changed.map(({ path }) => path) } }).continueWith, 'tinysdd worker start --task t --worker w --base-run r3');
  // Nothing changed anywhere in the chain: there is nothing to continue from.
  assert.equal(continuationFor({ ...base, changedPaths: [], baseRun: { id: 'r2', paths: [] } }).continueNote, 'the run changed no files, so there is nothing to continue from');
  // A newest run with changes ends the streak, and the note is not needed.
  assert.equal(continuationFor({ ...base, changedPaths: changed, baseRun: { id: 'r2', paths: [], chain: [{ id: 'r1', paths: ['src/b.txt'] }, { id: 'r2', paths: [] }] } }).continueNote, undefined);
});

test('no continue command while the test review route blocks a worker start', () => {
  const base = { runId: 'r1', taskId: 't', worker: 'w', outcome: 'timeout', changedPaths: [{ path: 'src/a.txt', change: 'modified' }] };
  const blocked = continuationFor({ ...base, testReviewBlocked: true });
  assert.equal(blocked.continueWith, null);
  assert.match(blocked.continueNote, /test review route blocks/u);
});

test('continuationFor quotes values that are not plain words', () => {
  assert.equal(continuationFor({ outcome: 'timeout', runId: 'r', taskId: "it's", worker: 'a b', changedPaths: [{ path: 'a' }] }).continueWith, "tinysdd worker start --task 'it'\\''s' --worker 'a b' --base-run r");
});

test('a run record written before this change still gets a continue command', () => {
  const oldRecord = { outcome: 'tool_limit', runId: 'worker-2026-01-01T00-00-00-000Z-old', changedPaths: [{ path: 'src/a.txt', change: 'created' }], scopeViolations: [] };
  assert.equal(continuationFor({ ...oldRecord, taskId: 't', worker: 'w' }).continueWith, 'tinysdd worker start --task t --worker w --base-run worker-2026-01-01T00-00-00-000Z-old');
});

test('a thinking profile with a response limit of 16384 tokens or less is warned about before a start', () => {
  const model = { id: 'm', reasoning: true, maxTokens: 16_384 };
  const warned = piRuntimePreflight({ api: 'openai-completions', model: { ...model }, thinking: 'medium' });
  assert.ok(warned.warnings.some((warning) => /responseBudget\.maxTokens above 16384/u.test(warning)), JSON.stringify(warned.warnings));
  assert.equal(piRuntimePreflight({ api: 'openai-completions', model: { ...model, maxTokens: 32_768 }, thinking: 'medium' }).warnings.some((warning) => /response limit/u.test(warning)), false);
  assert.equal(piRuntimePreflight({ api: 'openai-completions', model: { ...model }, thinking: 'off' }).warnings.some((warning) => /response limit/u.test(warning)), false);
});

test('the worker package still loads the run limit constants', async () => {
  const source = await readFile(new URL('../src/limits.mjs', import.meta.url), 'utf8');
  assert.match(source, /DEFAULT_IDLE_MS = 900_000/u);
});
