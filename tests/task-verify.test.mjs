import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  addTask,
  approveTask,
  closeTask,
  controllerStatus,
  initProject,
  resolveTaskPacket,
  reviewTask,
  verifyTask,
} from '../src/controller.mjs';
import { checkRunnerAvailable } from '../src/check-runner.mjs';
import { sha256 } from '../src/fs-utils.mjs';
import { TASK_VERIFICATION_SOURCE, VERIFY_TEST_ENV } from '../src/task-verification.mjs';

process.env[VERIFY_TEST_ENV] = '1';
const exec = promisify(execFile);
const bin = join(process.cwd(), 'bin', 'tinysdd.mjs');
const canonicalTmpdir = await realpath(tmpdir());
const RUN_ONE = 'worker-2026-09-01T10-00-00-000Z-11111111';
const RUN_TWO = 'worker-2026-09-01T11-00-00-000Z-22222222';
const CHECKS = '.tinysdd/tasks/one.checks.json';

async function writeTree(directory, files) {
  await mkdir(directory, { recursive: true });
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), content);
  }
}

function snapshot(files) {
  const result = Object.create(null);
  for (const [path, value] of Object.entries(files)) {
    const parts = path.split('/');
    for (let index = 1; index < parts.length; index += 1) result[parts.slice(0, index).join('/')] ??= { kind: 'directory', sha256: null, size: null };
    const bytes = Buffer.from(value);
    result[path] = { kind: 'file', sha256: sha256(bytes), size: bytes.byteLength };
  }
  return result;
}

// A run faked on disk: result.json, the two workspaces and their snapshots.
async function fakeRun(root, runId, { taskId = 'one', after = { 'src/a.mjs': 'export const a = 1;\n' }, outcome = 'completed', scopeViolations = [], packet = true, ...extra } = {}) {
  const directory = join(root, '.tinysdd', 'runs', runId);
  await writeTree(join(directory, 'workspace-before'), {});
  await writeTree(join(directory, 'workspace-after'), after);
  await writeFile(join(directory, 'before-snapshot.json'), '{}');
  await writeFile(join(directory, 'after-snapshot.json'), JSON.stringify(snapshot(after)));
  if (packet) await writeFile(join(directory, 'packet.json'), JSON.stringify(await resolveTaskPacket(root, taskId)));
  await writeFile(join(directory, 'result.json'), JSON.stringify({
    schemaVersion: 1, runId, taskId, outcome, changedPaths: [], scopeViolations,
    fileScope: { mode: 'ordinary-create-modify', actualPaths: [], ordinaryCreateModify: true, deletions: false },
    ...extra,
  }));
  return directory;
}

const manifest = (checks = [{ id: 'unit', argv: ['node', '--test'], timeoutMs: 5000 }], dependencyMounts = []) => JSON.stringify({ schemaVersion: 1, dependencyMounts, checks });

async function project({ checks = manifest(), withChecks = true, allow = ['src/a.mjs'] } = {}) {
  const root = await mkdtemp(join(canonicalTmpdir, 'tinysdd-verify-'));
  await mkdir(join(root, 'docs'), { recursive: true });
  await writeFile(join(root, 'docs', 'brief.md'), '# Brief\n');
  await initProject(root);
  await mkdir(join(root, '.tinysdd', 'tasks'), { recursive: true });
  if (withChecks) await writeFile(join(root, CHECKS), checks);
  await addTask(root, { id: 'one', brief: 'docs/brief.md', allow, ...(withChecks ? { checks: CHECKS } : {}) });
  await approveTask(root, { id: 'one', by: 'operator', reason: 'scope' });
  return root;
}

const cleanup = (root) => rm(root, { recursive: true, force: true });
const bytesOf = (root, ...path) => readFile(join(root, ...path));
const rawResult = ({ id, argv }, { exitCode = 0, timedOut = false, signal = null, text = 'ok\n' } = {}) => ({
  id, argv, exitCode, signal, timedOut, durationMs: 7,
  output: { totalBytes: Buffer.byteLength(text), storedBytes: Buffer.byteLength(text), truncated: false, tailTruncated: false, text, tail: text },
  limits: { storedOutputBytes: 1048576 },
  sandbox: { runner: 'linux-bubblewrap', network: 'loopback', bwrap: '/usr/bin/bwrap' },
});

