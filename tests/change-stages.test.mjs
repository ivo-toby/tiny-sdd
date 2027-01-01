import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { acceptFeature, addTask, approveTask, closeTask, initProject } from '../src/controller.mjs';
import { FEATURE_INTEGRATION_TEST_ENV } from '../src/feature-integration.mjs';
import { driftedBoundFiles, registerChange } from '../src/change-stages.mjs';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../bin/tinysdd.mjs', import.meta.url));
const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const FIXTURE = join(REPO, 'examples', 'artifact-format');
const CANONICAL_TMP = await realpath(tmpdir());
const ID = 'broker-recut';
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

// The fixture lives under examples/ with project-relative paths; the change
// stage commands need it at changes/<id>/, so copy it to the project root.
async function fixtureProject({ init = true } = {}) {
  const root = await mkdtemp(join(CANONICAL_TMP, 'tinysdd-change-stages-'));
  await cp(FIXTURE, root, { recursive: true });
  await rewritePaths(root);
  if (init) await initProject(root);
  return root;
}

async function emptyProject() {
  const root = await mkdtemp(join(CANONICAL_TMP, 'tinysdd-change-stages-'));
  await initProject(root);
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
  const lines = result.stdout.trim().split('\n');
  assert.equal(lines.length, 1);
  const parsed = JSON.parse(lines[0]);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.error.code, code, JSON.stringify(parsed.error));
  assert.ok(typeof parsed.error.message === 'string' && parsed.error.message.length > 10);
  return parsed.error;
}

const status = (root, id = ID) => ok(root, 'change', 'status', '--id', id);
const approve = (root, doc, digest, id = ID) => ok(root, 'change', 'approve', '--id', id, '--doc', doc, '--by', 'operator', '--digest', digest);

async function approveAll(root) {
  for (const doc of ['brief', 'design', 'slices']) {
    await approve(root, doc, (await status(root)).documents[doc].digest);
  }
}

