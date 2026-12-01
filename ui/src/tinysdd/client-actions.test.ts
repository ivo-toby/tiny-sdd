import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Result } from '../result.js';
import { createTinysddClient } from './client.js';
import { createStub } from './stub-binary.js';

const PROJECT = '/projects/demo';
const REASON = '--looks fine; "quoted" and $(not run)';

function valueOf<T>(result: Result<T>): T {
  if (!result.ok) {
    assert.fail(`${result.error.code}: ${result.error.message}`);
  }
  return result.value;
}

function clientFor(binary: string): ReturnType<typeof createTinysddClient> {
  return createTinysddClient({ binary, timeoutMs: 10_000, lockedBackoffMs: 1 });
}

describe('client actions', () => {
  it('runs the exact CLI command of each action, every value as one --flag=value argument', async () => {
    const stub = createStub();
    const client = clientFor(stub.path);
    valueOf(await client.approveTask(PROJECT, { taskId: 'alpha', by: 'ivo', reason: REASON }));
    valueOf(await client.startWorker(PROJECT, { taskId: 'alpha' }));
    valueOf(await client.startWorker(PROJECT, { taskId: 'alpha', worker: 'qwen' }));
    valueOf(await client.startWorker(PROJECT, { taskId: 'alpha', worker: 'qwen', baseRun: 'worker-2026-12-01T10-00-05-000Z-abcd1234' }));
    valueOf(await client.stopLaunch(PROJECT, { launchId: 'launch-11111111-1111-1111-1111-111111111111' }));
    valueOf(await client.applyRun(PROJECT, { taskId: 'alpha', runId: 'worker-2026-12-01T10-00-05-000Z-abcd1234', by: 'ivo' }));
    valueOf(await client.verifyRun(PROJECT, { taskId: 'alpha', runId: 'worker-2026-12-01T10-00-05-000Z-abcd1234' }));
    valueOf(await client.reviewTask(PROJECT, { taskId: 'alpha', verdict: 'accepted', evidence: 'docs/reviews/alpha.md', by: 'ivo' }));
    valueOf(await client.acceptFeature(PROJECT, { feature: 'feat-one', by: 'ivo', reason: 'all slices accepted' }));
    assert.deepEqual(
      stub.calls().map((call) => call.slice(3)),
      [
        ['task', 'approve', '--id=alpha', '--by=ivo', `--reason=${REASON}`],
        ['worker', 'start', '--task=alpha'],
        ['worker', 'start', '--task=alpha', '--worker=qwen'],
        ['worker', 'start', '--task=alpha', '--worker=qwen', '--base-run=worker-2026-12-01T10-00-05-000Z-abcd1234'],
        ['worker', 'stop', '--id=launch-11111111-1111-1111-1111-111111111111', '--wait-ms=15000'],
        ['task', 'apply', '--id=alpha', '--run=worker-2026-12-01T10-00-05-000Z-abcd1234', '--by=ivo'],
        ['task', 'verify', '--id=alpha', '--run=worker-2026-12-01T10-00-05-000Z-abcd1234'],
        ['task', 'review', '--id=alpha', '--verdict=accepted', '--evidence=docs/reviews/alpha.md', '--by=ivo'],
        ['feature', 'accept', '--feature=feat-one', '--by=ivo', '--reason=all slices accepted'],
      ],
    );
  });

  it('reads a verification, and takes a failing check for a result, not an error', async () => {
    const stub = createStub();
    const client = clientFor(stub.path);
    const run = { taskId: 'alpha', runId: 'worker-2026-12-01T10-00-05-000Z-abcd1234' };
    const passed = valueOf(await client.verifyRun(PROJECT, run)).verification;
    assert.equal(passed.status, 'passed');
    assert.equal(passed.current, true);
    assert.deepEqual(passed.checks.map((check) => [check.id, check.outcome, check.exitCode]), [['unit', 'passed', 0], ['lint', 'passed', 0]]);
    stub.set({ replay: { 'task verify': 'handmade-verify-failed.json' } });
    const failed = valueOf(await client.verifyRun(PROJECT, run)).verification;
    assert.equal(failed.status, 'failed');
    assert.deepEqual(failed.checks.map((check) => check.outcome), ['failed', 'passed']);
    assert.equal(failed.checks[0]?.tail, '1 failing\n');
  });

  it('returns any other refusal of task verify as an error, and never reads a pass out of a malformed answer', async () => {
    const stub = createStub();
    const client = clientFor(stub.path);
    const run = { taskId: 'alpha', runId: 'worker-2026-12-01T10-00-05-000Z-abcd1234' };
    stub.set({ mode: 'error', errorCode: 'CHECK_RUNNER_UNAVAILABLE' });
    const refused = await client.verifyRun(PROJECT, run);
    assert.equal(!refused.ok && refused.error.cli?.code, 'CHECK_RUNNER_UNAVAILABLE');
    stub.set({ mode: 'replay', replay: { 'task verify': 'handmade-action-done.json' } });
    const odd = await client.verifyRun(PROJECT, run);
    assert.equal(odd.ok, false);
  });

  it('reads the launch id and the warnings of worker start, without repeating a warning', async () => {
    const stub = createStub();
    const started = valueOf(await clientFor(stub.path).startWorker(PROJECT, { taskId: 'alpha' }));
    assert.deepEqual(started, {
      action: 'start',
      taskId: 'alpha',
      launchId: 'launch-22222222-2222-2222-2222-222222222222',
      warnings: ['run_checks unavailable: no sandbox', 'profile has no benchmark'],
    });
  });

  it('refuses a worker start that prints no launch id', async () => {
    const stub = createStub();
    stub.set({ replay: { 'worker start': 'handmade-action-done.json' } });
    const noId = await clientFor(stub.path).startWorker(PROJECT, { taskId: 'alpha' });
    assert.ok(!noId.ok);
    assert.equal(noId.error.code, 'TINYSDD_INVALID_OUTPUT');
  });

  it('passes the CLI refusal through with its own code and message', async () => {
    const stub = createStub();
    stub.set({ mode: 'error', errorCode: 'APPROVAL_STALE' });
    const result = await clientFor(stub.path).reviewTask(PROJECT, { taskId: 'alpha', verdict: 'blocked', evidence: 'e.md', by: 'ivo' });
    assert.ok(!result.ok);
    assert.equal(result.error.code, 'TINYSDD_ERROR');
    assert.deepEqual(result.error.cli?.code, 'APPROVAL_STALE');
    assert.equal(stub.calls().length, 1, 'a refusal is not retried');
  });

  it('retries a LOCKED answer, which means the command did not run', async () => {
    const stub = createStub();
    stub.set({ mode: 'locked', lockedTimes: 2 });
    valueOf(await clientFor(stub.path).approveTask(PROJECT, { taskId: 'alpha', by: 'ivo', reason: 'ok' }));
    assert.equal(stub.calls().length, 3);
  });
});