// Reads the candidate it was given, so the tests see which bytes were checked.
function recordingRunner(decide = () => ({})) {
  const calls = [];
  const runner = async (options) => {
    const seen = {};
    for (const path of ['src/a.mjs']) seen[path] = await readFile(join(options.candidateDir, path), 'utf8').catch(() => null);
    calls.push({ options, seen });
    return rawResult(options.check, decide(options, seen));
  };
  return { runner, calls };
}

const verify = (root, runner, run = RUN_ONE) => verifyTask(root, { id: 'one', run, runner });

test('a passing verification checks the retained candidate, not the live project, and records CLI evidence', async () => {
  const root = await project();
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src', 'a.mjs'), 'live project bytes\n');
    await fakeRun(root, RUN_ONE);
    const { runner, calls } = recordingRunner();
    const result = await verify(root, runner);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].seen['src/a.mjs'], 'export const a = 1;\n');
    assert.equal(calls[0].options.check.timeoutMs, 5000);
    assert.deepEqual(calls[0].options.check.argv, ['node', '--test']);
    assert.equal(calls[0].options.loopback, true);
    assert.equal(await readFile(join(root, 'src', 'a.mjs'), 'utf8'), 'live project bytes\n');

    const { verification } = result;
    assert.equal(verification.status, 'passed');
    assert.equal(verification.source, TASK_VERIFICATION_SOURCE);
    assert.equal(verification.producedBy, 'cli');
    assert.equal(verification.acceptanceEvidence, true);
    assert.equal(verification.workerObserved, false);
    assert.equal(verification.current, true);
    assert.equal(verification.binding.checks.sha256, sha256(manifest()));
    assert.match(verification.binding.approvalDigest, /^[0-9a-f]{64}$/u);
    assert.match(verification.binding.candidate.snapshotSha256, /^[0-9a-f]{64}$/u);
    assert.match(verification.binding.candidate.identitySha256, /^[0-9a-f]{64}$/u);
    assert.equal(verification.binding.candidate.allowedFileDigests['src/a.mjs'], sha256('export const a = 1;\n'));
    const [check] = verification.checks;
    assert.equal(check.id, 'unit');
    assert.equal(check.outcome, 'passed');
    assert.equal(check.exitCode, 0);
    assert.equal(check.durationMs, 7);
    assert.equal(check.outputSha256, sha256('ok\n'));
    assert.equal(await readFile(join(root, ...check.outputPath.split('/')), 'utf8'), 'ok\n');
    assert.equal(verification.path.startsWith(`.tinysdd/runs/${RUN_ONE}/verifications/verify-`), true);
    const stored = JSON.parse(await readFile(join(root, ...verification.path.split('/')), 'utf8'));
    assert.equal(stored.acceptanceEvidence, true);
    // The worker's own result.json is untouched and still says it is not evidence.
    assert.equal(JSON.parse(await readFile(join(root, '.tinysdd', 'runs', RUN_ONE, 'result.json'), 'utf8')).workerObservedChecks, undefined);
  } finally {
    await cleanup(root);
  }
});

test('a failing, timed out or cancelled check makes the verification fail and every check still runs', async () => {
  const root = await project({ checks: manifest([{ id: 'unit', argv: ['node', '--test'] }, { id: 'lint', argv: ['node', 'lint.mjs'] }, { id: 'slow', argv: ['node', 'slow.mjs'] }]) });
  try {
    await fakeRun(root, RUN_ONE);
    const { runner, calls } = recordingRunner(({ check }) => (check.id === 'unit' ? { exitCode: 1, text: 'boom\n' } : check.id === 'slow' ? { exitCode: null, timedOut: true } : {}));
    const { verification } = await verify(root, runner);
    assert.equal(calls.length, 3);
    assert.equal(verification.status, 'failed');
    assert.deepEqual(verification.checks.map((check) => [check.id, check.outcome]), [['unit', 'failed'], ['lint', 'passed'], ['slow', 'timed_out']]);
    assert.equal(verification.checks[0].tail, 'boom\n');
    const status = (await controllerStatus(root)).tasks[0];
    assert.equal(status.verifications[0].status, 'failed');
    assert.equal(status.verifications[0].current, true);
  } finally {
    await cleanup(root);
  }
});