test('change new creates a skeleton: stage idea, no documents, validate still refuses it', async () => {
  const root = await emptyProject();
  try {
    const created = await ok(root, 'change', 'new', '--id', 'reservations', '--title', 'Table reservations');
    assert.deepEqual(created, { schemaVersion: 1, id: 'reservations', title: 'Table reservations', path: 'changes/reservations', descriptor: 'changes/reservations/change.json', stage: 'idea' });
    assert.deepEqual((await readdir(join(root, 'changes', 'reservations'))).sort(), ['change.json', 'title.txt']);
    const descriptor = JSON.parse(await readFile(join(root, 'changes/reservations/change.json'), 'utf8'));
    assert.equal(descriptor.id, 'reservations');
    assert.equal(descriptor.proposal, 'changes/reservations/proposal.md');
    const view = await status(root, 'reservations');
    assert.equal(view.stage, 'idea');
    assert.equal(view.next, 'write-brief');
    assert.equal(view.title, 'Table reservations');
    for (const doc of ['brief', 'design', 'slices']) {
      assert.equal(view.documents[doc].state, 'missing');
      assert.equal(view.documents[doc].digest, null);
      assert.equal(view.documents[doc].approvable, null);
    }
    assert.deepEqual(view.registration, { expected: [], registered: [], complete: false });
    await refused(root, 'ARTIFACT_FORMAT_INVALID', 'change', 'validate', '--change', 'changes/reservations/change.json');
    await refused(root, 'CHANGE_EXISTS', 'change', 'new', '--id', 'reservations', '--title', 'again');
    await refused(root, 'INVALID_CHANGE_ID', 'change', 'new', '--id', 'Bad Id', '--title', 'x');
    await refused(root, 'INVALID_CHANGE_ID', 'change', 'new', '--id', 'archive', '--title', 'x');
    await refused(root, 'INVALID_ARGUMENT', 'change', 'new', '--id', 'two-lines', '--title', 'a\nb');
    await refused(root, 'CHANGE_NOT_FOUND', 'change', 'status', '--id', 'nothing-here');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('brief states: missing, draft, approved, stale, and every refusal', async () => {
  const root = await emptyProject();
  try {
    await ok(root, 'change', 'new', '--id', 'feat', '--title', 'Feat');
    await refused(root, 'CHANGE_DOC_MISSING', 'change', 'approve', '--id', 'feat', '--doc', 'brief', '--by', 'op', '--digest', ZERO);
    await writeFile(join(root, 'changes/feat/proposal.md'), '   \n');
    let view = await status(root, 'feat');
    assert.equal(view.documents.brief.state, 'draft');
    assert.equal(view.stage, 'brief');
    assert.equal(view.documents.brief.approvable.ok, false);
    assert.equal(view.documents.brief.approvable.code, 'CHANGE_DOC_INVALID');
    await refused(root, 'CHANGE_DOC_INVALID', 'change', 'approve', '--id', 'feat', '--doc', 'brief', '--by', 'op', '--digest', view.documents.brief.digest);

    await writeFile(join(root, 'changes/feat/proposal.md'), '# Proposal\nreservations\n');
    view = await status(root, 'feat');
    assert.deepEqual(view.documents.brief.approvable, { ok: true });
    await refused(root, 'INVALID_DIGEST', 'change', 'approve', '--id', 'feat', '--doc', 'brief', '--by', 'op', '--digest', 'abc');
    await refused(root, 'CHANGE_DOC_UNKNOWN', 'change', 'approve', '--id', 'feat', '--doc', 'proposal', '--by', 'op', '--digest', ZERO);
    const mismatch = await refused(root, 'CHANGE_DIGEST_MISMATCH', 'change', 'approve', '--id', 'feat', '--doc', 'brief', '--by', 'op', '--digest', ZERO);
    assert.equal(mismatch.details.actual, view.documents.brief.digest);
    assert.equal((await status(root, 'feat')).documents.brief.state, 'draft');

    const approved = await ok(root, 'change', 'approve', '--id', 'feat', '--doc', 'brief', '--by', 'op', '--digest', view.documents.brief.digest);
    assert.equal(approved.alreadyApproved, false);
    assert.equal(approved.stage, 'design');
    view = await status(root, 'feat');
    assert.equal(view.documents.brief.state, 'approved');
    assert.equal(view.documents.brief.approval.by, 'op');
    assert.equal(view.documents.brief.approval.digest, view.documents.brief.digest);
    const again = await ok(root, 'change', 'approve', '--id', 'feat', '--doc', 'brief', '--by', 'someone-else', '--digest', view.documents.brief.digest);
    assert.equal(again.alreadyApproved, true);
    assert.equal((await status(root, 'feat')).documents.brief.approval.by, 'op');

    const before = await readFile(join(root, 'changes/feat/proposal.md'), 'utf8');
    await writeFile(join(root, 'changes/feat/proposal.md'), `${before}one more line\n`);
    view = await status(root, 'feat');
    assert.equal(view.documents.brief.state, 'stale');
    assert.equal(view.stage, 'brief');
    assert.equal(view.documents.brief.approval.digest !== view.documents.brief.digest, true);
    await approve(root, 'brief', view.documents.brief.digest, 'feat');
    assert.equal((await status(root, 'feat')).documents.brief.state, 'approved');
    // A byte-identical restore of an older version is not stale either.
    await writeFile(join(root, 'changes/feat/proposal.md'), before);
    assert.equal((await status(root, 'feat')).documents.brief.state, 'stale');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('approvals are controller state written by the CLI and never touch source documents', async () => {
  const root = await fixtureProject();
  try {
    const before = await readFile(join(root, 'changes', ID, 'proposal.md'));
    const view = await status(root);
    await approve(root, 'brief', view.documents.brief.digest);
    assert.deepEqual(await readFile(join(root, 'changes', ID, 'proposal.md')), before);
    const state = JSON.parse(await readFile(join(root, '.tinysdd/runs/controller.json'), 'utf8'));
    assert.equal(state.schemaVersion, 1);
    assert.deepEqual(Object.keys(state.changeApprovals[ID]), ['brief']);
    assert.deepEqual(Object.keys(state.changeApprovals[ID].brief).sort(), ['approvedAt', 'by', 'digest', 'kind']);
    assert.equal(state.changeApprovals[ID].brief.digest, view.documents.brief.digest);
    const names = await readdir(join(root, 'changes', ID));
    assert.equal(names.some((name) => name.includes('approval')), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('design: order, skip, invalid feature checks, and approval after skip', async () => {
  const root = await fixtureProject();
  try {
    let view = await status(root);
    await refused(root, 'CHANGE_PREVIOUS_NOT_APPROVED', 'change', 'approve', '--id', ID, '--doc', 'design', '--by', 'op', '--digest', view.documents.design.digest);
    await refused(root, 'CHANGE_PREVIOUS_NOT_APPROVED', 'change', 'skip', '--id', ID, '--doc', 'design', '--by', 'op', '--reason', 'small');
    assert.equal(view.documents.design.approvable.code, 'CHANGE_PREVIOUS_NOT_APPROVED');
    await refused(root, 'CHANGE_DOC_NOT_SKIPPABLE', 'change', 'skip', '--id', ID, '--doc', 'brief', '--by', 'op', '--reason', 'small');
    await refused(root, 'CHANGE_DOC_NOT_SKIPPABLE', 'change', 'skip', '--id', ID, '--doc', 'slices', '--by', 'op', '--reason', 'small');
    await approve(root, 'brief', view.documents.brief.digest);

    const checksPath = join(root, 'changes', ID, 'feature-checks.json');
    const goodChecks = await readFile(checksPath, 'utf8');
    await writeFile(checksPath, '{ not json');
    view = await status(root);
    assert.equal(view.documents.design.approvable.code, 'CHANGE_DOC_INVALID');
    await refused(root, 'CHANGE_DOC_INVALID', 'change', 'approve', '--id', ID, '--doc', 'design', '--by', 'op', '--digest', view.documents.design.digest);
    await writeFile(checksPath, goodChecks);

    // Only one of the two design files present is still a draft.
    const designPath = join(root, 'changes', ID, 'design.md');
    const designText = await readFile(designPath, 'utf8');
    await rm(designPath);
    view = await status(root);
    assert.equal(view.documents.design.state, 'draft');
    assert.equal(view.documents.design.files.length, 1);
    assert.equal(view.documents.design.approvable.code, 'CHANGE_DOC_INVALID');
    await writeFile(designPath, designText);

    const skipped = await ok(root, 'change', 'skip', '--id', ID, '--doc', 'design', '--by', 'op', '--reason', 'one-file change');
    assert.equal(skipped.stage, 'slices');
    view = await status(root);
    assert.equal(view.documents.design.state, 'skipped');
    assert.deepEqual({ by: view.documents.design.skip.by, reason: view.documents.design.skip.reason }, { by: 'op', reason: 'one-file change' });
    assert.equal(view.stage, 'slices');
    // A skip binds nothing: editing the design keeps it skipped.
    await writeFile(designPath, `${designText}edit\n`);
    assert.equal((await status(root)).documents.design.state, 'skipped');
    await writeFile(designPath, designText);
    view = await status(root);
    await approve(root, 'design', view.documents.design.digest);
    view = await status(root);
    assert.equal(view.documents.design.state, 'approved');
    assert.equal(view.documents.design.skip, null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('slices: invalid descriptors, files outside the digested tree, stale after any edit', async () => {
  const root = await fixtureProject();
  try {
    let view = await status(root);
    await approve(root, 'brief', view.documents.brief.digest);
    await approve(root, 'design', (await status(root)).documents.design.digest);
    view = await status(root);
    assert.deepEqual(view.documents.slices.approvable, { ok: true });
    assert.equal(view.documents.slices.files.some((file) => file.path === `changes/${ID}/change.json`), true);
    assert.equal(view.documents.slices.files.some((file) => file.path === `changes/${ID}/slices/s1/brief.md`), true);

    const sliceJson = join(root, 'changes', ID, 'slices/s1/slice.json');
    const original = await readFile(sliceJson, 'utf8');
    await writeFile(sliceJson, original.replace('"openDecisions": []', '"openDecisions": ["pick a lock strategy"]'));
    view = await status(root);
    assert.equal(view.documents.slices.approvable.code, 'CHANGE_DOC_INVALID');
    const open = await refused(root, 'CHANGE_DOC_INVALID', 'change', 'approve', '--id', ID, '--doc', 'slices', '--by', 'op', '--digest', view.documents.slices.digest);
    assert.match(open.message, /slices is not valid/u);
    await writeFile(sliceJson, original);

    const changeJson = join(root, 'changes', ID, 'change.json');
    const descriptor = await readFile(changeJson, 'utf8');
    await writeFile(join(root, 'elsewhere.md'), '# elsewhere\n');
    await writeFile(changeJson, descriptor.replace(`changes/${ID}/proposal.md`, 'elsewhere.md'));
    view = await status(root);
    assert.equal(view.documents.slices.approvable.code, 'CHANGE_DOC_INVALID');
    assert.match(view.documents.slices.approvable.message, /proposal must be changes\/broker-recut\/proposal\.md/u);
    await writeFile(changeJson, descriptor);

    await approve(root, 'slices', (await status(root)).documents.slices.digest);
    assert.equal((await status(root)).documents.slices.state, 'approved');
    await writeFile(join(root, 'changes', ID, 'slices/s1/notes.txt'), 'a new file in the tree\n');
    assert.equal((await status(root)).documents.slices.state, 'stale');
    await rm(join(root, 'changes', ID, 'slices/s1/notes.txt'));
    assert.equal((await status(root)).documents.slices.state, 'approved');
    await writeFile(join(root, 'changes', ID, 'slices/s2/brief.md'), `${await readFile(join(root, 'changes', ID, 'slices/s2/brief.md'), 'utf8')} `);
    assert.equal((await status(root)).documents.slices.state, 'stale');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('upstream edits move the stage back; a stale document is not approved again by older approvals', async () => {
  const root = await fixtureProject();
  try {
    await approveAll(root);
    let view = await status(root);
    assert.equal(view.stage, 'slices');
    assert.equal(view.next, 'register');
    await writeFile(join(root, 'changes', ID, 'design.md'), `${await readFile(join(root, 'changes', ID, 'design.md'), 'utf8')}\nrevised\n`);
    view = await status(root);
    assert.equal(view.documents.design.state, 'stale');
    assert.equal(view.stage, 'design');
    assert.equal(view.next, 'approve-design');
    await writeFile(join(root, 'changes', ID, 'proposal.md'), '# changed brief\n');
    assert.equal((await status(root)).stage, 'brief');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('slices cannot be approved while an earlier document is stale, even when the one before is approved', async () => {
  const root = await fixtureProject();
  try {
    await approve(root, 'brief', (await status(root)).documents.brief.digest);
    await approve(root, 'design', (await status(root)).documents.design.digest);
    const slicesDigest = (await status(root)).documents.slices.digest;
    await writeFile(join(root, 'changes', ID, 'proposal.md'), `${await readFile(join(root, 'changes', ID, 'proposal.md'), 'utf8')}\nedited after approval\n`);
    const view = await status(root);
    assert.equal(view.documents.brief.state, 'stale');
    assert.equal(view.documents.design.state, 'approved');
    assert.equal(view.documents.slices.approvable.ok, false);
    assert.equal(view.documents.slices.approvable.code, 'CHANGE_PREVIOUS_NOT_APPROVED');
    const refusal = await refused(root, 'CHANGE_PREVIOUS_NOT_APPROVED', 'change', 'approve', '--id', ID, '--doc', 'slices', '--by', 'operator', '--digest', slicesDigest);
    assert.equal(refusal.details.previous, 'brief');
    await approve(root, 'brief', view.documents.brief.digest);
    assert.equal((await status(root)).documents.slices.approvable.ok, true);
    await approve(root, 'slices', slicesDigest);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('register: refused unless every document is approved or skipped and fresh', async () => {
  const root = await fixtureProject();
  try {
    const draft = await refused(root, 'CHANGE_DOC_NOT_APPROVED', 'change', 'register', '--id', ID);
    assert.equal(draft.details.doc, 'brief');
    await approveAll(root);
    await writeFile(join(root, 'changes', ID, 'slices/s3/brief.md'), `${await readFile(join(root, 'changes', ID, 'slices/s3/brief.md'), 'utf8')}\nedited after approval\n`);
    const stale = await refused(root, 'CHANGE_DOC_STALE', 'change', 'register', '--id', ID);
    assert.equal(stale.details.doc, 'slices');
    const state = JSON.parse(await readFile(join(root, '.tinysdd/runs/controller.json'), 'utf8'));
    assert.deepEqual(state.tasks, {});
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// registerChange hashes the bound files once for the approval and again in the
// plan's preparation. An edit in between is a difference between the two. This
// test covers the comparison itself; the race is covered end to end below.
test('register refuses a plan whose preparation hashed other bytes than the approved brief or design', () => {
  const bound = [
    { doc: 'brief', path: `changes/${ID}/proposal.md`, sha256: 'a'.repeat(64) },
    { doc: 'design', path: `changes/${ID}/design.md`, sha256: 'b'.repeat(64) },
    { doc: 'design', path: `changes/${ID}/feature-checks.json`, sha256: 'c'.repeat(64) },
    { doc: 'slices', path: `changes/${ID}/slices/s1.md`, sha256: 'd'.repeat(64) },
  ];
  const preparation = [
    { path: `changes/${ID}/proposal.md`, exists: true, sha256: 'e'.repeat(64) },
    { path: `changes/${ID}/design.md`, exists: true, sha256: 'b'.repeat(64) },
    { path: `changes/${ID}/feature-checks.json`, exists: true, sha256: 'c'.repeat(64) },
    { path: `changes/${ID}/slices/s1.md`, exists: true, sha256: 'd'.repeat(64) },
    { path: 'src/not-bound.ts', exists: true, sha256: 'f'.repeat(64) },
  ];
  assert.deepEqual(driftedBoundFiles(bound, preparation).map((file) => [file.doc, file.path]), [['brief', `changes/${ID}/proposal.md`]]);
  const matching = preparation.map((item) => (item.path === `changes/${ID}/proposal.md` ? { ...item, sha256: 'a'.repeat(64) } : item));
  assert.deepEqual(driftedBoundFiles(bound, matching), []);
  const designDrift = matching.map((item) => (item.path === `changes/${ID}/design.md` ? { ...item, sha256: 'e'.repeat(64) } : item));
  assert.deepEqual(driftedBoundFiles(bound, designDrift).map((file) => [file.doc, file.path]), [['design', `changes/${ID}/design.md`]]);
  const vanished = matching.map((item) => (item.path === `changes/${ID}/design.md` ? { path: item.path, exists: false } : item));
  assert.deepEqual(driftedBoundFiles(bound, vanished).map((file) => file.path), [`changes/${ID}/design.md`]);
});

// Edits design.md right after registerChange has hashed it for the approval
// check. collectDocument reads with readFile; the validator reads with open(),
// so the plan's preparation sees the edit. `revert` restores the bytes before
// the second collection, which leaves only the preparation comparison to see it.
for (const revert of [false, true]) {
  test(`register adds no task when design.md is edited during validation${revert ? ' and restored' : ''}`, async (t) => {
    const root = await fixtureProject();
    try {
      for (const doc of ['brief', 'design', 'slices']) await approve(root, doc, (await status(root)).documents[doc].digest);
      const design = join(root, 'changes', ID, 'design.md');
      const approved = await readFile(design, 'utf8');
      const original = fs.promises.readFile;
      let reads = 0;
      t.mock.method(fs.promises, 'readFile', async (path, ...args) => {
        if (!String(path).endsWith(`/changes/${ID}/design.md`)) return original(path, ...args);
        reads += 1;
        if (revert && reads === 2) fs.writeFileSync(design, approved);
        const out = await original(path, ...args);
        if (reads === 1) fs.appendFileSync(design, '\nunapproved line\n');
        return out;
      });
      syncBuiltinESMExports();
      try {
        await assert.rejects(registerChange(root, { id: ID }), (error) => {
          assert.equal(error.code, 'CHANGE_DOC_STALE');
          assert.equal(error.details.doc, 'design');
          if (revert) assert.deepEqual(error.details.paths, [`changes/${ID}/design.md`]);
          return true;
        });
      } finally {
        t.mock.restoreAll();
        syncBuiltinESMExports();
      }
      assert.equal(reads >= 2, true);
      assert.deepEqual((await ok(root, 'status')).tasks, []);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test('register works with a skipped design', async () => {
  const root = await fixtureProject();
  try {
    await approve(root, 'brief', (await status(root)).documents.brief.digest);
    await ok(root, 'change', 'skip', '--id', ID, '--doc', 'design', '--by', 'op', '--reason', 'small');
    await approve(root, 'slices', (await status(root)).documents.slices.digest);
    const result = await ok(root, 'change', 'register', '--id', ID);
    assert.equal(result.registered.length, 6);
    assert.equal(result.stage, 'build');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('register warns, without refusing, when a declared dependency mount is missing', async () => {
  const root = await fixtureProject();
  try {
    const checksPath = join(root, 'changes', ID, 'slices/s1/checks.json');
    const manifest = JSON.parse(await readFile(checksPath, 'utf8'));
    manifest.dependencyMounts = ['node_modules'];
    await writeFile(checksPath, JSON.stringify(manifest));
    await approveAll(root);
    const result = await ok(root, 'change', 'register', '--id', ID);
    assert.equal(result.registered.length, 6);
    const warning = result.warnings.find((item) => item.code === 'DEPENDENCY_MOUNT_MISSING');
    assert.equal(warning.taskId, 'broker-s1');
    assert.match(warning.message, /dependencies are not installed: the folder node_modules is missing/u);
    assert.equal(result.warnings.filter((item) => item.code === 'DEPENDENCY_MOUNT_MISSING').length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('register: all slices become tasks in dependency order, rerun is a no-op, tasks stay unapproved', async () => {
  const root = await fixtureProject();
  try {
    await approveAll(root);
    const result = await ok(root, 'change', 'register', '--id', ID);
    assert.deepEqual(result.registered, ['broker-s1', 'broker-s2', 'broker-s3', 'broker-s4', 'broker-s5a', 'broker-s5b']);
    assert.deepEqual(result.alreadyRegistered, []);
    assert.equal(result.stage, 'build');
    const state = JSON.parse(await readFile(join(root, '.tinysdd/runs/controller.json'), 'utf8'));
    for (const id of result.registered) {
      assert.equal(state.tasks[id].feature, ID);
      assert.equal(state.tasks[id].approval, undefined);
      assert.equal(state.tasks[id].brief, `.tinysdd/tasks/${id}.md`);
    }
    assert.deepEqual(state.tasks['broker-s5b'].dependsOn, ['broker-s5a']);
    assert.deepEqual(state.changeApprovals[ID].slices.kind, 'approved');
    // The materialized brief is the exact slice brief.
    assert.equal(await readFile(join(root, '.tinysdd/tasks/broker-s1.md'), 'utf8'), await readFile(join(root, 'changes', ID, 'slices/s1/brief.md'), 'utf8'));

    const status2 = await ok(root, 'status', '--feature', ID);
    assert.equal(status2.tasks.length, 6);
    assert.equal(status2.tasks.every((task) => task.status !== 'accepted' && task.status !== 'ready'), true);

    const again = await ok(root, 'change', 'register', '--id', ID);
    assert.deepEqual(again.registered, []);
    assert.equal(again.alreadyRegistered.length, 6);
    const view = await status(root);
    assert.equal(view.stage, 'build');
    assert.equal(view.next, 'run-tasks');
    assert.deepEqual(view.registration.complete, true);

    // Editing the slices after registration stales the approval and leaves build.
    await writeFile(join(root, 'changes', ID, 'slices/s4/brief.md'), `${await readFile(join(root, 'changes', ID, 'slices/s4/brief.md'), 'utf8')}\nlater\n`);
    assert.equal((await status(root)).stage, 'slices');
    await refused(root, 'CHANGE_DOC_STALE', 'change', 'register', '--id', ID);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a slice already registered with a review-evidence entry: approve and register warn and name the fix (#301)', async () => {
  const root = await fixtureProject();
  try {
    await approveAll(root);
    await ok(root, 'change', 'register', '--id', ID);
    // Older state: the registered task already allows the review path.
    const statePath = join(root, '.tinysdd/runs/controller.json');
    const state = JSON.parse(await readFile(statePath, 'utf8'));
    state.tasks['broker-s1'].allow = [...state.tasks['broker-s1'].allow, 'docs/reviews/s1.md'].sort();
    await writeFile(statePath, JSON.stringify(state));
    const sliceJson = join(root, 'changes', ID, 'slices/s1/slice.json');
    const original = JSON.parse(await readFile(sliceJson, 'utf8'));
    await writeFile(sliceJson, JSON.stringify({ ...original, implementationFiles: [...original.implementationFiles, 'docs/reviews/s1.md'] }));
    const approved = await approve(root, 'slices', (await status(root)).documents.slices.digest);
    const warning = (list) => list.find((item) => item.code === 'REVIEW_PATH_IN_SLICE');
    assert.match(warning(approved.warnings ?? []).message, /task update --allow/u, JSON.stringify(approved));
    assert.match(warning(approved.warnings ?? []).message, /docs\/reviews\/s1\.md/u);
    const registered = await ok(root, 'change', 'register', '--id', ID);
    assert.match(warning(registered.warnings ?? []).message, /task update --allow/u, JSON.stringify(registered));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('register: a task id owned by another feature is a conflict and nothing is registered', async () => {
  const root = await fixtureProject();
  try {
    await approveAll(root);
    await writeFile(join(root, 'brief.md'), '# b\n');
    await addTask(root, { id: 'broker-s3', feature: 'other', brief: 'brief.md', allow: ['src/x.mjs'] });
    const conflict = await refused(root, 'CHANGE_TASK_CONFLICT', 'change', 'register', '--id', ID);
    assert.equal(conflict.details.taskId, 'broker-s3');
    const state = JSON.parse(await readFile(join(root, '.tinysdd/runs/controller.json'), 'utf8'));
    assert.deepEqual(Object.keys(state.tasks), ['broker-s3']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('stage accepted: derived from the existing feature acceptance event', async () => {
  const root = await fixtureProject();
  const previous = process.env[FEATURE_INTEGRATION_TEST_ENV];
  process.env[FEATURE_INTEGRATION_TEST_ENV] = '1';
  try {
    await approveAll(root);
    const registered = await ok(root, 'change', 'register', '--id', ID);
    await writeFile(join(root, '.tinysdd', 'config.json'), JSON.stringify({
      schemaVersion: 1,
      workers: {},
      featureIntegration: { argv: ['node', 'tests/feature-integration.test.mjs'], testPaths: ['tests/feature-integration.test.mjs'], entrypoints: ['src/entrypoint.mjs'] },
    }));
    for (const id of registered.registered.slice().reverse()) await closeTask(root, { id, by: 'operator', reason: 'retired for the acceptance window' });
    assert.equal((await status(root)).stage, 'build');
    await acceptFeature(root, {
      feature: ID,
      by: 'operator',
      reason: 'accepted',
      integrationProtectedPaths: ['tests/feature-integration.test.mjs'],
      integrationRunner: async () => ({ exitCode: 0, signal: null, timedOut: false, durationMs: 1 }),
    });
    const view = await status(root);
    assert.equal(view.stage, 'accepted');
    assert.equal(view.acceptance.by, 'operator');
    const list = await ok(root, 'change', 'list');
    assert.equal(list.changes[0].stage, 'accepted');
    assert.equal(list.changes[0].accepted, true);
  } finally {
    if (previous === undefined) delete process.env[FEATURE_INTEGRATION_TEST_ENV];
    else process.env[FEATURE_INTEGRATION_TEST_ENV] = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test('change list: empty, ordered, skips changes/archive, reports a broken change instead of failing', async () => {
  const root = await emptyProject();
  try {
    assert.deepEqual(await ok(root, 'change', 'list'), { schemaVersion: 1, changes: [] });
    await ok(root, 'change', 'new', '--id', 'zeta', '--title', 'Zeta');
    await ok(root, 'change', 'new', '--id', 'alpha', '--title', 'Alpha');
    await mkdir(join(root, 'changes', 'archive', 'old'), { recursive: true });
    await writeFile(join(root, 'changes', 'notes.txt'), 'not a change\n');
    await mkdir(join(root, 'changes', 'no-descriptor'));
    await mkdir(join(root, 'changes', 'bad-json'));
    await writeFile(join(root, 'changes/bad-json/change.json'), '{ nope');
    await mkdir(join(root, 'changes', 'wrong-id'));
    await writeFile(join(root, 'changes/wrong-id/change.json'), JSON.stringify({ id: 'something-else' }));
    await mkdir(join(root, 'changes', 'linked'));
    await writeFile(join(root, 'outside.md'), 'outside\n');
    await writeFile(join(root, 'changes/linked/change.json'), JSON.stringify({ id: 'linked', slices: [] }));
    await symlink(join(root, 'outside.md'), join(root, 'changes/linked/proposal.md'));
    await mkdir(join(root, 'changes', 'Not_A_Slug'));
    const list = await ok(root, 'change', 'list');
    assert.deepEqual(list.changes.map((item) => item.id), ['Not_A_Slug', 'alpha', 'bad-json', 'linked', 'no-descriptor', 'wrong-id', 'zeta']);
    const byId = Object.fromEntries(list.changes.map((item) => [item.id, item]));
    assert.equal(byId.alpha.valid, true);
    assert.equal(byId.alpha.stage, 'idea');
    assert.equal(byId.alpha.title, 'Alpha');
    assert.equal(byId.alpha.next, 'write-brief');
    assert.deepEqual(byId.alpha.documents.brief, { state: 'missing', digest: null, approval: null, skip: null });
    assert.equal(byId.alpha.accepted, false);
    assert.deepEqual(Object.keys(byId.alpha).sort(), ['accepted', 'documents', 'id', 'next', 'stage', 'title', 'valid']);
    assert.equal(byId['bad-json'].valid, false);
    assert.equal(byId['bad-json'].error.code, 'CHANGE_INVALID');
    assert.equal(byId['bad-json'].stage, null);
    assert.equal(byId['no-descriptor'].error.code, 'CHANGE_INVALID');
    assert.equal(byId['wrong-id'].error.code, 'CHANGE_ID_MISMATCH');
    assert.equal(byId.linked.error.code, 'SYMLINK_PATH');
    assert.equal(byId.Not_A_Slug.error.code, 'INVALID_CHANGE_ID');
    assert.match(byId['bad-json'].error.message, /not valid JSON/u);
    for (const item of list.changes.filter((entry) => !entry.valid)) assert.deepEqual(Object.keys(item).sort(), ['error', 'id', 'stage', 'title', 'valid']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('change list does not need .tinysdd and writes nothing', async () => {
  const root = await mkdtemp(join(CANONICAL_TMP, 'tinysdd-change-stages-'));
  try {
    assert.deepEqual(await ok(root, 'change', 'list'), { schemaVersion: 1, changes: [] });
    assert.deepEqual(await readdir(root), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('controller state: files without changeApprovals stay valid; the field survives other writes; a malformed one is refused', async () => {
  const root = await emptyProject();
  try {
    const statePath = join(root, '.tinysdd/runs/controller.json');
    const old = JSON.parse(await readFile(statePath, 'utf8').catch(() => '{"schemaVersion":1,"tasks":{},"updatedAt":"2026-01-01T00:00:00.000Z"}'));
    assert.equal(old.changeApprovals, undefined);
    await mkdir(join(root, '.tinysdd/runs'), { recursive: true });
    await writeFile(statePath, JSON.stringify({ schemaVersion: 1, tasks: {}, updatedAt: '2026-01-01T00:00:00.000Z' }));
    assert.deepEqual((await ok(root, 'status')).tasks, []);
    await ok(root, 'change', 'new', '--id', 'feat', '--title', 'Feat');
    await writeFile(join(root, 'changes/feat/proposal.md'), '# p\n');
    await approve(root, 'brief', (await status(root, 'feat')).documents.brief.digest, 'feat');
    await writeFile(join(root, 'brief.md'), '# b\n');
    await addTask(root, { id: 'plain', brief: 'brief.md', allow: ['src/a.mjs'] });
    const after = JSON.parse(await readFile(statePath, 'utf8'));
    assert.equal(after.changeApprovals.feat.brief.kind, 'approved');
    assert.ok(after.tasks.plain);

    after.changeApprovals.feat.brief.digest = 'short';
    await writeFile(statePath, JSON.stringify(after));
    await refused(root, 'STATE_MALFORMED', 'status');
    after.changeApprovals.feat.brief = { kind: 'approved', digest: ZERO, by: 'op', approvedAt: 'now', extra: true };
    await writeFile(statePath, JSON.stringify(after));
    await refused(root, 'STATE_MALFORMED', 'status');
    after.changeApprovals = { feat: { notes: {} } };
    await writeFile(statePath, JSON.stringify(after));
    await refused(root, 'STATE_MALFORMED', 'status');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('an existing task approval stays fresh beside changeApprovals: a state file without the field keeps the task ready after a change document is approved', async () => {
  const root = await emptyProject();
  try {
    await writeFile(join(root, 'brief.md'), '# b\n');
    await addTask(root, { id: 'plain', brief: 'brief.md', allow: ['src/a.mjs'] });
    await approveTask(root, { id: 'plain', by: 'operator', reason: 'reviewed' });
    const statePath = join(root, '.tinysdd/runs/controller.json');
    const before = JSON.parse(await readFile(statePath, 'utf8'));
    assert.equal(before.changeApprovals, undefined);
    const taskBefore = (await ok(root, 'status')).tasks.find((task) => task.id === 'plain');
    assert.equal(taskBefore.status, 'ready');
    assert.equal(taskBefore.approval.current, true);

    await ok(root, 'change', 'new', '--id', 'feat', '--title', 'Feat');
    await writeFile(join(root, 'changes/feat/proposal.md'), '# p\n');
    await approve(root, 'brief', (await status(root, 'feat')).documents.brief.digest, 'feat');

    const after = JSON.parse(await readFile(statePath, 'utf8'));
    assert.equal(after.changeApprovals.feat.brief.kind, 'approved');
    assert.deepEqual(after.tasks.plain, before.tasks.plain);
    const taskAfter = (await ok(root, 'status')).tasks.find((task) => task.id === 'plain');
    assert.equal(taskAfter.status, 'ready');
    assert.equal(taskAfter.approval.current, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('an approval record for files that no longer exist reads as missing', async () => {
  const root = await emptyProject();
  try {
    await ok(root, 'change', 'new', '--id', 'feat', '--title', 'Feat');
    await writeFile(join(root, 'changes/feat/proposal.md'), '# p\n');
    await approve(root, 'brief', (await status(root, 'feat')).documents.brief.digest, 'feat');
    await rm(join(root, 'changes/feat/proposal.md'));
    const view = await status(root, 'feat');
    assert.equal(view.documents.brief.state, 'missing');
    assert.equal(view.stage, 'idea');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('human output for the stage commands is short and never JSON', async () => {
  const root = await emptyProject();
  try {
    const run = (...args) => exec(process.execPath, [cli, '--project', root, ...args], { env: { ...process.env, TYPESAFE_API_KEY: 'stub' } });
    assert.match((await run('change', 'new', '--id', 'feat', '--title', 'Feat')).stdout, /Created change feat/u);
    await writeFile(join(root, 'changes/feat/proposal.md'), '# p\n');
    assert.match((await run('change', 'list')).stdout, /feat: brief - Feat \(brief draft, design missing, slices missing\)/u);
    const out = (await run('change', 'status', '--id', 'feat')).stdout;
    assert.match(out, /stage brief, next approve-brief/u);
    assert.match(out, /brief: draft [a-f0-9]{64}/u);
    await assert.rejects(run('change', 'approve', '--id', 'feat', '--doc', 'brief', '--by', 'op', '--digest', ZERO), (error) => /ERROR \[CHANGE_DIGEST_MISMATCH\]/u.test(error.stderr));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
