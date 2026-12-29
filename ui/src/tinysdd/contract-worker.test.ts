// The worker commands and the task commands of the daemon, on the real CLI. A worker run itself needs a model: see the gaps in CONTRACT.md.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { before, describe, it, type TestContext } from 'node:test';
import { isRecord, type Result } from '../result.js';
import { cliCodeOf, contractClient, isolateMachine, makeEmptyProject, valueOf } from './contract-rig.js';
import { addTaskProject, FEATURE, fakeRun, makeTaskProject, RUN_FAILING, RUN_MISSING, RUN_PASSING, TASK } from './contract-run.js';
import { FIXTURE_LAUNCH_ID, FIXTURE_PROJECT } from './stub-binary.js';
import type { Task } from './types.js';
import { appendEvents, finishRun, readStep, startRun, thinkingStep } from './run-fixtures.js';

const client = contractClient();
const OPERATOR = 'contract-operator';

function reviewOf(task: Task | undefined): unknown[] {
  return [task?.review?.verdict, task?.review?.current, task?.review?.appliedFromRun?.runId];
}

describe('contract: worker configuration commands', () => {
  before(isolateMachine);

  it('worker --help and worker set --help list what the daemon looks for', async () => {
    const repo = makeEmptyProject();
    const commands = valueOf(await client.workerCommands(repo));
    for (const name of ['start', 'status', 'stop', 'events', 'set', 'remove', 'default']) {
      assert.ok(commands.includes(name), `worker --help does not list ${name}`);
    }
    const flags = valueOf(await client.workerSetFlags(repo));
    for (const flag of ['--worker', '--type', '--opencode-config', '--provider', '--model', '--profile', '--timeout-ms', '--max-tool-calls']) {
      assert.ok(flags.includes(flag), `worker set --help does not list ${flag}`);
    }
  });

  it('worker set, default and remove report the worker they acted on', async () => {
    const repo = makeEmptyProject();
    const created = valueOf(await client.workerSet(repo, { name: 'coder', provider: 'titan', model: 'titan/x', timeoutMs: 1_800_000 }));
    assert.deepEqual([created.worker, created.created, created.changed, created.profile.id, created.profile.state], ['coder', true, true, null, 'absent']);
    assert.ok(created.warnings.some((warning) => warning.includes('no profile matches')));
    const unchanged = valueOf(await client.workerSet(repo, { name: 'coder', provider: 'titan', model: 'titan/x' }));
    assert.deepEqual([unchanged.created, unchanged.changed], [false, false]);
    valueOf(await client.workerSet(repo, { name: 'second', provider: 'titan', model: 'titan/y' }));
    assert.equal(valueOf(await client.workerDefault(repo, 'second')), 'second');
    assert.equal(valueOf(await client.workerRemove(repo, 'coder')), 'coder');
    assert.deepEqual(Object.keys(valueOf(await client.workers(repo))), ['second']);
    const limits = valueOf(await client.workerConfig(repo)).workers[0]?.limits;
    assert.equal(limits?.timeoutMs.source, 'default');
  });

  it('a worker limit set on the worker is reported with the source worker', async () => {
    const repo = makeEmptyProject();
    valueOf(await client.workerSet(repo, { name: 'coder', provider: 'titan', model: 'titan/x', timeoutMs: 1_800_000, maxToolCalls: 7 }));
    const limits = valueOf(await client.workerConfig(repo)).workers[0]?.limits;
    assert.deepEqual([limits?.timeoutMs, limits?.maxToolCalls], [{ value: 1_800_000, source: 'worker' }, { value: 7, source: 'worker' }]);
  });

  it('a worker on a route with one measured profile gets that profile, and config show --worker names it', async () => {
    const repo = makeEmptyProject();
    const profile = valueOf(await client.models(repo)).profiles.find((item) => item.status === 'tested-inconclusive' || item.status === 'baseline');
    assert.ok(profile !== undefined);
    const candidates = valueOf(await client.routeProfiles(repo, profile.route)).candidates;
    assert.ok(candidates.length > 0);
    const [only] = candidates;
    const change = valueOf(await client.workerSet(repo, { name: 'measured', provider: profile.route.split('/')[0] ?? '', model: profile.route, ...(candidates.length === 1 ? {} : { profile: only?.id ?? '' }) }));
    assert.deepEqual([change.profile.id, change.profile.state, change.profile.selectedBy === 'none'], [only?.id, 'measured', false]);
    assert.deepEqual(valueOf(await client.workerProfile(repo, 'measured')), { id: only?.id, status: only?.status, state: 'measured' });
  });

  it('WORKER_IS_DEFAULT: the default worker is not removed while it is the only one', async () => {
    const repo = makeEmptyProject();
    valueOf(await client.workerSet(repo, { name: 'coder', provider: 'titan', model: 'titan/x' }));
    assert.equal(cliCodeOf(await client.workerRemove(repo, 'coder')), 'WORKER_IS_DEFAULT');
  });

  it('worker start is refused before any model call: no worker selected, then a provider Pi does not know', async () => {
    const repo = makeTaskProject();
    assert.equal(cliCodeOf(await client.startWorker(repo, { taskId: TASK })), 'WORKER_NOT_SELECTED');
    valueOf(await client.workerSet(repo, { name: 'coder', provider: 'contract-no-such-provider', model: 'x' }));
    assert.equal(cliCodeOf(await client.startWorker(repo, { taskId: TASK })), 'WORKER_PREFLIGHT_FAILED');
  });
});

