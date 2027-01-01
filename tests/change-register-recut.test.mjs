import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { applyTask, approveTask, assertPlanGraph, closeTask, controllerStatus, initProject, planRegistrationDiff, updateTask } from '../src/controller.mjs';
import { accept, EVIDENCE, fakeRun, nextRun, rawState, taskOf, writeFiles } from './helpers/acceptance-run.mjs';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../bin/tinysdd.mjs', import.meta.url));
const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const FIXTURE = join(REPO, 'examples', 'artifact-format');
const CANONICAL_TMP = await realpath(tmpdir());
const ID = 'broker-recut';
const CHANGE_DIR = `changes/${ID}`;
const ZERO = '0'.repeat(64);

async function rewritePaths(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await rewritePaths(path);
    else {
      const text = await readFile(path, 'utf8');
      if (text.includes('examples/artifact-format/')) await writeFile(path, text.replaceAll('examples/artifact-format/', ''));
    }
  }
}

const readJson = async (root, path) => JSON.parse(await readFile(join(root, path), 'utf8'));
const writeJson = (root, path, value) => writeFile(join(root, path), `${JSON.stringify(value, null, 2)}\n`);

// The fixture's broker change with five slices: s1 and s2 independent, s3 independent,
// s4 after s1 and s3, and the fifth slice (the fixture's s5a) after s4. s3 holds two
// implementation files; the re-cut moves the second one into a new slice, s3b.
async function scenarioProject() {
  const root = await mkdtemp(join(CANONICAL_TMP, 'tinysdd-register-recut-'));
  await cp(FIXTURE, root, { recursive: true });
  await rewritePaths(root);
  await rm(join(root, CHANGE_DIR, 'slices', 's5b'), { recursive: true, force: true });
  await writeFiles(root, { 'src/s3-queue.mjs': 'export const queued = [];\n' });
  const change = await readJson(root, `${CHANGE_DIR}/change.json`);
  change.slices = change.slices.filter((path) => !path.includes('/s5b/'));
  change.integration[0].requirementIds = change.integration[0].requirementIds.filter((id) => id !== 'broker-s5b-async');
  await writeJson(root, `${CHANGE_DIR}/change.json`, change);
  const s3 = await readJson(root, `${CHANGE_DIR}/slices/s3/slice.json`);
  s3.implementationFiles = ['src/s3-backend.mjs', 'src/s3-queue.mjs'];
  await writeJson(root, `${CHANGE_DIR}/slices/s3/slice.json`, s3);
  const s4 = await readJson(root, `${CHANGE_DIR}/slices/s4/slice.json`);
  s4.dependsOn = ['broker-s1', 'broker-s3'];
  await writeJson(root, `${CHANGE_DIR}/slices/s4/slice.json`, s4);
  const s5 = await readJson(root, `${CHANGE_DIR}/slices/s5a/slice.json`);
  s5.dependsOn = ['broker-s4'];
  await writeJson(root, `${CHANGE_DIR}/slices/s5a/slice.json`, s5);
  await initProject(root);
  await mkdir(join(root, '.tinysdd', 'reviews'), { recursive: true });
  await writeFile(join(root, EVIDENCE), 'observed evidence\n');
  return root;
}

// The re-cut: s3 keeps the backend and gets a smaller brief; s3b takes the queue file;
// s4 and s5 also wait for s3b.
async function recut(root) {
  const s3 = await readJson(root, `${CHANGE_DIR}/slices/s3/slice.json`);
  s3.implementationFiles = ['src/s3-backend.mjs'];
  await writeJson(root, `${CHANGE_DIR}/slices/s3/slice.json`, s3);
  const brief = await readFile(join(root, `${CHANGE_DIR}/slices/s3/brief.md`), 'utf8');
  await writeFile(join(root, `${CHANGE_DIR}/slices/s3/brief.md`), brief.replace('Implement an isolated in-memory backend.', 'Implement the isolated in-memory backend only, not the queue.'));
  const dir = `${CHANGE_DIR}/slices/s3b`;
  await mkdir(join(root, dir), { recursive: true });
  await writeFiles(root, {
    [`${dir}/brief.md`]: brief
      .replace('# Broker S3 backend', '# Broker S3b queue')
      .replace('Implement an isolated in-memory backend.', 'Implement the queue in its own file.')
      .replaceAll('s3-backend.test.mjs', 's3b-queue.test.mjs')
      .replace('"id":"s3-backend"', '"id":"s3b-queue"'),
    [`${dir}/context.json`]: await readFile(join(root, `${CHANGE_DIR}/slices/s3/context.json`), 'utf8'),
    [`${dir}/checks.json`]: JSON.stringify({ schemaVersion: 1, dependencyMounts: [], checks: [{ id: 's3b-check', argv: ['node', 'tests/s3b-queue.test.mjs'], timeoutMs: 120000, criteria: ['C1'] }] }),
    'tests/s3b-queue.test.mjs': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { queued } from '../src/s3-queue.mjs';\n\ntest('S3b queue starts empty', () => {\n  assert.deepEqual(queued, []);\n});\n",
  });
  await writeJson(root, `${dir}/slice.json`, {
    ...s3,
    id: 'broker-s3b',
    brief: `${dir}/brief.md`,
    context: `${dir}/context.json`,
    checks: `${dir}/checks.json`,
    implementationFiles: ['src/s3-queue.mjs'],
    sliceTests: ['tests/s3b-queue.test.mjs'],
    dependsOn: [],
    testReview: { ...s3.testReview, criteria: [{ ...s3.testReview.criteria[0], id: 's3b-queue', testPaths: ['tests/s3b-queue.test.mjs'] }] },
  });
  const change = await readJson(root, `${CHANGE_DIR}/change.json`);
  change.slices.push(`${dir}/slice.json`);
  await writeJson(root, `${CHANGE_DIR}/change.json`, change);
  const s4 = await readJson(root, `${CHANGE_DIR}/slices/s4/slice.json`);
  s4.dependsOn = ['broker-s1', 'broker-s3', 'broker-s3b'];
  await writeJson(root, `${CHANGE_DIR}/slices/s4/slice.json`, s4);
  const s5 = await readJson(root, `${CHANGE_DIR}/slices/s5a/slice.json`);
  s5.dependsOn = ['broker-s4', 'broker-s3b'];
  await writeJson(root, `${CHANGE_DIR}/slices/s5a/slice.json`, s5);
}