test('status lists the latest verification per run and nothing for a run without one', async () => {
  const root = await project();
  try {
    assert.equal(Object.hasOwn((await controllerStatus(root)).tasks[0], 'verifications'), false);
    await fakeRun(root, RUN_ONE);
    await fakeRun(root, RUN_TWO);
    await verify(root, recordingRunner().runner);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await verify(root, recordingRunner(() => ({ exitCode: 2 })).runner);
    const { verifications } = (await controllerStatus(root)).tasks[0];
    assert.equal(verifications.length, 1);
    assert.equal(verifications[0].runId, RUN_ONE);
    assert.equal(verifications[0].status, 'failed');
    assert.equal((await readdir(join(root, '.tinysdd', 'runs', RUN_ONE, 'verifications'))).length, 2);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await verify(root, recordingRunner().runner, RUN_TWO);
    const both = (await controllerStatus(root)).tasks[0].verifications;
    assert.deepEqual(both.map((item) => [item.runId, item.status]), [[RUN_ONE, 'failed'], [RUN_TWO, 'passed']]);
    assert.deepEqual(Object.keys(both[1].checks[0]).sort(), ['durationMs', 'exitCode', 'id', 'outcome', 'tail', 'timedOut', 'truncated']);
  } finally {
    await cleanup(root);
  }
});

test('a verification goes stale when the candidate, the checks or the approval change', async () => {
  const root = await project();
  try {
    const directory = await fakeRun(root, RUN_ONE);
    await verify(root, recordingRunner().runner);
    const current = async () => (await controllerStatus(root)).tasks[0].verifications[0];
    assert.equal((await current()).current, true);

    await writeFile(join(directory, 'workspace-after', 'src', 'a.mjs'), 'export const a = 2;\n');
    assert.deepEqual(await current().then(({ current: fresh, staleReasons }) => ({ fresh, staleReasons })), { fresh: false, staleReasons: ['candidate'] });
    await writeFile(join(directory, 'workspace-after', 'src', 'a.mjs'), 'export const a = 1;\n');
    assert.equal((await current()).current, true);

    await approveTask(root, { id: 'one', by: 'someone else', reason: 'approved again' });
    assert.deepEqual((await current()).staleReasons, ['approval']);
  } finally {
    await cleanup(root);
  }
});

test('changing the checks manifest makes the verification stale', async () => {
  const root = await project();
  try {
    await fakeRun(root, RUN_ONE);
    await verify(root, recordingRunner().runner);
    await writeFile(join(root, CHECKS), manifest([{ id: 'unit', argv: ['node', '--test', 'x'], timeoutMs: 5000 }]));
    const [item] = (await controllerStatus(root)).tasks[0].verifications;
    assert.equal(item.current, false);
    assert.deepEqual(item.staleReasons, ['approval', 'checks']);
  } finally {
    await cleanup(root);
  }
});

test('status does not hash the candidate of a verification whose approval is already stale', async () => {
  const root = await project();
  try {
    const directory = await fakeRun(root, RUN_ONE);
    await verify(root, recordingRunner().runner);
    await approveTask(root, { id: 'one', by: 'someone else', reason: 'approved again' });
    await rm(join(directory, 'workspace-after'), { recursive: true, force: true });
    const [item] = (await controllerStatus(root)).tasks[0].verifications;
    assert.equal(item.current, false);
    assert.deepEqual(item.staleReasons, ['approval']);
  } finally {
    await cleanup(root);
  }
});

test('a closed task lists no verifications', async () => {
  const root = await project();
  try {
    await fakeRun(root, RUN_ONE);
    await verify(root, recordingRunner().runner);
    assert.equal((await controllerStatus(root)).tasks[0].verifications.length, 1);
    await closeTask(root, { id: 'one', by: 'operator', reason: 'gone' });
    assert.equal(Object.hasOwn((await controllerStatus(root)).tasks[0], 'verifications'), false);
  } finally {
    await cleanup(root);
  }
});

test('verification never applies, reviews or accepts and leaves controller state and the project alone', async () => {
  const root = await project();
  try {
    await fakeRun(root, RUN_ONE);
    const stateBefore = await bytesOf(root, '.tinysdd', 'runs', 'controller.json');
    await verify(root, recordingRunner().runner);
    assert.deepEqual(await bytesOf(root, '.tinysdd', 'runs', 'controller.json'), stateBefore);
    await assert.rejects(readFile(join(root, 'src', 'a.mjs')), { code: 'ENOENT' });
    assert.equal((await controllerStatus(root)).tasks[0].status, 'ready');
  } finally {
    await cleanup(root);
  }
});