describe('contract: launches and runs of the worker', () => {
  it('worker status reads a launch folder and worker stop answers for a finished one', async () => {
    const repo = makeEmptyProject();
    cpSync(join(FIXTURE_PROJECT, 'launches'), join(repo, '.tinysdd', 'launches'), { recursive: true });
    const launch = valueOf(await client.workerStatus(repo, FIXTURE_LAUNCH_ID));
    assert.deepEqual([launch.id, launch.task, launch.worker, launch.state, launch.outcome], [FIXTURE_LAUNCH_ID, 'alpha', 'qwen', 'finished', 'completed']);
    assert.match(launch.runId ?? '', /^worker-/u);
    const stopped = valueOf(await client.stopLaunch(repo, { launchId: FIXTURE_LAUNCH_ID }));
    assert.deepEqual([stopped.action, stopped.launchId], ['stop', FIXTURE_LAUNCH_ID]);
  });

  it('LAUNCH_NOT_FOUND for a launch that does not exist, in status and in stop', async () => {
    const repo = makeEmptyProject();
    const unknown = 'launch-00000000-0000-0000-0000-000000000000';
    assert.equal(cliCodeOf(await client.workerStatus(repo, unknown)), 'LAUNCH_NOT_FOUND');
    assert.equal(cliCodeOf(await client.stopLaunch(repo, { launchId: unknown })), 'LAUNCH_NOT_FOUND');
  });

  it('worker events pages through a run that is still writing and then reports it complete', async () => {
    const repo = makeEmptyProject();
    const run = 'worker-2026-12-01T10-00-05-000Z-abcd1234';
    startRun(repo, run, { events: readStep('src/a.ts') });
    const first = valueOf(await client.workerEvents(repo, run, { after: 0 }));
    assert.deepEqual([first.runId, first.runner, first.complete, first.outcome, first.events.map((event) => event.kind)], [run, 'pi', false, null, ['tool_call', 'tool_result']]);
    appendEvents(repo, run, thinkingStep('plan', 'Editing now.'));
    finishRun(repo, run, 'completed');
    const rest = valueOf(await client.workerEvents(repo, run, { after: first.nextCursor, limit: 2 }));
    assert.deepEqual([rest.events.map((event) => event.index), rest.hasMore], [[3, 4], true]);
    const last = valueOf(await client.workerEvents(repo, run, { after: rest.nextCursor }));
    assert.deepEqual([last.complete, last.outcome, last.hasMore, last.events.at(-1)?.kind], [true, 'completed', false, 'outcome']);
  });

  it('RUN_NOT_FOUND and RUN_OUTPUT_MISSING come back as codes of their own', async () => {
    const repo = makeEmptyProject();
    const run = 'worker-2026-12-01T10-00-05-000Z-abcd1234';
    const missing = await client.workerEvents(repo, run, { after: 0 });
    assert.ok(!missing.ok);
    assert.equal(missing.error.code, 'RUN_NOT_FOUND');
    const folder = startRun(repo, run, {});
    rmSync(join(folder, 'stdout.jsonl'));
    const silent = await client.workerEvents(repo, run, { after: 0 });
    assert.ok(!silent.ok);
    assert.equal(silent.error.code, 'RUN_OUTPUT_MISSING');
    mkdirSync(join(repo, 'unused'));
  });
});

