import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseLaunch, parseWorkerStatus } from './parse-launch.js';
import { parseFeatureReport, parsePhaseStatus } from './parse-report.js';
import { parseNext, parseStatus } from './parse-task.js';
import { fixtureData } from './stub-binary.js';
import type { Result } from '../result.js';

function value<T>(result: Result<T>): T {
  if (!result.ok) {
    assert.fail(`${result.error.code}: ${result.error.message}`);
  }
  return result.value;
}

describe('parseNext on a hand-made accepted, applied and superseded task set', () => {
  const next = value(parseNext(fixtureData('handmade-next-accepted.json')));

  it('types approval, review, applied run and worker', () => {
    const alpha = next.tasks[0];
    assert.equal(alpha?.status, 'accepted');
    assert.deepEqual(alpha.review, {
      verdict: 'accepted',
      by: 'ivo',
      reviewedAt: '2026-12-01T15:00:00.000Z',
      current: true,
      appliedFromRun: { runId: 'worker-2026-12-01T10-00-05-000Z-abcd1234', identical: true },
    });
    assert.deepEqual(alpha.applied, { runId: 'worker-2026-12-01T10-00-05-000Z-abcd1234', appliedAt: '2026-12-01T14:59:00.000Z', files: 1 });
    assert.deepEqual([alpha.worker, alpha.workerReason, alpha.protect, alpha.dependents], ['qwen', 'small slice', ['src/keep.ts'], ['beta']]);
  });

  it('types a closure and keeps fields it does not know in raw', () => {
    assert.equal(next.tasks[2]?.feature, null);
    assert.deepEqual(next.tasks[2].closure, { kind: 'superseded', by: 'ivo', reason: 'replaced', closedAt: '2026-12-01T12:00:00.000Z', supersededBy: ['beta'] });
    assert.deepEqual(next.tasks[0]?.raw['futureField'], { kept: true });
    assert.deepEqual(next.next, { action: 'ready', taskId: 'beta' });
  });
});

describe('parseStatus on recorded output', () => {
  it('reads a blocked review and a closed task as printed by the CLI', () => {
    const status = value(parseStatus(fixtureData('status-rich.json')));
    const gamma = status.tasks.find((task) => task.id === 'gamma');
    assert.deepEqual(gamma?.review, { verdict: 'blocked', by: 'ivo', reviewedAt: gamma?.review?.reviewedAt, current: null, appliedFromRun: null });
    assert.equal(gamma.approval?.current, false);
    assert.equal(status.tasks.find((task) => task.id === 'beta')?.closure?.kind, 'closed');
  });

  it('reads an empty project', () => {
    assert.deepEqual(value(parseStatus(fixtureData('status-empty.json'))).tasks, []);
  });

  it('names every wrong field, not only the first', () => {
    const result = parseStatus({ schemaVersion: 1, tasks: [{ id: 5, brief: 'b', dependsOn: 'x' }] });
    if (result.ok) {
      assert.fail('expected a failure');
    }
    const message = result.error.message;
    assert.match(message, /tasks\[0\]\.id must be a string/);
    assert.match(message, /tasks\[0\]\.dependsOn must be an array/);
    assert.match(message, /tasks\[0\]\.status must be a string/);
  });

  it('rejects a missing and a different schemaVersion with different codes', () => {
    const missing = parseStatus({ tasks: [] });
    const other = parseStatus({ schemaVersion: '1', tasks: [] });
    assert.equal(missing.ok ? '' : missing.error.code, 'TINYSDD_INVALID_OUTPUT');
    assert.equal(other.ok ? '' : other.error.code, 'TINYSDD_SCHEMA_UNSUPPORTED');
  });

  it('refuses a next without the next field', () => {
    assert.equal(parseNext({ schemaVersion: 1, tasks: [] }).ok, false);
  });
});

describe('parseFeatureReport and parsePhaseStatus', () => {
  it('keeps UNKNOWN and the known subtotals of frontier and local usage', () => {
    const report = value(parseFeatureReport(fixtureData('usage-report.json')));
    assert.equal(report.totals.frontier.input, 'UNKNOWN');
    assert.equal(report.totals.frontier.knownSubtotals['input'], 100);
    assert.equal(report.totals.local.knownSubtotals['input'], null);
    assert.equal(report.stale, true);
    assert.equal(report.totals.local.raw['elapsedMs'], 'UNKNOWN');
  });

  it('accepts a number where the report has one', () => {
    const metrics = { ...value(parseFeatureReport(fixtureData('usage-report.json'))).totals.frontier.raw, input: 42 };
    const edited = { report: { schemaVersion: 1, generatedAt: 'now', frontier: { totals: metrics }, local: { totals: metrics } }, feature: 'f', accepted: false, stale: false, eligible: false };
    assert.equal(value(parseFeatureReport(edited)).totals.frontier.input, 42);
  });

  it('reads the nine phases', () => {
    const phases = value(parsePhaseStatus(fixtureData('phase-status.json')));
    assert.deepEqual(Object.keys(phases.phases), ['specify', 'research', 'plan', 'slice', 'write-tests', 'implement', 'verify', 'review', 'archive']);
    assert.equal(phases.phases['specify']?.configured, false);
  });
});

describe('launch parsing', () => {
  it('rejects a launch state the CLI does not have', () => {
    assert.equal(parseWorkerStatus({ id: 'x', status: 'paused', request: {} }).ok, false);
  });

  it('takes run and outcome from result.data and the error code from a failed launcher', () => {
    const request = { id: 'launch-1', taskId: 'alpha', worker: 'qwen', requestedAt: '2026-12-01T10:00:00.000Z', pid: 7 };
    const failed = value(parseLaunch({ request, result: { ok: false, error: { code: 'WORKER_FAILED', message: 'm' }, data: { runId: 'worker-1', outcome: 'timeout' } }, state: 'finished', stopRequestedAt: null, finishedAt: null }));
    assert.deepEqual([failed.runId, failed.outcome, failed.errorCode, failed.errorMessage, failed.pid], ['worker-1', 'timeout', 'WORKER_FAILED', 'm', 7]);
    const running = value(parseLaunch({ request, result: undefined, state: 'running', stopRequestedAt: null, finishedAt: null }));
    assert.deepEqual([running.runId, running.outcome, running.errorCode, running.errorMessage], [null, null, null, null]);
  });
});
