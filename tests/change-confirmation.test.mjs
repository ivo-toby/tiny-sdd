import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { controllerStatus, initProject } from '../src/controller.mjs';
import { EVIDENCE, accept, taskOf } from './helpers/acceptance-run.mjs';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../bin/tinysdd.mjs', import.meta.url));
const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const FIXTURE = join(REPO, 'examples', 'artifact-format');
const CANONICAL_TMP = await realpath(tmpdir());

async function cleanup(root) {
  await rm(root, { recursive: true, force: true });
}

// ---- The change level: the fixture change with six slices, driven through the CLI.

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

async function fixtureProject() {
  const root = await mkdtemp(join(CANONICAL_TMP, 'tinysdd-binding-change-'));
  await cp(FIXTURE, root, { recursive: true });
  await rewritePaths(root);
  await initProject(root);
  await mkdir(join(root, '.tinysdd', 'reviews'), { recursive: true });
  await writeFile(join(root, EVIDENCE), 'observed evidence\n');
  return root;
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
async function approveDoc(root, doc) {
  return ok(root, 'change', 'approve', '--id', ID, '--doc', doc, '--by', 'operator', '--digest', (await changeStatus(root)).documents[doc].digest);
}
const confirmArgs = (digest) => ['change', 'confirm', '--id', ID, '--by', 'operator', '--digest', digest];

// Register the fixture change and accept every slice, dependencies first.
async function acceptedFixture() {
  const root = await fixtureProject();
  for (const doc of ['brief', 'design', 'slices']) await approveDoc(root, doc);
  await ok(root, 'change', 'register', '--id', ID);
  for (let pass = 0; pass < 10; pass += 1) {
    const pending = (await controllerStatus(root)).tasks.filter((task) => task.status !== 'accepted' && task.blockedBy.length === 0);
    for (const task of pending) await accept(root, task.id);
  }
  assert.deepEqual((await controllerStatus(root)).tasks.filter((task) => task.status !== 'accepted').map((task) => task.id), []);
  return root;
}

async function editDesign(root, text) {
  const design = join(root, CHANGE_DIR, 'design.md');
  await writeFile(design, `${await readFile(design, 'utf8')}${text}`);
}

test('change confirm: one action settles several accepted slices, and a further edit needs a new one', async () => {
  const root = await acceptedFixture();
  try {
    await editDesign(root, '\nrevised\n');
    let view = await changeStatus(root);
    assert.equal(view.documents.design.state, 'stale');
    assert.equal(view.confirmation.tasks.length, 6);
    // s5b reads blocked while its dependency s5a is stale; both are still waiting for a confirmation.
    assert.equal((await controllerStatus(root)).tasks.filter((task) => task.status !== 'accepted').length, 6);
    // Design is stale, so the new text is not approved yet.
    await refused(root, 'CHANGE_DOC_STALE', ...confirmArgs(view.confirmation.digest));

    await approveDoc(root, 'design');
    view = await changeStatus(root);
    assert.equal(view.confirmation.tasks.length, 6);
    const mismatch = await refused(root, 'CHANGE_CONFIRM_DIGEST_MISMATCH', ...confirmArgs(ZERO));
    assert.equal(mismatch.details.actual, view.confirmation.digest);

    const done = await ok(root, ...confirmArgs(view.confirmation.digest));
    assert.equal(done.confirmed.length, 6);
    assert.deepEqual(done.confirmed.map((item) => item.status), Array(6).fill('accepted'));
    assert.equal((await controllerStatus(root)).tasks.filter((task) => task.status === 'accepted').length, 6);

    await refused(root, 'CHANGE_NOTHING_TO_CONFIRM', ...confirmArgs(view.confirmation.digest));

    await editDesign(root, 'a further edit\n');
    assert.equal((await controllerStatus(root)).tasks.filter((task) => task.status !== 'accepted').length, 6);
  } finally {
    await cleanup(root);
  }
});

test('an edit between change status and change confirm changes the digest, and nothing is confirmed', async () => {
  const root = await acceptedFixture();
  try {
    await editDesign(root, '\nrevised\n');
    await approveDoc(root, 'design');
    const view = await changeStatus(root);
    assert.equal(view.confirmation.tasks.length, 6);
    await writeFile(join(root, 'src/s3-backend.mjs'), 'edited after status\n');
    const mismatch = await refused(root, 'CHANGE_CONFIRM_DIGEST_MISMATCH', ...confirmArgs(view.confirmation.digest));
    assert.equal(mismatch.details.tasks.includes('broker-s3'), false);
    assert.equal((await taskOf(root, 'broker-s1')).status, 'stale');
    assert.equal((await taskOf(root, 'broker-s1')).staleAcceptance.confirmable, true);
  } finally {
    await cleanup(root);
  }
});

test('change confirm does not settle a slice whose candidate file changed, and confirms the rest', async () => {
  const root = await acceptedFixture();
  try {
    await editDesign(root, '\nrevised\n');
    await writeFile(join(root, 'src/s3-backend.mjs'), 'edited by hand\n');
    await approveDoc(root, 'design');
    const view = await changeStatus(root);
    assert.equal(view.confirmation.tasks.length, 5);
    assert.equal(view.confirmation.tasks.some((item) => item.id === 'broker-s3'), false);
    assert.deepEqual(view.confirmation.refused.map((item) => item.id), ['broker-s3']);
    const done = await ok(root, ...confirmArgs(view.confirmation.digest));
    assert.equal(done.confirmed.length, 5);
    assert.equal((await taskOf(root, 'broker-s3')).status, 'stale');
  } finally {
    await cleanup(root);
  }
});

test('change status names the retained old copy of a changed document, or says to use git', async () => {
  const root = await acceptedFixture();
  try {
    await editDesign(root, '\nrevised\n');
    const view = await changeStatus(root);
    const shared = (id) => view.confirmation.tasks.find((item) => item.id === id).documents.find((doc) => doc.path === `${CHANGE_DIR}/design.md`);
    const copy = shared('broker-s1').oldCopy;
    assert.match(copy.path, /^\.tinysdd\/runs\/worker-[^/]+\/workspace-before\/changes\/broker-recut\/design\.md$/u);
    assert.equal(shared('broker-s1').note, undefined);
    assert.equal(shared('broker-s1').approved.sha256.length, 64);

    // With no retained run left there is no old copy to diff, and the answer points at git.
    for (const name of await readdir(join(root, '.tinysdd', 'runs'))) {
      if (name.startsWith('worker-')) await rm(join(root, '.tinysdd', 'runs', name), { recursive: true, force: true });
    }
    const without = await changeStatus(root);
    const gone = without.confirmation.tasks[0].documents.find((doc) => doc.path === `${CHANGE_DIR}/design.md`);
    assert.equal(gone.oldCopy, null);
    assert.match(gone.note, /git/u);
  } finally {
    await cleanup(root);
  }
});

test('change confirm prints one JSON object, and the help lists change confirm within 80 top-level lines', async () => {
  const root = await acceptedFixture();
  try {
    await editDesign(root, '\nrevised\n');
    await approveDoc(root, 'design');
    const view = await changeStatus(root);
    const result = await invoke(root, ...confirmArgs(view.confirmation.digest));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim().split('\n').length, 1);
    assert.equal(JSON.parse(result.stdout).ok, true);
    const env = { ...process.env, TYPESAFE_API_KEY: 'stub' };
    const help = await exec(process.execPath, [cli, 'change', '--help'], { env });
    assert.match(help.stdout, /confirm/u);
    const topLevel = await exec(process.execPath, [cli, '--help'], { env });
    assert.ok(topLevel.stdout.split('\n').length <= 80);
  } finally {
    await cleanup(root);
  }
});