describe('contract: task commands on a task with faked runs', () => {
  let repo = '';

  before(() => {
    repo = makeTaskProject();
  });

  it('task approve turns a pending task into a ready one, by the operator', async () => {
    const pending = addTaskProject();
    assert.equal(valueOf(await client.status(pending)).tasks[0]?.status, 'pending_approval');
    const approved = valueOf(await client.approveTask(pending, { taskId: TASK, by: OPERATOR, reason: 'contract test' }));
    assert.deepEqual([approved.action, approved.taskId, approved.warnings], ['approve', TASK, []]);
    assert.equal(valueOf(await client.status(pending)).tasks[0]?.status, 'ready');
  });

  it('task approve left the task ready with a current approval by the operator', async () => {
    const status = valueOf(await client.status(repo));
    assert.deepEqual([status.tasks[0]?.status, status.tasks[0]?.approval?.current, status.tasks[0]?.approval?.by], ['ready', true, 'contract-operator']);
    const raw = valueOf(await client.run(repo, ['status']));
    assert.ok(isRecord(raw));
  });

  it('RUN_NOT_FOUND for a run that does not exist, in task apply and task verify', async () => {
    assert.equal(cliCodeOf(await client.applyRun(repo, { taskId: TASK, runId: RUN_MISSING, by: OPERATOR })), 'RUN_NOT_FOUND');
    assert.equal(cliCodeOf(await client.verifyRun(repo, { taskId: TASK, runId: RUN_MISSING })), 'RUN_NOT_FOUND');
  });

  /** True, after skipping the test, where the host check runner (bubblewrap) is missing: `task verify` cannot run there. */
  function skipWithoutRunner(result: Result<unknown>, t: TestContext): boolean {
    const missing = !result.ok && result.error.cli?.code === 'CHECK_RUNNER_UNAVAILABLE';
    if (missing) {
      t.skip('the host check runner (bubblewrap) is not available: task verify cannot run here');
    }
    return missing;
  }

  it('task verify records a passed result of the candidate checks', async (t) => {
    const passed = await client.verifyRun(repo, { taskId: TASK, runId: RUN_PASSING });
    if (skipWithoutRunner(passed, t)) {
      return;
    }
    const pass = valueOf(passed).verification;
    assert.deepEqual([pass.status, pass.runId, pass.current], ['passed', RUN_PASSING, true]);
    assert.deepEqual(pass.checks.map((check) => [check.id, check.outcome, check.exitCode]), [['unit', 'passed', 0]]);
  });

  it('VERIFY_CHECKS_FAILED: a failing check is a result the daemon reads, and status lists both verifications', async (t) => {
    const failed = await client.verifyRun(repo, { taskId: TASK, runId: RUN_FAILING });
    if (skipWithoutRunner(failed, t)) {
      return;
    }
    const verification = valueOf(failed).verification;
    assert.deepEqual([verification.status, verification.checks[0]?.outcome, verification.checks[0]?.exitCode], ['failed', 'failed', 1]);
    assert.equal(cliCodeOf(await client.run(repo, ['task', 'verify', `--id=${TASK}`, `--run=${RUN_FAILING}`])), 'VERIFY_CHECKS_FAILED');
    const verifications = valueOf(await client.status(repo)).tasks[0]?.verifications ?? [];
    assert.deepEqual(verifications.map((item) => item.runId).sort(), [RUN_PASSING, RUN_FAILING]);
    assert.deepEqual(verifications.map((item) => item.current), [true, true]);
  });

  it('task apply copies the run, task review accepts it, and status shows both', async () => {
    const applied = valueOf(await client.applyRun(repo, { taskId: TASK, runId: RUN_PASSING, by: OPERATOR }));
    assert.deepEqual([applied.action, applied.taskId], ['apply', TASK]);
    const evidence = join('docs', 'brief.md');
    valueOf(await client.reviewTask(repo, { taskId: TASK, verdict: 'accepted', evidence, by: OPERATOR }));
    const task = valueOf(await client.status(repo)).tasks[0];
    assert.deepEqual([task?.status, task?.applied?.runId, task?.applied?.files], ['accepted', RUN_PASSING, 1]);
    assert.deepEqual(reviewOf(task), ['accepted', true, RUN_PASSING]);
  });

  it('feature accept is refused until the feature has an integration check (FEATURE_INTEGRATION_CONFIG)', async () => {
    assert.equal(cliCodeOf(await client.acceptFeature(repo, { feature: FEATURE, by: OPERATOR, reason: 'contract test' })), 'FEATURE_INTEGRATION_CONFIG');
  });

  it('FEATURE_NOT_ACCEPTED while a task of the feature is not accepted', async () => {
    const other = makeTaskProject();
    assert.equal(cliCodeOf(await client.acceptFeature(other, { feature: FEATURE, by: OPERATOR, reason: 'contract test' })), 'FEATURE_NOT_ACCEPTED');
    fakeRun(other, RUN_MISSING, 0);
  });
});