test('dependency mounts come from the project and are left out of the candidate', async () => {
  const root = await project({ checks: manifest([{ id: 'unit', argv: ['node_modules/.bin/vitest', 'run'] }], ['node_modules']) });
  try {
    await mkdir(join(root, 'node_modules', '.bin'), { recursive: true });
    await writeFile(join(root, 'node_modules', '.bin', 'vitest'), '#!/bin/sh\n');
    await fakeRun(root, RUN_ONE, { after: { 'src/a.mjs': 'export const a = 1;\n', 'node_modules/stray/index.js': 'x\n' } });
    const { runner, calls } = recordingRunner();
    const { verification } = await verify(root, runner);
    assert.deepEqual(calls[0].options.dependencyMounts, [{ source: join(root, 'node_modules'), target: 'node_modules' }]);
    assert.equal(await readdir(calls[0].options.candidateDir).catch(() => 'removed'), 'removed');
    assert.equal(verification.binding.dependencies.mounts[0].target, 'node_modules');
  } finally {
    await cleanup(root);
  }
});

async function assertRefused(root, runner, code, options = {}) {
  const calls = [];
  const counting = async (input) => { calls.push(input); return runner(input); };
  await assert.rejects(verifyTask(root, { id: 'one', run: RUN_ONE, ...options, runner: counting }), (error) => {
    assert.equal(error.code, code);
    assert.match(error.message, /\S+ \S+ \S+/u);
    return true;
  });
  assert.equal(calls.length, 0, `${code} must refuse before any check runs`);
  await assert.rejects(readdir(join(root, '.tinysdd', 'runs', RUN_ONE, 'verifications')), { code: 'ENOENT' });
}

test('refusals: unknown task, unknown run, malformed run id and a run of another task', async () => {
  const root = await project();
  try {
    const { runner } = recordingRunner();
    await assert.rejects(verifyTask(root, { id: 'nope', run: RUN_ONE, runner }), { code: 'TASK_NOT_FOUND' });
    await assert.rejects(verifyTask(root, { id: 'one', run: RUN_ONE, runner }), { code: 'RUN_NOT_FOUND' });
    await assert.rejects(verifyTask(root, { id: 'one', run: '../escape', runner }), { code: 'INVALID_RUN_ID' });
    await fakeRun(root, RUN_ONE, { taskId: 'other', packet: false });
    await assertRefused(root, runner, 'RUN_TASK_MISMATCH');
  } finally {
    await cleanup(root);
  }
});

test('refusals: a run that is not completed, a replay or a run with scope violations', async () => {
  const root = await project();
  try {
    const { runner } = recordingRunner();
    await fakeRun(root, RUN_ONE, { outcome: 'failed' });
    await assertRefused(root, runner, 'RUN_INCOMPLETE');
    await rm(join(root, '.tinysdd', 'runs', RUN_ONE), { recursive: true });
    await fakeRun(root, RUN_ONE, { baselineRun: { id: RUN_TWO } });
    await assertRefused(root, runner, 'RUN_IS_REPLAY');
    await rm(join(root, '.tinysdd', 'runs', RUN_ONE), { recursive: true });
    await fakeRun(root, RUN_ONE, { scopeViolations: [{ path: 'x' }] });
    await assertRefused(root, runner, 'RUN_SCOPE_VIOLATION');
  } finally {
    await cleanup(root);
  }
});

test('refusals: an approval that is not current, a run from an older approval and a retired task', async () => {
  const root = await project();
  try {
    const { runner } = recordingRunner();
    await fakeRun(root, RUN_ONE);
    await approveTask(root, { id: 'one', by: 'operator', reason: 'again' });
    await assertRefused(root, runner, 'RUN_APPROVAL_MISMATCH');
    await writeFile(join(root, 'docs', 'brief.md'), '# Brief, changed\n');
    await assertRefused(root, runner, 'VERIFY_APPROVAL_NOT_CURRENT');
    await writeFile(join(root, 'docs', 'brief.md'), '# Brief\n');
    await closeTask(root, { id: 'one', by: 'operator', reason: 'gone' });
    await assertRefused(root, runner, 'TASK_CLOSED');
  } finally {
    await cleanup(root);
  }
});

test('refusal: a task without checks', async () => {
  const root = await project({ withChecks: false });
  try {
    await fakeRun(root, RUN_ONE);
    await assertRefused(root, recordingRunner().runner, 'VERIFY_NO_CHECKS');
  } finally {
    await cleanup(root);
  }
});