// The fixture with its design skipped: the brief and slices approved, the design files still present.
async function acceptedSkippedDesignFixture() {
  const root = await fixtureProject();
  await approveDoc(root, 'brief');
  await ok(root, 'change', 'skip', '--id', ID, '--doc', 'design', '--by', 'operator', '--reason', 'small change');
  await approveDoc(root, 'slices');
  await ok(root, 'change', 'register', '--id', ID);
  for (let pass = 0; pass < 10; pass += 1) {
    const pending = (await controllerStatus(root)).tasks.filter((task) => task.status !== 'accepted' && task.blockedBy.length === 0);
    for (const task of pending) await accept(root, task.id);
  }
  return root;
}

test('a skipped design is settled for change confirm, as it is for register', async () => {
  const root = await acceptedSkippedDesignFixture();
  try {
    // The proposal is a shared document too: edit it, approve the brief again, then confirm.
    await writeFile(join(root, `${CHANGE_DIR}/proposal.md`), `${await readFile(join(root, `${CHANGE_DIR}/proposal.md`), 'utf8')}\nrevised\n`);
    await approveDoc(root, 'brief');
    const view = await changeStatus(root);
    assert.equal(view.documents.design.state, 'skipped');
    assert.equal(view.confirmation.tasks.length, 6);
    const done = await ok(root, ...confirmArgs(view.confirmation.digest));
    assert.equal(done.confirmed.length, 6);
    assert.deepEqual(done.confirmed.map((item) => item.status), Array(6).fill('accepted'));
  } finally {
    await cleanup(root);
  }
});