async function invoke(root, ...args) {
  try {
    const result = await exec(process.execPath, [cli, '--json', '--project', root, ...args], { env: { ...process.env, TYPESAFE_API_KEY: 'stub' } });
    return { status: 0, ...result };
  } catch (error) {
    return { status: error.code, stdout: error.stdout, stderr: error.stderr };
  }
}

async function ok(root, ...args) {
  const result = await invoke(root, ...args);
  const lines = result.stdout.trim().split('\n');
  assert.equal(lines.length, 1, result.stdout + result.stderr);
  const parsed = JSON.parse(lines[0]);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.equal(result.status, 0);
  return parsed.data;
}

async function refused(root, code, ...args) {
  const result = await invoke(root, ...args);
  assert.equal(result.status, 1, result.stdout);
  const parsed = JSON.parse(result.stdout.trim().split('\n')[0]);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.error.code, code, JSON.stringify(parsed.error));
  return parsed.error;
}

const changeStatus = (root) => ok(root, 'change', 'status', '--id', ID);
const register = (root, ...args) => ok(root, 'change', 'register', '--id', ID, ...args);
const updateArgs = (digest) => ['--update', '--by', 'operator', '--reason', 'split s3', '--digest', digest];

async function approveDoc(root, doc) {
  return ok(root, 'change', 'approve', '--id', ID, '--doc', doc, '--by', 'operator', '--digest', (await changeStatus(root)).documents[doc].digest);
}

// Every file the registration can write, and the state, as bytes.
async function snapshot(root) {
  const files = {};
  const tasks = join(root, '.tinysdd', 'tasks');
  for (const name of await readdir(tasks).catch(() => [])) files[`.tinysdd/tasks/${name}`] = await readFile(join(tasks, name), 'utf8').catch(() => 'DIRECTORY');
  files['.tinysdd/runs/controller.json'] = await readFile(join(root, '.tinysdd', 'runs', 'controller.json'), 'utf8');
  return files;
}

async function stateOf(root, id) {
  return JSON.parse(await readFile(join(root, '.tinysdd', 'runs', 'controller.json'), 'utf8')).tasks[id];
}

// Approve the brief, design and slices of the change, and register its five slices.
async function registeredScenario() {
  const root = await scenarioProject();
  for (const doc of ['brief', 'design', 'slices']) await approveDoc(root, doc);
  await ok(root, 'change', 'register', '--id', ID);
  return root;
}

// s1 and s2 accepted, s3 approved and open, s4 and s5 pending.
async function acceptedAndOpen(root) {
  await accept(root, 'broker-s1');
  await accept(root, 'broker-s2');
  await approveTask(root, { id: 'broker-s3', by: 'operator', reason: 'scope' });
}