test('refusal: a candidate that no longer matches its recorded digests, or is gone', async () => {
  const root = await project();
  try {
    const directory = await fakeRun(root, RUN_ONE);
    await writeFile(join(directory, 'workspace-after', 'src', 'a.mjs'), 'tampered\n');
    await assertRefused(root, recordingRunner().runner, 'VERIFY_CANDIDATE_MISMATCH');
    await writeFile(join(directory, 'workspace-after', 'src', 'a.mjs'), 'export const a = 1;\n');
    await writeFile(join(directory, 'workspace-after', 'src', 'extra.mjs'), 'new\n');
    await assertRefused(root, recordingRunner().runner, 'VERIFY_CANDIDATE_MISMATCH');
    await rm(join(directory, 'workspace-after'), { recursive: true });
    await assertRefused(root, recordingRunner().runner, 'VERIFY_CANDIDATE_MISMATCH');
  } finally {
    await cleanup(root);
  }
});

test('refusal: a candidate or the checks that change while the checks run record nothing', async () => {
  const root = await project();
  try {
    const directory = await fakeRun(root, RUN_ONE);
    const mutate = async (options) => {
      await writeFile(join(directory, 'workspace-after', 'src', 'a.mjs'), 'changed during the run\n');
      return rawResult(options.check);
    };
    await assert.rejects(verifyTask(root, { id: 'one', run: RUN_ONE, runner: mutate }), { code: 'VERIFY_CHANGED_DURING_RUN' });
    await assert.rejects(readdir(join(root, '.tinysdd', 'runs', RUN_ONE, 'verifications')), { code: 'ENOENT' });
    await writeFile(join(directory, 'workspace-after', 'src', 'a.mjs'), 'export const a = 1;\n');
    const edit = async (options) => {
      await writeFile(join(root, CHECKS), manifest([{ id: 'unit', argv: ['node', 'other.mjs'] }]));
      return rawResult(options.check);
    };
    await assert.rejects(verifyTask(root, { id: 'one', run: RUN_ONE, runner: edit }), { code: 'VERIFY_CHANGED_DURING_RUN' });
    await assert.rejects(readdir(join(root, '.tinysdd', 'runs', RUN_ONE, 'verifications')), { code: 'ENOENT' });
  } finally {
    await cleanup(root);
  }
});

test('refusal: a task closed while the checks run records nothing', async () => {
  const root = await project();
  try {
    await fakeRun(root, RUN_ONE);
    const closeDuringRun = async (options) => {
      await closeTask(root, { id: 'one', by: 'operator', reason: 'closed during the run' });
      return rawResult(options.check);
    };
    await assert.rejects(verify(root, closeDuringRun), { code: 'VERIFY_CHANGED_DURING_RUN' });
    await assert.rejects(readdir(join(root, '.tinysdd', 'runs', RUN_ONE, 'verifications')), { code: 'ENOENT' });
  } finally {
    await cleanup(root);
  }
});

test('a runner error is propagated and records nothing', async () => {
  const root = await project();
  try {
    await fakeRun(root, RUN_ONE);
    const broken = async () => { throw Object.assign(new Error('sandbox gone'), { code: 'CHECK_RUNNER_UNAVAILABLE' }); };
    await assert.rejects(verifyTask(root, { id: 'one', run: RUN_ONE, runner: broken }), { code: 'CHECK_RUNNER_UNAVAILABLE' });
    await assert.rejects(readdir(join(root, '.tinysdd', 'runs', RUN_ONE, 'verifications')), { code: 'ENOENT' });
    assert.equal((await controllerStatus(root)).tasks[0].verifications, undefined);
  } finally {
    await cleanup(root);
  }
});

test('a runner other than the host check runner is refused outside the test environment', async () => {
  const root = await project();
  try {
    await fakeRun(root, RUN_ONE);
    delete process.env[VERIFY_TEST_ENV];
    try {
      await assert.rejects(verifyTask(root, { id: 'one', run: RUN_ONE, runner: recordingRunner().runner }), { code: 'VERIFY_RUNNER_INVALID' });
    } finally {
      process.env[VERIFY_TEST_ENV] = '1';
    }
  } finally {
    await cleanup(root);
  }
});