test('an edited design.md of a skipped design is a shared change in the list, and confirming it needs no design approval', async () => {
  const root = await acceptedSkippedDesignFixture();
  try {
    await editDesign(root, '\nrevised after the skip\n');
    const view = await changeStatus(root);
    assert.equal(view.documents.design.state, 'skipped');
    assert.equal(view.confirmation.tasks.length, 6);
    assert.ok(view.confirmation.tasks.every((item) => item.documents.some((doc) => doc.path === `${CHANGE_DIR}/design.md`)));
    const done = await ok(root, ...confirmArgs(view.confirmation.digest));
    assert.equal(done.confirmed.length, 6);
    assert.equal((await controllerStatus(root)).tasks.filter((task) => task.status === 'accepted').length, 6);
  } finally {
    await cleanup(root);
  }
});

test('change status names every reason a slice is not settled, and has no confirmation header when nothing waits', async () => {
  const root = await acceptedFixture();
  try {
    await editDesign(root, '\nrevised\n');
    await writeFile(join(root, 'src/s3-backend.mjs'), 'edited by hand\n');
    const view = await changeStatus(root);
    assert.equal(view.confirmation.tasks.length, 5);
    assert.deepEqual(view.confirmation.refused.map((item) => item.id), ['broker-s3']);
    // The candidate reason names the candidate files (the changed one among them), then the shared change.
    const [candidate, shared] = view.confirmation.refused[0].reasons;
    assert.equal(candidate.code, 'candidate');
    assert.ok(candidate.paths.includes('src/s3-backend.mjs'));
    assert.deepEqual(shared, { code: 'shared', path: `${CHANGE_DIR}/design.md` });
    assert.equal(view.confirmation.refused[0].reasons.length, 2);
  } finally {
    await cleanup(root);
  }
});