test('change register --update: the s3 split renews open tasks after one confirmation', async () => {
  const root = await registeredScenario();
  try {
    await acceptedAndOpen(root);
    await recut(root);
    await approveDoc(root, 'slices');

    // Without --update: s3b is registered as before; the other tasks are listed, not changed.
    const before = await snapshot(root);
    const listed = await register(root);
    assert.deepEqual(listed.registered, ['broker-s3b']);
    assert.deepEqual(listed.alreadyRegistered, ['broker-s1', 'broker-s2', 'broker-s3', 'broker-s4', 'broker-s5a']);
    assert.deepEqual(listed.differences.map((item) => item.id), ['broker-s3', 'broker-s4', 'broker-s5a']);
    // protect lists the preparation files that exist, so a preparation change shows there too.
    assert.deepEqual(listed.differences.find((item) => item.id === 'broker-s3').fields, ['brief', 'allow', 'protect', 'preparation']);
    assert.deepEqual(listed.differences.find((item) => item.id === 'broker-s4').fields, ['protect', 'preparation', 'dependsOn']);
    assert.match(listed.digest, /^[0-9a-f]{64}$/u);
    assert.equal((await stateOf(root, 'broker-s3')).allow.length, 3);
    const afterList = await snapshot(root);
    assert.equal(afterList['.tinysdd/tasks/broker-s3.md'], before['.tinysdd/tasks/broker-s3.md']);
    assert.equal(afterList['.tinysdd/tasks/broker-s4.md'], before['.tinysdd/tasks/broker-s4.md']);

    // change status names the next step with the same digest.
    const view = await changeStatus(root);
    assert.equal(view.next, 'register');
    assert.deepEqual((await ok(root, 'status')).planChanges.map((item) => item.feature), [ID]);
    await refused(root, 'INVALID_ARGUMENT', 'change', 'register', '--id', ID, '--by', 'operator');
    assert.deepEqual(view.registration.differences.open, ['broker-s3', 'broker-s4', 'broker-s5a']);
    assert.equal(view.registration.differences.digest, listed.digest);

    // A wrong digest writes nothing.
    const refusedDigest = await refused(root, 'CHANGE_REGISTER_DIGEST_MISMATCH', 'change', 'register', '--id', ID, ...updateArgs(ZERO));
    assert.equal(refusedDigest.details.actual, listed.digest);
    assert.deepEqual(await snapshot(root), afterList);

    // The right digest renews the three tasks in one action.
    const done = await register(root, ...updateArgs(view.registration.differences.digest));
    const confirm = await changeStatus(root);
    assert.deepEqual(confirm.confirmation.tasks.map((item) => item.id), ['broker-s1', 'broker-s2']);
    assert.deepEqual(done.updated, ['broker-s3', 'broker-s4', 'broker-s5a']);
    assert.deepEqual(done.registered, []);
    assert.deepEqual(done.differences, []);
    // The steps after the update: confirm the accepted slices that wait, then approve dependencies first.
    // broker-s3b was registered by the run without --update and still needs its approval.
    assert.deepEqual(done.approvalOrder, ['broker-s3', 'broker-s3b', 'broker-s4', 'broker-s5a']);
    assert.deepEqual(done.confirmation.tasks, ['broker-s1', 'broker-s2']);
    assert.equal(done.confirmation.digest, confirm.confirmation.digest);
    // Every renewed task is bound to the whole new file list, so none stays on the old one.
    const plan = (await planFixture(root)).plan;
    for (const id of done.updated) {
      const planned = plan.find((item) => item.id === id).preparation.map((entry) => entry.path).sort();
      assert.deepEqual((await stateOf(root, id)).preparation.map((entry) => entry.path).sort(), planned, id);
    }

    const status = await controllerStatus(root);
    const byId = Object.fromEntries(status.tasks.map((task) => [task.id, task]));
    // The slices document is shared by the accepted slices: they wait for change confirm, as before the re-cut.
    assert.equal(byId['broker-s1'].status, 'stale');
    assert.equal(byId['broker-s2'].status, 'stale');
    assert.equal(byId['broker-s1'].staleAcceptance.confirmable, true);
    assert.equal(byId['broker-s3'].status, 'pending_approval', 'the approval of s3 is removed');
    assert.equal(byId['broker-s4'].status, 'blocked');
    assert.deepEqual(byId['broker-s4'].dependsOn, ['broker-s1', 'broker-s3', 'broker-s3b']);
    assert.deepEqual(byId['broker-s5a'].dependsOn, ['broker-s3b', 'broker-s4']);
    assert.equal((await stateOf(root, 'broker-s3')).revisions.length, 1);
    assert.deepEqual((await stateOf(root, 'broker-s3')).allow, ['src/s3-backend.mjs', 'tests/s3-backend.test.mjs']);

    await ok(root, 'change', 'confirm', '--id', ID, '--by', 'operator', '--digest', confirm.confirmation.digest);
    assert.equal((await taskOf(root, 'broker-s1')).status, 'accepted');
    assert.equal((await taskOf(root, 'broker-s2')).status, 'accepted');

    // s4 cannot start before s3b is accepted: s1 and s3 are accepted, s3b is not.
    await accept(root, 'broker-s3');
    const blocked = await refused(root, 'PREREQUISITES_NOT_ACCEPTED', 'task', 'approve', '--id', 'broker-s4', '--by', 'operator', '--reason', 'scope');
    assert.match(blocked.message, /broker-s3b/u);

    // Once s3b is accepted, s4 can be approved.
    await accept(root, 'broker-s3b');
    await accept(root, 'broker-s4');
    assert.equal((await taskOf(root, 'broker-s4')).status, 'accepted');
    assert.equal((await taskOf(root, 'broker-s1')).status, 'accepted');
    assert.equal((await taskOf(root, 'broker-s2')).status, 'accepted');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('change register --update: an accepted task that differs is named, not renewed; changed bytes of a file of the change are not a difference', async () => {
  const root = await registeredScenario();
  try {
    await acceptedAndOpen(root);
    const brief = join(root, CHANGE_DIR, 'slices', 's1', 'brief.md');
    await writeFile(brief, `${await readFile(brief, 'utf8')}\nA note added after acceptance.\n`);
    await approveDoc(root, 'slices');
    const listed = await register(root);
    const named = listed.differences.find((item) => item.id === 'broker-s1');
    assert.equal(named.status, 'accepted');
    assert.deepEqual(named.fields, ['brief']);
    // broker-s4 still waits for broker-s1, so task supersede would be refused and is not named.
    assert.equal(named.command, undefined);
    assert.match(named.message, /cannot be superseded while broker-s4 wait/u);
    // The file list of the change did not change, only the bytes of one file: broker-s3 is not listed.
    // Its approval binds the old bytes, so it is stale until task approve binds the new ones.
    assert.deepEqual(listed.differences.map((item) => item.id), ['broker-s1']);
    assert.equal((await taskOf(root, 'broker-s3')).status, 'stale_approval');
    const before = await snapshot(root);
    const done = await register(root, ...updateArgs(listed.digest));
    assert.deepEqual(done.updated, []);
    assert.deepEqual(done.stillDiffering.map((item) => [item.id, item.status]), [['broker-s1', 'accepted']]);
    // s3 is stale (its bytes changed) and not renewed; s4 and s5a were never approved: all three need an approval, dependencies first.
    assert.deepEqual(done.approvalOrder, ['broker-s3', 'broker-s4', 'broker-s5a']);
    const after = await snapshot(root);
    assert.equal(after['.tinysdd/tasks/broker-s1.md'], before['.tinysdd/tasks/broker-s1.md']);
    assert.equal((await stateOf(root, 'broker-s1')).review.verdict, 'accepted');
    await approveTask(root, { id: 'broker-s3', by: 'operator', reason: 'new bytes' });
    assert.equal((await taskOf(root, 'broker-s3')).status, 'ready');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('change register --update writes nothing when a planned slice is closed, and names it', async () => {
  const root = await registeredScenario();
  try {
    await acceptedAndOpen(root);
    await closeTask(root, { id: 'broker-s5a', by: 'operator', reason: 'dropped' });
    await recut(root);
    await approveDoc(root, 'slices');
    const listed = await register(root);
    assert.ok(listed.differences.some((item) => item.id === 'broker-s5a' && item.status === 'closed'));
    assert.match(listed.differences.find((item) => item.id === 'broker-s5a').message, /needs a new id/u);
    assert.deepEqual(listed.alreadyRegistered.includes('broker-s5a'), true);
    const before = await snapshot(root);
    const refusedClosed = await refused(root, 'CHANGE_TASK_CLOSED', 'change', 'register', '--id', ID, ...updateArgs(listed.digest));
    assert.equal(refusedClosed.details.taskId, 'broker-s5a');
    assert.deepEqual(await snapshot(root), before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('change register --update: an active launch of a differing task refuses the update, and nothing is written', async () => {
  const root = await registeredScenario();
  try {
    await acceptedAndOpen(root);
    await recut(root);
    await approveDoc(root, 'slices');
    await writeFiles(root, {
      '.tinysdd/launches/worker-2027-01-01T00-00-00-000Z-00000001/request.json': JSON.stringify({ schemaVersion: 1, id: 'worker-2027-01-01T00-00-00-000Z-00000001', taskId: 'broker-s3', worker: 'fake', status: 'starting', requestedAt: new Date().toISOString(), pid: 0 }),
    });
    const listed = await register(root);
    const active = listed.differences.find((item) => item.status === 'active');
    assert.equal(active.id, 'broker-s3');
    assert.match(active.command, /worker stop --id worker-2027-01-01T00-00-00-000Z-00000001/u);
    const before = await snapshot(root);
    const error = await refused(root, 'WORKER_LAUNCH_RUNNING', 'change', 'register', '--id', ID, ...updateArgs(listed.digest));
    assert.match(error.message, /worker stop --id/u);
    assert.deepEqual(await snapshot(root), before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('change register --update keeps the worker the operator chose when the slice names none', async () => {
  const root = await registeredScenario();
  try {
    await acceptedAndOpen(root);
    await updateTask(root, { id: 'broker-s4', by: 'operator', reason: 'pick a worker', worker: 'operator-pick' });
    await recut(root);
    await approveDoc(root, 'slices');
    const listed = await register(root);
    assert.equal(listed.differences.find((item) => item.id === 'broker-s4').fields.includes('worker'), false);
    await register(root, ...updateArgs(listed.digest));
    assert.equal((await stateOf(root, 'broker-s4')).worker, 'operator-pick');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('change register --update with no differences changes no task', async () => {
  const root = await registeredScenario();
  try {
    await acceptedAndOpen(root);
    const listed = await register(root);
    assert.deepEqual(listed.differences, []);
    assert.equal(listed.digest, null);
    assert.deepEqual(listed.updated, []);
    const tasksBefore = JSON.stringify((await readJson(root, '.tinysdd/runs/controller.json')).tasks);
    assert.equal((await taskOf(root, 'broker-s3')).status, 'ready');
    const done = await register(root, '--update', '--by', 'operator', '--reason', 'check');
    assert.deepEqual(done.updated, []);
    assert.deepEqual(done.registered, []);
    assert.equal(JSON.stringify((await readJson(root, '.tinysdd/runs/controller.json')).tasks), tasksBefore);
    assert.equal((await taskOf(root, 'broker-s3')).status, 'ready', 'a run without differences keeps the approval fresh');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('change register --update: a write that fails restores the copies written before it', async () => {
  const root = await registeredScenario();
  try {
    await acceptedAndOpen(root);
    await recut(root);
    await approveDoc(root, 'slices');
    const digest = (await changeStatus(root)).registration.differences.digest;
    // The new slice's checks copy cannot be replaced: the write fails after the brief and the context were written.
    await mkdir(join(root, '.tinysdd', 'tasks', 'broker-s3b.checks.json'));
    const before = await snapshot(root);
    const error = await refused(root, 'WRITE_FAILED', 'change', 'register', '--id', ID, ...updateArgs(digest));
    assert.ok(error.message.length > 0);
    assert.deepEqual(await snapshot(root), before);
    assert.equal(await readFile(join(root, '.tinysdd', 'tasks', 'broker-s3.md'), 'utf8'), before['.tinysdd/tasks/broker-s3.md']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('change register --update: a failing state save leaves the copies and the state as they were', async () => {
  const root = await registeredScenario();
  try {
    await acceptedAndOpen(root);
    await recut(root);
    await approveDoc(root, 'slices');
    const digest = (await changeStatus(root)).registration.differences.digest;
    const before = await snapshot(root);
    const previous = { test: process.env.TINYSDD_SLICE_TEST_REVIEW_TEST, fail: process.env.TINYSDD_SLICE_TEST_REVIEW_FAIL_CONTROLLER_SAVE };
    process.env.TINYSDD_SLICE_TEST_REVIEW_TEST = '1';
    process.env.TINYSDD_SLICE_TEST_REVIEW_FAIL_CONTROLLER_SAVE = '1';
    try {
      const { registerChange } = await import('../src/change-stages.mjs');
      await assert.rejects(registerChange(root, { id: ID, update: true, by: 'operator', reason: 'split s3', digest }), (error) => error.code === 'WRITE_FAILED');
    } finally {
      for (const [key, value] of [['TINYSDD_SLICE_TEST_REVIEW_TEST', previous.test], ['TINYSDD_SLICE_TEST_REVIEW_FAIL_CONTROLLER_SAVE', previous.fail]]) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    assert.deepEqual(await snapshot(root), before);
    assert.equal(await readFile(join(root, '.tinysdd', 'tasks', 'broker-s3b.md'), 'utf8').catch(() => 'absent'), 'absent');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('change register --update: a partly written update is repaired by running it again', async () => {
  const root = await registeredScenario();
  try {
    await acceptedAndOpen(root);
    await recut(root);
    await approveDoc(root, 'slices');
    // A crash after the first copy was written, before the state was saved.
    const text = await readFile(join(root, CHANGE_DIR, 'slices', 's3', 'brief.md'), 'utf8');
    await writeFile(join(root, '.tinysdd', 'tasks', 'broker-s3.md'), text);
    // The approval of s3 binds the old brief bytes, so it is stale: it cannot be used in the meantime.
    assert.equal((await taskOf(root, 'broker-s3')).status, 'stale_approval');
    const listed = await register(root);
    assert.ok(listed.differences.some((item) => item.id === 'broker-s3' && item.fields.includes('allow')));
    const done = await register(root, ...updateArgs(listed.digest));
    assert.ok(done.updated.includes('broker-s3'));
    assert.deepEqual((await stateOf(root, 'broker-s3')).allow, ['src/s3-backend.mjs', 'tests/s3-backend.test.mjs']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('planRegistrationDiff names a removed slice and does not renew it', async () => {
  const root = await registeredScenario();
  try {
    await acceptedAndOpen(root);
    const { plan, sources } = await planFixture(root);
    const state = JSON.parse(await readFile(join(root, '.tinysdd', 'runs', 'controller.json'), 'utf8'));
    const diff = await planRegistrationDiff(root, state, { feature: ID, plan: plan.filter((item) => item.id !== 'broker-s5a'), sources });
    const removed = diff.named.find((item) => item.id === 'broker-s5a');
    assert.equal(removed.status, 'removed');
    assert.match(removed.command, /task close --id broker-s5a/u);
    assert.equal(diff.updates.some((item) => item.id === 'broker-s5a'), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// The registration plan and the texts of the change, as the register command reads them.
async function planFixture(root) {
  const { validateChange } = await import('../src/change-format.mjs');
  const validated = await validateChange({ projectRoot: root, changePath: `${CHANGE_DIR}/change.json`, requireReady: true });
  const sources = new Map(validated.slices.map((slice) => [slice.value.id, {
    brief: { path: slice.value.brief, text: slice.brief.text },
    context: { path: slice.value.context, text: slice.context.text },
    checks: { path: slice.value.checks, text: slice.checks.text },
    protect: [...(slice.value.protect ?? [])].sort(),
  }]));
  return { plan: validated.registrationPlan, sources };
}


test('task approve names a task that differs from the approved plan, in its JSON', async () => {
  const root = await registeredScenario();
  try {
    await acceptedAndOpen(root);
    await recut(root);
    await approveDoc(root, 'slices');
    const approved = await invoke(root, 'task', 'approve', '--id', 'broker-s3', '--by', 'operator', '--reason', 'scope');
    const parsed = JSON.parse(approved.stdout.trim().split('\n')[0]);
    assert.equal(parsed.ok, true);
    assert.match(parsed.data.warnings[0], /task broker-s3 differs in brief, allow, protect, preparation from the approved plan of change broker-recut/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the final plan graph refuses a cycle through an untouched task, a closed dependency and an unregistered one, naming both', () => {
  const graph = (entries) => new Map(Object.entries(entries).map(([id, value]) => [id, { dependsOn: value.dependsOn ?? [], closed: value.closed ?? false, label: value.label ?? '' }]));
  assert.throws(() => assertPlanGraph(graph({ s4: { dependsOn: ['s5a'] }, s5a: { dependsOn: ['s4'] } }), ['s4']), (error) => error.code === 'DEPENDENCY_CYCLE' && /s4 -> s5a -> s4/u.test(error.message));
  assert.throws(() => assertPlanGraph(graph({ s4: { dependsOn: ['s2'] }, s2: { closed: true, label: 'closed' } }), ['s4']), (error) => error.code === 'DEPENDENCY_CLOSED' && error.message === 'task s4 depends on s2, which is closed');
  assert.throws(() => assertPlanGraph(graph({ s4: { dependsOn: ['s9'] } }), ['s4']), (error) => error.code === 'DEPENDENCY_NOT_FOUND' && error.message === 'task s4 depends on s9, which is not registered');
  assert.doesNotThrow(() => assertPlanGraph(graph({ s1: {}, s4: { dependsOn: ['s1'] } }), ['s4']));
});

const human = async (root, ...args) => (await exec(process.execPath, [cli, '--project', root, ...args], { env: { ...process.env, TYPESAFE_API_KEY: 'stub' } })).stdout;

test('change register prints one line per task, names the file list of the change once, and gives the steps after an update in order', async () => {
  const root = await registeredScenario();
  try {
    await acceptedAndOpen(root);
    await recut(root);
    await approveDoc(root, 'slices');
    const listed = await human(root, 'change', 'register', '--id', ID);
    const lines = listed.split('\n');
    assert.ok(lines.includes('  broker-s3 (open): brief: the registered copy .tinysdd/tasks/broker-s3.md is replaced by changes/broker-recut/slices/s3/brief.md; allow: -src/s3-queue.mjs; file list of the change (4 new)'), listed);
    assert.ok(lines.includes('  broker-s4 (open): also waits for broker-s3b'), listed);
    assert.ok(lines.includes('  broker-s5a (open): also waits for broker-s3b'), listed);
    assert.equal(listed.split('file list of the change').length - 1, 1, 'the file list is named once');
    assert.doesNotMatch(listed, /protect:|preparation:/u, 'no preparation entry is printed as a protect or preparation line');

    const digest = (await changeStatus(root)).registration.differences.digest;
    const done = await human(root, 'change', 'register', '--id', ID, ...updateArgs(digest));
    const [head, confirmStep, approveStep] = done.trim().split('\n');
    assert.equal(head, 'Change broker-recut: renewed 3 open task(s) (broker-s3, broker-s4, broker-s5a) and registered 0 (none). Their approvals are removed.');
    assert.match(confirmStep, /^  1\. tinysdd change confirm --id broker-recut --by OPERATOR --digest [0-9a-f]{64} \(accepted slices waiting: broker-s1, broker-s2; /u);
    assert.equal(approveStep, '  2. tinysdd task approve --id broker-s3 --by OPERATOR --reason TEXT, then broker-s3b, then broker-s4, then broker-s5a (dependencies first; a task is approved only after every task it waits for is accepted)');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a crash that left only the bytes of a registered copy new reads stale_approval, never ready', async () => {
  const root = await registeredScenario();
  try {
    await acceptedAndOpen(root);
    // The s3 brief changes in the slices document: its bytes change, its list of files does not.
    const brief = join(root, CHANGE_DIR, 'slices', 's3', 'brief.md');
    await writeFile(brief, (await readFile(brief, 'utf8')).replace('Implement an isolated in-memory backend.', 'Implement an isolated in-memory backend, with a note.'));
    await approveDoc(root, 'slices');
    // The crash: the new copy was written, the state was not saved.
    await writeFile(join(root, '.tinysdd', 'tasks', 'broker-s3.md'), await readFile(brief, 'utf8'));
    const task = await taskOf(root, 'broker-s3');
    assert.equal(task.status, 'stale_approval');
    assert.notEqual(task.status, 'ready');
    // The list does not show it: only the copy bytes differ, and the copy already holds the planned bytes.
    const listed = await register(root);
    assert.equal(listed.differences.some((item) => item.id === 'broker-s3'), false);
    // task approve binds the bytes on disk and makes it ready again.
    await approveTask(root, { id: 'broker-s3', by: 'operator', reason: 'new brief' });
    assert.equal((await taskOf(root, 'broker-s3')).status, 'ready');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// A change that differs from its registered tasks binds new bytes: every approval of the change binds the
// change documents, so a re-cut makes the approved open task stale before worker start looks at the warning.
test('worker start refuses a task that differs from the approved plan, and writes no launch', async () => {
  const root = await registeredScenario();
  const agentDir = await mkdtemp(join(CANONICAL_TMP, 'tinysdd-recut-agent-'));
  try {
    await acceptedAndOpen(root);
    await recut(root);
    await approveDoc(root, 'slices');
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { titan: { api: 'openai-completions', baseUrl: 'http://127.0.0.1:9/v1', models: [{ id: 'qwen-bare', reasoning: false }] } } }));
    await writeFile(join(root, '.tinysdd', 'config.json'), JSON.stringify({ schemaVersion: 1, defaultWorker: 'qwen', workers: { qwen: { type: 'pi', provider: 'titan', model: 'qwen-bare' } } }));
    await assert.rejects(
      exec(process.execPath, [cli, '--json', '--project', root, 'worker', 'start', '--task', 'broker-s3'], { env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, TYPESAFE_API_KEY: 'stub' } }),
      (error) => {
        const parsed = JSON.parse(error.stdout);
        assert.equal(parsed.error.code, 'TASK_NOT_READY');
        assert.equal(parsed.error.details.status, 'stale_approval');
        return true;
      },
    );
    await assert.rejects(readdir(join(root, '.tinysdd', 'launches')), { code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('change status: a change that was never registered reports no differences', async () => {
  const root = await scenarioProject();
  try {
    for (const doc of ['brief', 'design', 'slices']) await approveDoc(root, doc);
    const view = await changeStatus(root);
    assert.equal(view.registration.differences, undefined);
    assert.equal(view.next, 'register');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('an accepted difference names no command that would be refused and does not become the next step', async () => {
  const root = await registeredScenario();
  try {
    await accept(root, 'broker-s1');
    const path = `${CHANGE_DIR}/slices/s1/checks.json`;
    const checks = await readJson(root, path);
    checks.checks[0].timeoutMs += 1;
    await writeJson(root, path, checks);
    await approveDoc(root, 'slices');
    // s1 is stale now and s4 waits for it, so supersede would be refused.
    const [item] = (await register(root)).differences;
    assert.equal(item.id, 'broker-s1');
    assert.equal(item.command, undefined);
    assert.match(item.message, /cannot be superseded while broker-s4 wait/u);
    const view = await changeStatus(root);
    assert.deepEqual(view.registration.differences.named, [{ id: 'broker-s1', status: 'accepted' }]);
    assert.notEqual(view.next, 'register');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// The command a printed line shows, as argv after `tinysdd`, with the placeholders the operator fills in.
const argvOf = (command) => command.replace(/ \(.*$/u, '').split(' ').slice(1).map((token) => (token === 'OPERATOR' ? 'operator' : token === 'TEXT' ? 'reason text' : token));
const printed = (output, prefix) => output.split('\n').find((line) => line.startsWith(prefix));

// Approve a task, apply a fake run of it and stop there: the run is applied, not accepted.
async function applyWithoutReview(root, id) {
  await approveTask(root, { id, by: 'operator', reason: 'scope' });
  const state = await rawState(root);
  const allow = state.tasks[id].allow;
  const run = nextRun();
  const designPath = `changes/${state.tasks[id].feature}/design.md`;
  const shared = { [designPath]: await readFile(join(root, designPath), 'utf8') };
  const held = {};
  for (const path of allow) {
    const content = await readFile(join(root, path), 'utf8').catch(() => undefined);
    if (content !== undefined) held[path] = content;
  }
  await fakeRun(root, run, { taskId: id, before: { ...shared, ...held }, after: { ...shared, ...Object.fromEntries(allow.map((path) => [path, `${id}\n`])) } });
  await applyTask(root, { id, run, by: 'operator' });
  return run;
}

test('every command that the register and the update print is accepted when it is printed, in the order printed', async () => {
  const root = await registeredScenario();
  try {
    await acceptedAndOpen(root);
    await recut(root);
    await approveDoc(root, 'slices');
    const listed = await human(root, 'change', 'register', '--id', ID);
    const renew = printed(listed, 'To renew the open task(s)');
    const update = await human(root, ...argvOf(renew.slice(renew.indexOf(': tinysdd ') + 2)));
    const steps = update.trim().split('\n').filter((line) => /^  \d\. /u.test(line));
    assert.equal(steps.length, 2, update);
    // Step 1 is the confirmation that the accepted slices wait for.
    await human(root, ...argvOf(steps[0].replace(/^  1\. /u, '')));
    // Step 2 approves in the printed order. A task is refused until every task it waits for is accepted.
    const approveIds = [...steps[1].matchAll(/(?:--id |then )(broker-[\w-]+)/gu)].map((match) => match[1]);
    assert.deepEqual(approveIds, ['broker-s3', 'broker-s3b', 'broker-s4', 'broker-s5a']);
    await ok(root, 'task', 'approve', '--id', 'broker-s3', '--by', 'operator', '--reason', 'scope');
    await ok(root, 'task', 'approve', '--id', 'broker-s3b', '--by', 'operator', '--reason', 'scope');
    const blocked = await refused(root, 'PREREQUISITES_NOT_ACCEPTED', 'task', 'approve', '--id', 'broker-s4', '--by', 'operator', '--reason', 'scope');
    assert.match(blocked.message, /broker-s3, broker-s3b/u);
    await accept(root, 'broker-s3');
    await accept(root, 'broker-s3b');
    await ok(root, 'task', 'approve', '--id', 'broker-s4', '--by', 'operator', '--reason', 'scope');
    await accept(root, 'broker-s4');
    await ok(root, 'task', 'approve', '--id', 'broker-s5a', '--by', 'operator', '--reason', 'scope');
    assert.equal((await taskOf(root, 'broker-s5a')).status, 'ready');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a removed slice with open dependents is named with the order: close it after the update, and the printed close is then accepted', async () => {
  const root = await registeredScenario();
  try {
    await acceptedAndOpen(root);
    // s3 leaves the plan, and s4 no longer waits for it.
    const change = await readJson(root, `${CHANGE_DIR}/change.json`);
    change.slices = change.slices.filter((path) => !path.includes('/s3/'));
    await writeJson(root, `${CHANGE_DIR}/change.json`, change);
    const s4 = await readJson(root, `${CHANGE_DIR}/slices/s4/slice.json`);
    s4.dependsOn = ['broker-s1'];
    await writeJson(root, `${CHANGE_DIR}/slices/s4/slice.json`, s4);
    await approveDoc(root, 'slices');
    const listed = await human(root, 'change', 'register', '--id', ID);
    const removed = printed(listed, '  broker-s3 (removed)');
    assert.equal(removed, '  broker-s3 (removed): no longer in the plan of broker-recut; after --update, close it: tinysdd task close --id broker-s3 --by OPERATOR --reason TEXT (broker-s4 wait for it until then)');
    // Before the update the printed close is refused, as the text says.
    const refusedClose = await refused(root, 'TASK_HAS_DEPENDENTS', 'task', 'close', '--id', 'broker-s3', '--by', 'operator', '--reason', 'removed from the plan');
    assert.match(refusedClose.message, /broker-s4/u);
    const digest = (await changeStatus(root)).registration.differences.digest;
    await register(root, ...updateArgs(digest));
    await ok(root, 'task', 'close', '--id', 'broker-s3', '--by', 'operator', '--reason', 'removed from the plan');
    assert.equal((await stateOf(root, 'broker-s3')).closure.kind, 'closed');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('an open task whose only change is the file list says so, and no line ends with an empty description', async () => {
  const root = await registeredScenario();
  try {
    await acceptedAndOpen(root);
    await recut(root);
    // s4 and s5a keep their dependencies: the re-cut changes only their file list.
    const s4 = await readJson(root, `${CHANGE_DIR}/slices/s4/slice.json`);
    s4.dependsOn = ['broker-s1', 'broker-s3'];
    await writeJson(root, `${CHANGE_DIR}/slices/s4/slice.json`, s4);
    const s5 = await readJson(root, `${CHANGE_DIR}/slices/s5a/slice.json`);
    s5.dependsOn = ['broker-s4'];
    await writeJson(root, `${CHANGE_DIR}/slices/s5a/slice.json`, s5);
    await approveDoc(root, 'slices');
    const listed = await human(root, 'change', 'register', '--id', ID);
    const lines = listed.split('\n');
    assert.ok(lines.includes('  broker-s4 (open): file list of the change (named above)'), listed);
    assert.ok(lines.includes('  broker-s5a (open): file list of the change (named above)'), listed);
    assert.equal(lines.some((line) => /\(open\): *$/u.test(line)), false, 'no open line is empty');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a changed check names its id and the changed fields, with a long argv shortened in the middle', async () => {
  const root = await registeredScenario();
  try {
    await acceptedAndOpen(root);
    const path = `${CHANGE_DIR}/slices/s3/checks.json`;
    const checks = await readJson(root, path);
    checks.checks[0].argv = ['node', `--conditions=${'z'.repeat(160)}`, 'tests/s3-backend.test.mjs'];
    checks.checks[0].timeoutMs = 90000;
    checks.checks.push({ id: 'lint-s3', argv: ['node', '--check', 'src/s3-backend.mjs'], timeoutMs: 1000, criteria: ['C1'] });
    await writeJson(root, path, checks);
    await approveDoc(root, 'slices');
    const listed = await human(root, 'change', 'register', '--id', ID);
    const line = printed(listed, '  broker-s3 (open): ');
    assert.equal(line, '  broker-s3 (open): check lint-s3 is new; check s3-check changed: argv node tests/s3-backend.test.mjs -> node --conditions=' + 'z'.repeat(32) + ' … ' + 'z'.repeat(24) + ' tests/s3-backend.test.mjs; timeoutMs 120000 -> 90000');
    assert.equal(line.includes('the registered copy .tinysdd/tasks/broker-s3.checks.json'), false, 'the checks line names checks, not the copy path');
    const detail = (await register(root)).differences.find((item) => item.id === 'broker-s3').changes.checks.detail;
    assert.deepEqual(detail.added, ['lint-s3']);
    assert.equal(detail.changed[0].id, 's3-check');
    assert.deepEqual(detail.changed[0].fields.map((field) => field.field), ['argv', 'timeoutMs']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('an accepted task that still differs after the update is named in one line, as the list names it', async () => {
  const root = await registeredScenario();
  try {
    await accept(root, 'broker-s1');
    const brief = join(root, CHANGE_DIR, 'slices', 's1', 'brief.md');
    await writeFile(brief, `${await readFile(brief, 'utf8')}\nA note added after acceptance.\n`);
    await approveDoc(root, 'slices');
    const digest = (await changeStatus(root)).registration.differences.digest;
    const update = await human(root, 'change', 'register', '--id', ID, ...updateArgs(digest));
    const lines = update.split('\n');
    const header = lines.indexOf('Still differs, not renewed by this update:');
    assert.ok(header >= 0, update);
    assert.match(lines[header + 1], /^  broker-s1 \(accepted, not renewed\): brief: the registered copy .+ is replaced by changes\/broker-recut\/slices\/s1\/brief\.md; accepted: it keeps its acceptance and is not renewed; it cannot be superseded while broker-s4 wait for it$/u, update);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('an open task with an applied run that is not accepted says its files stay in the project, in the list and in the update', async () => {
  const root = await registeredScenario();
  try {
    const run = await applyWithoutReview(root, 'broker-s3');
    await recut(root);
    await approveDoc(root, 'slices');
    const listed = await human(root, 'change', 'register', '--id', ID);
    const line = printed(listed, '  broker-s3 (open): ');
    assert.match(line, new RegExp(`applied files of run ${run} \\(\\d+ file\\(s\\)\\) stay in the project`, 'u'), line);
    const done = await register(root, ...updateArgs((await changeStatus(root)).registration.differences.digest));
    assert.ok(done.warnings.some((warning) => warning.taskId === 'broker-s3' && warning.message.startsWith(`task broker-s3: its applied files of run ${run} `)), JSON.stringify(done.warnings));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a cited file that cannot be read is a plan problem: status still succeeds, and registered tasks stay runnable', async () => {
  const root = await registeredScenario();
  try {
    await acceptedAndOpen(root);
    await rm(join(root, 'src', 'entrypoint.mjs'), { force: true });
    const view = await changeStatus(root);
    assert.equal(view.registration.problem.code, 'CHANGE_DOC_INVALID');
    assert.equal(view.registration.problem.slice, 'broker-s1');
    assert.match(view.registration.problem.message, /selected context resource is not readable: src\/entrypoint\.mjs/u);
    assert.equal(view.next, 'run-tasks');
    const status = await ok(root, 'status');
    assert.equal(status.planProblems[0].feature, ID);
    assert.equal(status.planProblems[0].slice, 'broker-s1');
    const text = await human(root, 'status');
    assert.match(text, /Change broker-recut: the plan cannot be checked \(CHANGE_DOC_INVALID: slices is not valid: selected context resource is not readable: src\/entrypoint\.mjs; slice broker-s1\); fix it, then run tinysdd change validate --change changes\/broker-recut\/change\.json --ready\./u);
    // The printed command is one the CLI accepts: it fails on the plan, not on an unknown option.
    await refused(root, 'CONTEXT_MANIFEST_INVALID', 'change', 'validate', '--change', `${CHANGE_DIR}/change.json`, '--ready');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a plan that cannot be read while a slice is not registered yet asks to fix the slices first', async () => {
  const root = await registeredScenario();
  try {
    await recut(root);
    for (const doc of ['brief', 'design', 'slices']) if ((await changeStatus(root)).documents[doc].state !== 'approved') await approveDoc(root, doc);
    await rm(join(root, 'src', 'entrypoint.mjs'), { force: true });
    const view = await changeStatus(root);
    assert.equal(view.registration.complete, false);
    assert.equal(view.next, 'fix-slices');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a feature without a change folder, such as an archived change, has no plan problem', async () => {
  const root = await registeredScenario();
  try {
    await rm(join(root, 'changes', ID), { recursive: true, force: true });
    const status = await ok(root, 'status');
    assert.ok(status.tasks.some((task) => task.feature === ID));
    assert.equal(Object.hasOwn(status, 'planProblems'), false);
    assert.equal(Object.hasOwn(status, 'planChanges'), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('worker start warns about a ready task that differs from the approved plan, after task approve, and starts its launch', async () => {
  const root = await registeredScenario();
  const agentDir = await mkdtemp(join(CANONICAL_TMP, 'tinysdd-recut-agent-'));
  let launch;
  try {
    await acceptedAndOpen(root);
    await recut(root);
    await approveDoc(root, 'slices');
    // The approval binds the plan as it is stored: the task is ready, and the plan still differs.
    await approveTask(root, { id: 'broker-s3', by: 'operator', reason: 'scope' });
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { titan: { api: 'openai-completions', baseUrl: 'http://127.0.0.1:9/v1', models: [{ id: 'qwen-bare', reasoning: false }] } } }));
    await writeFile(join(root, '.tinysdd', 'config.json'), JSON.stringify({ schemaVersion: 1, defaultWorker: 'qwen', workers: { qwen: { type: 'pi', provider: 'titan', model: 'qwen-bare' } } }));
    const completed = await exec(process.execPath, [cli, '--json', '--project', root, 'worker', 'start', '--task', 'broker-s3'], { env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, TYPESAFE_API_KEY: 'stub' } });
    const result = JSON.parse(completed.stdout);
    launch = result.data;
    assert.equal(result.ok, true);
    assert.ok(result.data.warnings.includes(`task broker-s3 differs in brief, allow, protect, preparation from the approved plan of change ${ID}; run tinysdd change register --id ${ID} to list the differences`), JSON.stringify(result.data.warnings));
  } finally {
    if (launch?.pid) {
      try { process.kill(launch.pid, 'SIGTERM'); } catch { /* the launcher may have exited */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
      try { process.kill(launch.pid, 'SIGKILL'); } catch { /* the launcher may have exited */ }
    }
    await rm(root, { recursive: true, force: true });
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('a checks file that differs only in its layout is named as that, not as a file list change', async () => {
  const root = await registeredScenario();
  try {
    const path = `${CHANGE_DIR}/slices/s1/checks.json`;
    await writeFile(join(root, path), `${JSON.stringify(await readJson(root, path), null, 4)}\n`);
    await approveDoc(root, 'slices');
    const listed = await human(root, 'change', 'register', '--id', ID);
    assert.match(listed, /broker-s1 \(open\): checks: no check changed, only the text of the file/u);
    assert.doesNotMatch(listed, /named above/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a removed task that another removed task waits for says to close that one first', async () => {
  const root = await registeredScenario();
  try {
    const change = await readJson(root, `${CHANGE_DIR}/change.json`);
    change.slices = change.slices.filter((path) => !/\/(s4|s5a)\//u.test(path));
    change.integration[0].requirementIds = change.integration[0].requirementIds.filter((id) => !/s4|s5a/u.test(id));
    change.integration[0] = JSON.parse(JSON.stringify(change.integration[0]).replaceAll('broker-s5a', 'broker-s3'));
    await writeJson(root, `${CHANGE_DIR}/change.json`, change);
    for (const slice of ['s4', 's5a']) await rm(join(root, CHANGE_DIR, 'slices', slice), { recursive: true });
    await approveDoc(root, 'slices');
    const s4 = (await register(root)).differences.find((item) => item.id === 'broker-s4');
    assert.match(s4.message, /after closing broker-s5a, close it/u);
    await ok(root, 'task', 'close', '--id', 'broker-s5a', '--by', 'operator', '--reason', 'gone');
    await ok(root, 'task', 'close', '--id', 'broker-s4', '--by', 'operator', '--reason', 'gone');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