test('an unreadable or foreign record is skipped by status and never counts as a pass', async () => {
  const root = await project();
  try {
    await fakeRun(root, RUN_ONE);
    const { verification } = await verify(root, recordingRunner(() => ({ exitCode: 1 })).runner);
    const stored = JSON.parse(await readFile(join(root, ...verification.path.split('/')), 'utf8'));
    await writeFile(join(root, ...verification.path.split('/')), JSON.stringify({ ...stored, status: 'passed' }));
    assert.equal((await controllerStatus(root)).tasks[0].verifications, undefined);
    await writeFile(join(root, ...verification.path.split('/')), JSON.stringify({ ...stored, workerObserved: true }));
    assert.equal((await controllerStatus(root)).tasks[0].verifications, undefined);
  } finally {
    await cleanup(root);
  }
});

test('a task accepted before verification existed keeps its status shape', async () => {
  const root = await project();
  try {
    await mkdir(join(root, '.tinysdd', 'reviews'), { recursive: true });
    await writeFile(join(root, '.tinysdd', 'reviews', 'evidence.md'), 'evidence\n');
    await reviewTask(root, { id: 'one', verdict: 'accepted', evidence: '.tinysdd/reviews/evidence.md', by: 'reviewer' });
    const [task] = (await controllerStatus(root)).tasks;
    assert.equal(task.status, 'accepted');
    assert.equal(Object.hasOwn(task, 'verifications'), false);
  } finally {
    await cleanup(root);
  }
});

test('CLI task verify: help, usage errors and refusals use the JSON envelope', async () => {
  const root = await project();
  try {
    const help = await exec(process.execPath, [bin, 'task', 'verify', '--help']);
    assert.match(help.stdout, /task verify --id ID --run RUN_ID/u);
    await assert.rejects(exec(process.execPath, [bin, '--project', root, 'task', 'verify', '--id', 'one']), (error) => {
      assert.match(error.stderr, /--run/u);
      return true;
    });
    await assert.rejects(exec(process.execPath, [bin, '--json', '--project', root, 'task', 'verify', '--id', 'one', '--run', RUN_ONE]), (error) => {
      assert.equal(error.code, 1);
      const envelope = JSON.parse(error.stdout);
      assert.equal(envelope.ok, false);
      assert.equal(envelope.error.code, 'RUN_NOT_FOUND');
      return true;
    });
  } finally {
    await cleanup(root);
  }
});

// The host check runner needs bubblewrap (Linux) or Seatbelt (macOS); this one
// test runs it for real and skips where it is not available.
const runnerAvailable = checkRunnerAvailable().available;

test('CLI task verify runs the checks in the host check runner and exits 1 on a failing check', { skip: !runnerAvailable && 'host check runner unavailable' }, async () => {
  const checks = manifest([{ id: 'reads-candidate', argv: ['node', 'src/check.mjs'], timeoutMs: 20000 }]);
  const root = await project({ checks, allow: ['src/check.mjs'] });
  try {
    const script = (code) => `process.exit(${code});\n`;
    const directory = await fakeRun(root, RUN_ONE, { after: { 'src/check.mjs': script(0) } });
    const passed = await exec(process.execPath, [bin, '--json', '--project', root, 'task', 'verify', '--id', 'one', '--run', RUN_ONE]);
    const envelope = JSON.parse(passed.stdout);
    assert.equal(envelope.ok, true);
    assert.equal(envelope.data.verification.status, 'passed');
    assert.equal(envelope.data.verification.checks[0].outcome, 'passed');
    await rm(directory, { recursive: true });
    await fakeRun(root, RUN_TWO, { after: { 'src/check.mjs': script(3) } });
    await assert.rejects(exec(process.execPath, [bin, '--json', '--project', root, 'task', 'verify', '--id', 'one', '--run', RUN_TWO]), (error) => {
      assert.equal(error.code, 1);
      const failed = JSON.parse(error.stdout);
      assert.equal(failed.ok, false);
      assert.equal(failed.error.code, 'VERIFY_CHECKS_FAILED');
      assert.equal(failed.data.verification.checks[0].exitCode, 3);
      return true;
    });
  } finally {
    await cleanup(root);
  }
});

test('CLI task verify reports a missing check runner with its own code', { skip: runnerAvailable && 'host check runner is available here' }, async () => {
  const root = await project();
  try {
    await fakeRun(root, RUN_ONE);
    await assert.rejects(exec(process.execPath, [bin, '--json', '--project', root, 'task', 'verify', '--id', 'one', '--run', RUN_ONE]), (error) => {
      assert.equal(JSON.parse(error.stdout).error.code, 'CHECK_RUNNER_UNAVAILABLE');
      return true;
    });
  } finally {
    await cleanup(root);
  }
});