test('change status prints no confirmation header when only refused slices exist', async () => {
  const root = await acceptedFixture();
  try {
    await writeFile(join(root, 'src/s3-backend.mjs'), 'edited by hand\n');
    const view = await changeStatus(root);
    assert.equal(view.confirmation.tasks.length, 0);
    assert.deepEqual(view.confirmation.refused.map((item) => item.id), ['broker-s3']);
    assert.deepEqual(view.confirmation.refused[0].reasons.map((reason) => reason.code), ['candidate']);
    const env = { ...process.env, TYPESAFE_API_KEY: 'stub' };
    const human = await exec(process.execPath, [cli, '--project', root, 'change', 'status', '--id', ID], { env });
    assert.doesNotMatch(human.stdout, /waiting for a confirmation/u);
    assert.match(human.stdout, /accepted slices not settled by change confirm:/u);
    assert.match(human.stdout, /broker-s3: candidate files changed \(src\/s3-backend\.mjs, /u);
  } finally {
    await cleanup(root);
  }
});

test('an old copy with no run of its own task is taken from a run of a sibling slice of the same change', async () => {
  const root = await acceptedFixture();
  try {
    // Only the runs of broker-s1 are removed; the other slices still hold the approved design bytes.
    for (const name of await readdir(join(root, '.tinysdd', 'runs'))) {
      if (!name.startsWith('worker-')) continue;
      const result = JSON.parse(await readFile(join(root, '.tinysdd', 'runs', name, 'result.json'), 'utf8'));
      if (result.taskId === 'broker-s1') await rm(join(root, '.tinysdd', 'runs', name), { recursive: true, force: true });
    }
    await editDesign(root, '\nrevised\n');
    const view = await changeStatus(root);
    const copy = view.confirmation.tasks.find((item) => item.id === 'broker-s1').documents.find((doc) => doc.path === `${CHANGE_DIR}/design.md`).oldCopy;
    assert.match(copy.path, /^\.tinysdd\/runs\/worker-[^/]+\/workspace-before\/changes\/broker-recut\/design\.md$/u);
    const runId = copy.path.split('/')[2];
    const owner = JSON.parse(await readFile(join(root, '.tinysdd', 'runs', runId, 'result.json'), 'utf8')).taskId;
    assert.notEqual(owner, 'broker-s1');
  } finally {
    await cleanup(root);
  }
});

test('the next step that the human status names is one the CLI accepts', async () => {
  const root = await acceptedFixture();
  try {
    const env = { ...process.env, TYPESAFE_API_KEY: 'stub' };
    const line = async (id) => (await exec(process.execPath, [cli, '--project', root, 'status', '--feature', ID], { env })).stdout.split('\n').find((text) => text.includes(`${id}  `));
    const dependent = 'broker-s5b';
    const brief = join(root, CHANGE_DIR, 'slices', 's5a', 'brief.md');
    const edit = async () => writeFile(brief, `${await readFile(brief, 'utf8')}\nedited\n`);
    await edit();
    assert.match(await line('broker-s5a'), /approve and review it again/u);
    assert.match(await line(dependent), /settle broker-s5a first/u);
    await refused(root, 'PREREQUISITES_NOT_ACCEPTED', 'task', 'approve', '--id', dependent, '--by', 'operator', '--reason', 'again');

    await ok(root, 'task', 'approve', '--id', 'broker-s5a', '--by', 'operator', '--reason', 'again');
    assert.match(await line('broker-s5a'), /review the slice again/u);
    await ok(root, 'task', 'review', '--id', 'broker-s5a', '--verdict', 'accepted', '--evidence', EVIDENCE, '--by', 'operator');
    assert.match(await line('broker-s5a'), /^\S*.*broker-s5a {2}accepted/u);
    // The dependency is accepted again, so the dependent's own approval is what is out of date.
    assert.match(await line(dependent), /dependency broker-s5a no longer matches this approval; approve and review it again/u);

    // An edit after an approval needs a new approval before a review.
    await edit();
    await ok(root, 'task', 'approve', '--id', 'broker-s5a', '--by', 'operator', '--reason', 'again');
    await edit();
    assert.match(await line('broker-s5a'), /approve and review it again/u);
    await refused(root, 'APPROVAL_STALE', 'task', 'review', '--id', 'broker-s5a', '--verdict', 'accepted', '--evidence', EVIDENCE, '--by', 'operator');
  } finally {
    await cleanup(root);
  }
});

test('the human status names only the causes that make an accepted slice stale, and one next step', async () => {
  const root = await acceptedFixture();
  try {
    await editDesign(root, 'a shared edit\n');
    const env = { ...process.env, TYPESAFE_API_KEY: 'stub' };
    const status = await exec(process.execPath, [cli, '--project', root, 'status', '--feature', ID], { env });
    const staleLines = status.stdout.split('\n').filter((line) => line.includes('(stale: '));
    assert.ok(staleLines.length > 0);
    for (const line of staleLines) {
      assert.ok(line.includes('(stale: design.md changed; confirm it with change confirm once the change documents are approved, on the operator\'s decision)'), line);
      assert.doesNotMatch(line, /sibling|files:|reasons:/u);
    }

    // A new approval of an accepted slice says it must be reviewed again.
    const approved = await exec(process.execPath, [cli, '--project', root, 'task', 'approve', '--id', 'broker-s1', '--by', 'operator', '--reason', 'again'], { env });
    assert.match(approved.stdout, /^broker-s1: .*; it must be reviewed again$/mu);
  } finally {
    await cleanup(root);
  }
});
