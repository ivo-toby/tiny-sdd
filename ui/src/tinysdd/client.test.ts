import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { createTinysddClient } from './client.js';
import type { Failure, Result } from '../result.js';
import { finishRun, readStep, startRun, thinkingStep } from './run-fixtures.js';
import { createStub, fixtureData, makeFixtureProject, REAL_CLI, type Stub } from './stub-binary.js';

const PROJECT = '/projects/demo';

function failureOf<T>(result: Result<T>): Failure {
  if (result.ok) {
    assert.fail('expected a failure');
  }
  return result.error;
}

function valueOf<T>(result: Result<T>): T {
  if (!result.ok) {
    assert.fail(`${result.error.code}: ${result.error.message}`);
  }
  return result.value;
}

function clientFor(binary: string, timeoutMs = 10_000): ReturnType<typeof createTinysddClient> {
  return createTinysddClient({ binary, timeoutMs, lockedBackoffMs: 1 });
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('client against the stub', () => {
  it('asks for --json and the project, then returns the typed tasks of the recorded status', async () => {
    const stub = createStub();
    const status = valueOf(await clientFor(stub.path).status(PROJECT));
    assert.deepEqual(stub.calls(), [['--json', '--project', PROJECT, 'status']]);
    assert.deepEqual(status.tasks.map((task) => [task.id, task.status, task.order]), [['alpha', 'ready', 1], ['beta', 'blocked', 2]]);
    assert.deepEqual(status.tasks[0]?.approval, { by: 'ivo', reason: 'ok', approvedAt: '2026-12-01T14:15:00.594Z', current: true });
    assert.deepEqual(status.tasks[1]?.blockedBy, ['alpha']);
  });

  it('passes the feature and launch id through to the right commands', async () => {
    const stub = createStub();
    const client = clientFor(stub.path);
    valueOf(await client.status(PROJECT, 'feat-one'));
    valueOf(await client.next(PROJECT));
    valueOf(await client.phaseStatus(PROJECT, 'feat-one'));
    valueOf(await client.usageReport(PROJECT, 'feat-one'));
    valueOf(await client.featureReport(PROJECT, 'feat-one'));
    valueOf(await client.workerStatus(PROJECT, 'launch-11111111-1111-1111-1111-111111111111'));
    assert.deepEqual(
      stub.calls().map((call) => call.slice(3)),
      [
        ['status', '--feature', 'feat-one'],
        ['next'],
        ['phase', 'status', '--feature', 'feat-one'],
        ['usage', 'report', '--feature', 'feat-one'],
        ['feature', 'report', '--feature', 'feat-one'],
        ['worker', 'status', '--id', 'launch-11111111-1111-1111-1111-111111111111'],
      ],
    );
  });

  it('keeps the CLI error code, message and details of an error envelope', async () => {
    const stub = createStub();
    stub.set({ mode: 'error', errorCode: 'TASK_NOT_FOUND' });
    const failure = failureOf(await clientFor(stub.path).status(PROJECT));
    assert.equal(failure.code, 'TINYSDD_ERROR');
    assert.deepEqual(failure.cli, { code: 'TASK_NOT_FOUND', message: 'stub says TASK_NOT_FOUND', details: { owner: { pid: 1 } } });
    assert.equal(stub.calls().length, 1, 'only LOCKED is retried');
  });

  it('keeps the error envelope of the real worker status for an unknown launch', async () => {
    const stub = createStub();
    stub.set({ replay: { 'worker status': 'error-launch-not-found.json' } });
    const failure = failureOf(await clientFor(stub.path).workerStatus(PROJECT, 'launch-00000000-0000-0000-0000-000000000000'));
    assert.equal(failure.cli?.code, 'LAUNCH_NOT_FOUND');
    assert.equal(failure.cli.details, undefined);
  });

  it('reports output that is not JSON, and JSON that is not the envelope', async () => {
    const stub = createStub();
    stub.set({ mode: 'invalid-json' });
    assert.equal(failureOf(await clientFor(stub.path).run(PROJECT, ['status'])).code, 'TINYSDD_INVALID_OUTPUT');
    stub.set({ mode: 'not-envelope' });
    assert.equal(failureOf(await clientFor(stub.path).run(PROJECT, ['status'])).code, 'TINYSDD_INVALID_OUTPUT');
  });

  it('reports a non-zero exit without an envelope, with the stderr tail', async () => {
    const stub = createStub();
    stub.set({ mode: 'exit-nonzero' });
    const failure = failureOf(await clientFor(stub.path).run(PROJECT, ['status']));
    assert.equal(failure.code, 'TINYSDD_INVALID_OUTPUT');
    assert.match(failure.message, /exit 3/);
    assert.match(failure.message, /boom happened/);
  });

  it('times out a hanging call and kills the child', async () => {
    const stub = createStub();
    stub.set({ mode: 'hang' });
    const started = Date.now();
    const failure = failureOf(await clientFor(stub.path, 300).run(PROJECT, ['status']));
    assert.equal(failure.code, 'TINYSDD_TIMEOUT');
    assert.ok(Date.now() - started < 5000);
    const pid = stub.hangPid();
    assert.notEqual(pid, undefined);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(pid !== undefined && isAlive(pid), false, 'the hung child must be gone');
  });

  it('reports a binary that cannot be started', async () => {
    const failure = failureOf(await clientFor(join(makeTempDir(), 'missing-tinysdd')).run(PROJECT, ['status']));
    assert.equal(failure.code, 'TINYSDD_SPAWN_FAILED');
  });

  it('retries LOCKED and returns the data once the lock is gone', async () => {
    const stub = createStub();
    stub.set({ mode: 'locked', lockedTimes: 2 });
    const status = valueOf(await clientFor(stub.path).status(PROJECT));
    assert.equal(status.tasks.length, 2);
    assert.equal(stub.calls().length, 3);
  });

  it('gives up on LOCKED after 5 retries and reports the CLI code', async () => {
    const stub = createStub();
    stub.set({ mode: 'locked', lockedTimes: 100 });
    const failure = failureOf(await clientFor(stub.path).status(PROJECT));
    assert.equal(failure.code, 'TINYSDD_ERROR');
    assert.equal(failure.cli?.code, 'LOCKED');
    assert.equal(stub.calls().length, 6);
  });
});

describe('schema versions', () => {
  /** Writes a recorded envelope with one edit into the stub's folder and returns its path. */
  function variant(stub: Stub, name: string, changes: (data: Record<string, unknown>) => Record<string, unknown>): string {
    const data = fixtureData(name);
    assert.ok(typeof data === 'object' && data !== null);
    const path = join(stub.directory, `variant-${name}`);
    writeFileSync(path, JSON.stringify({ ok: true, data: { ...data, ...changes({ ...data }) } }));
    return path;
  }

  it('refuses schemaVersion 2 of status explicitly', async () => {
    const stub = createStub();
    const path = variant(stub, 'status.json', () => ({ schemaVersion: 2 }));
    stub.set({ replay: { status: path } });
    const failure = failureOf(await clientFor(stub.path).status(PROJECT));
    assert.equal(failure.code, 'TINYSDD_SCHEMA_UNSUPPORTED');
  });

  it('refuses phaseSchemaVersion 2 of phase status and schemaVersion 2 of a report', async () => {
    const stub = createStub();
    const phase = variant(stub, 'phase-status.json', () => ({ phaseSchemaVersion: 2 }));
    const report = variant(stub, 'usage-report.json', (data) => ({ report: { ...(typeof data['report'] === 'object' ? data['report'] : {}), schemaVersion: 2 } }));
    stub.set({ replay: { 'phase status': phase, 'usage report': report } });
    const client = clientFor(stub.path);
    assert.equal(failureOf(await client.phaseStatus(PROJECT, 'feat-one')).code, 'TINYSDD_SCHEMA_UNSUPPORTED');
    assert.equal(failureOf(await client.usageReport(PROJECT, 'feat-one')).code, 'TINYSDD_SCHEMA_UNSUPPORTED');
  });
});

describe('typed reads of the recorded output', () => {
  it('reads next, phase status, usage and feature report', async () => {
    const client = clientFor(createStub().path);
    const next = valueOf(await client.next(PROJECT));
    assert.deepEqual(next.next, { action: 'ready', taskId: 'alpha' });
    const phases = valueOf(await client.phaseStatus(PROJECT, 'feat-one'));
    assert.equal(phases.phases['research']?.status, 'pending');
    assert.equal(Object.keys(phases.phases).length, 9);
    const usage = valueOf(await client.usageReport(PROJECT, 'feat-one'));
    assert.equal(usage.totals.frontier.input, 'UNKNOWN');
    assert.deepEqual(usage.totals.frontier.knownSubtotals['input'], 100);
    assert.equal(valueOf(await client.featureReport(PROJECT, 'feat-one')).feature, 'feat-one');
    const launch = valueOf(await client.workerStatus(PROJECT, 'launch-11111111-1111-1111-1111-111111111111'));
    assert.deepEqual([launch.state, launch.runId, launch.outcome, launch.finishedAt], ['finished', 'worker-2026-12-01T10-00-05-000Z-abcd1234', 'completed', null]);
  });
});

describe('client against the real CLI', () => {
  it('reads what the real tinysdd prints for a fresh project with one task', async () => {
    const project = makeTempDir();
    mkdirSync(join(project, 'docs'));
    writeFileSync(join(project, 'docs', 'brief.md'), '# Brief\n');
    const cli = (...args: string[]): void => {
      execFileSync(process.execPath, [REAL_CLI, '--json', '--project', project, ...args], { stdio: 'pipe' });
    };
    cli('init');
    cli('task', 'add', '--id', 'one', '--brief', 'docs/brief.md', '--allow', 'src/one.ts', '--feature', 'feat');
    const client = clientFor(REAL_CLI);
    const status = valueOf(await client.status(project));
    assert.deepEqual(status.tasks.map((task) => [task.id, task.status, task.feature, task.approval]), [['one', 'pending_approval', 'feat', null]]);
    const next = valueOf(await client.next(project));
    assert.deepEqual(next.next, { action: 'pending_approval', taskId: 'one' });
    const missing = failureOf(await client.workerStatus(project, 'launch-00000000-0000-0000-0000-000000000000'));
    assert.equal(missing.cli?.code, 'LAUNCH_NOT_FOUND');
    const phases = valueOf(await client.phaseStatus(project, 'feat'));
    assert.equal(phases.feature, 'feat');
    const report = valueOf(await client.usageReport(project, 'feat'));
    assert.equal(report.accepted, false);
  });
});

describe('worker events', () => {
  const RUN = 'worker-2026-12-01T10-00-05-000Z-abcd1234';

  function projectWithRun(finish: string | null): string {
    const project = makeFixtureProject();
    startRun(project, RUN, { events: [...readStep('src/a.ts'), ...thinkingStep('plan', 'Editing now.')] });
    if (finish !== null) {
      finishRun(project, RUN, finish);
    }
    return project;
  }

  function passthrough(): Stub {
    const stub = createStub();
    stub.set({ passthrough: { 'worker events': REAL_CLI } });
    return stub;
  }

  it('reads a page of events with its cursor from the real CLI', async () => {
    const stub = passthrough();
    const client = clientFor(stub.path);
    const page = valueOf(await client.workerEvents(projectWithRun(null), RUN, { after: 0 }));
    assert.deepEqual(page.events.map((event) => [event.index, event.kind]), [[1, 'tool_call'], [2, 'tool_result'], [3, 'reasoning'], [4, 'assistant_text'], [5, 'usage']]);
    assert.deepEqual([page.runner, page.nextCursor, page.hasMore, page.complete, page.outcome], ['pi', 5, false, false, null]);
    const next = valueOf(await client.workerEvents(projectWithRun(null), RUN, { after: 3, limit: 1 }));
    assert.deepEqual([next.events.map((event) => event.index), next.hasMore], [[4], true]);
    assert.deepEqual(stub.calls().at(-1)?.slice(3), ['worker', 'events', '--run', RUN, '--after', '3', '--limit', '1']);
  });

  it('still returns the events of a run that ended with tool_limit, which the CLI prints as WORKER_FAILED', async () => {
    const client = clientFor(passthrough().path);
    const page = valueOf(await client.workerEvents(projectWithRun('tool_limit'), RUN, { after: 0 }));
    assert.deepEqual([page.complete, page.outcome, page.events.at(-1)?.kind], [true, 'tool_limit', 'outcome']);
  });

  it('keeps RUN_NOT_FOUND and RUN_OUTPUT_MISSING as codes of their own', async () => {
    const client = clientFor(passthrough().path);
    const project = projectWithRun(null);
    assert.equal(failureOf(await client.workerEvents(project, 'worker-2026-12-01T10-00-05-000Z-00000000', { after: 0 })).code, 'RUN_NOT_FOUND');
    unlinkSync(join(project, '.tinysdd', 'runs', RUN, 'stdout.jsonl'));
    assert.equal(failureOf(await client.workerEvents(project, RUN, { after: 0 })).code, 'RUN_OUTPUT_MISSING');
  });

  it('refuses a run id of another shape without calling the CLI', async () => {
    const stub = passthrough();
    const client = clientFor(stub.path);
    for (const id of ['', '../x', 'launch-1', 'worker-a/b', 'worker-a b', 'worker-']) {
      assert.equal(failureOf(await client.workerEvents(PROJECT, id, { after: 0 })).code, 'INVALID_RUN_ID', id);
    }
    assert.deepEqual(stub.calls(), []);
  });

  it('reports an event list it cannot read as invalid output', async () => {
    const stub = createStub();
    const bad = join(stub.directory, 'events-bad.json');
    writeFileSync(bad, JSON.stringify({ ok: true, data: { runId: RUN, runner: 'pi', events: [{ kind: 'tool_call' }], nextCursor: 0, hasMore: false, complete: false, outcome: null } }));
    stub.set({ replay: { 'worker events': bad } });
    assert.equal(failureOf(await clientFor(stub.path).workerEvents(PROJECT, RUN, { after: 0 })).code, 'TINYSDD_INVALID_OUTPUT');
  });

  it('lists a kind it does not know as other, with the kind as its type', async () => {
    const stub = createStub();
    const file = join(stub.directory, 'events-new.json');
    writeFileSync(file, JSON.stringify({ ok: true, data: { runId: RUN, runner: 'pi', events: [{ index: 1, time: null, kind: 'brand_new' }], nextCursor: 1, hasMore: false, complete: false, outcome: null } }));
    stub.set({ replay: { 'worker events': file } });
    const page = valueOf(await clientFor(stub.path).workerEvents(PROJECT, RUN, { after: 0 }));
    assert.deepEqual(page.events, [{ index: 1, time: null, kind: 'other', type: 'brand_new' }]);
  });
});
