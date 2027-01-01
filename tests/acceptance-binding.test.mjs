import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { acceptedPreparationChanges, addTask, approveTask, confirmationPlanFor, initProject, mutateControllerState, readControllerState, resolveTaskPacket } from '../src/controller.mjs';
import { sha256 } from '../src/fs-utils.mjs';
import { EVIDENCE, accept, rawState, statusOf, taskOf, writeFiles } from './helpers/acceptance-run.mjs';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../bin/tinysdd.mjs', import.meta.url));
const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const FIXTURE = join(REPO, 'examples', 'artifact-format');
const CANONICAL_TMP = await realpath(tmpdir());
const FEATURE = 'feat';
const CHANGE = `changes/${FEATURE}`;
const BASE_PREPARATION = [`${CHANGE}/change.json`, `${CHANGE}/proposal.md`, `${CHANGE}/design.md`, `${CHANGE}/feature-checks.json`, `${CHANGE}/deltas/d.json`];
const FEATURE_TEST = 'tests/feature.test.ts';
const CONTRACT = 'src/contract.ts';
const CONSTITUTION = 'docs/constitution.md';

// A feature with one folder per slice id. `folders` maps each id to its folder name.
async function featureProject(folders = { a: 'a', b: 'b', c: 'c' }) {
  const root = await mkdtemp(join(CANONICAL_TMP, 'tinysdd-binding-'));
  await initProject(root);
  const files = {
    [`${CHANGE}/change.json`]: `${JSON.stringify({ id: FEATURE })}\n`,
    [`${CHANGE}/proposal.md`]: '# Proposal\n',
    [`${CHANGE}/design.md`]: '# Design\n',
    [`${CHANGE}/feature-checks.json`]: '{"schemaVersion":1,"checks":[]}\n',
    [`${CHANGE}/deltas/d.json`]: '{}\n',
    [FEATURE_TEST]: 'feature test\n',
    [CONTRACT]: 'contract\n',
    [CONSTITUTION]: 'constitution\n',
    [EVIDENCE]: 'observed evidence\n',
  };
  for (const [id, folder] of Object.entries(folders)) files[`${CHANGE}/slices/${folder}/brief.md`] = `# Slice ${id}\n`;
  await writeFiles(root, files);
  return root;
}

// The preparation a registered slice binds: the change documents, every slice
// brief, the feature test, a protected contract and the constitution.
function preparationFor(folders, extra = []) {
  return [...BASE_PREPARATION, ...Object.values(folders).map((folder) => `${CHANGE}/slices/${folder}/brief.md`), FEATURE_TEST, CONTRACT, CONSTITUTION, ...extra];
}

async function register(root, folders, id, { dependsOn = [], extra = [] } = {}) {
  const preparation = preparationFor(folders, extra);
  await addTask(root, {
    id,
    feature: FEATURE,
    brief: `${CHANGE}/slices/${folders[id]}/brief.md`,
    allow: [`src/${id}.ts`],
    dependsOn,
    protect: [FEATURE_TEST, CONTRACT, ...preparation],
    preparation: preparation.map((path) => ({ path })),
  });
}

async function cleanup(root) {
  await rm(root, { recursive: true, force: true });
}

test('an edit to a sibling slice folder keeps an accepted slice accepted, and a dependent keeps its dependency binding', async () => {
  const folders = { a: 'a', b: 'b', c: 'c', d: 'd' };
  const root = await featureProject(folders);
  try {
    for (const id of ['a', 'b', 'c']) await register(root, folders, id);
    await accept(root, 'a');
    const acceptance = (await rawState(root)).tasks.a.review.acceptanceDigest;
    await register(root, folders, 'd', { dependsOn: ['a'] });
    await approveTask(root, { id: 'd', by: 'operator', reason: 'scope' });
    assert.equal(await statusOf(root, 'd'), 'ready');

    const sibling = `${CHANGE}/slices/b/brief.md`;
    const original = await readFile(join(root, sibling), 'utf8');
    await writeFile(join(root, sibling), '# Slice b, re-cut\n');
    assert.equal(await statusOf(root, 'a'), 'accepted');
    assert.equal((await rawState(root)).tasks.a.review.acceptanceDigest, acceptance);
    // The dependent is open and its approval binds b's brief, so it is stale; its dependency binding holds.
    const dependent = await taskOf(root, 'd');
    assert.equal(dependent.status, 'stale_approval');
    assert.deepEqual(dependent.blockedBy, []);
    assert.equal((await rawState(root)).tasks.d.approval.dependencyAcceptances.a, acceptance);

    // Deleting a sibling's bound file is a sibling change too.
    await rm(join(root, sibling));
    assert.equal(await statusOf(root, 'a'), 'accepted');
    await writeFile(join(root, sibling), original);
    assert.equal(await statusOf(root, 'a'), 'accepted');
    assert.equal((await taskOf(root, 'a')).staleAcceptance, undefined);
  } finally {
    await cleanup(root);
  }
});

test('an open approved task still gets stale_approval for the same sibling edit', async () => {
  const folders = { a: 'a', b: 'b', c: 'c' };
  const root = await featureProject(folders);
  try {
    for (const id of ['a', 'b', 'c']) await register(root, folders, id);
    await accept(root, 'a');
    await approveTask(root, { id: 'b', by: 'operator', reason: 'scope' });
    assert.equal(await statusOf(root, 'b'), 'ready');
    // c is a sibling of both a and b: a's acceptance holds, b's approval does not.
    await writeFile(join(root, `${CHANGE}/slices/c/brief.md`), '# Slice c, re-cut\n');
    assert.equal(await statusOf(root, 'a'), 'accepted');
    assert.equal(await statusOf(root, 'b'), 'stale_approval');
    assert.equal(await statusOf(root, 'c'), 'pending_approval');
  } finally {
    await cleanup(root);
  }
});

test('every shared document makes an accepted slice stale and confirmable, and a further edit makes it stale again', async () => {
  const folders = { a: 'a', b: 'b' };
  const root = await featureProject(folders);
  try {
    for (const id of ['a', 'b']) await register(root, folders, id);
    await accept(root, 'a');
    await approveTask(root, { id: 'b', by: 'operator', reason: 'scope' });
    await writeFile(join(root, `${CHANGE}/design.md`), '# Design, revised\n');
    let task = await taskOf(root, 'a');
    assert.equal(task.status, 'stale');
    assert.deepEqual(task.staleAcceptance, { confirmable: true, files: [{ path: `${CHANGE}/design.md`, kind: 'shared', confirmed: false }], reasons: [{ code: 'shared', path: `${CHANGE}/design.md` }] });
    // The open approval of b binds the design too, so it is stale as well.
    assert.equal((await taskOf(root, 'b')).status, 'stale_approval');

    // What `change confirm` records: the exact bytes the operator confirmed.
    const revised = Buffer.from('# Design, revised\n');
    const designRecord = { path: `${CHANGE}/design.md`, exists: true, bytes: revised.byteLength, sha256: sha256(revised) };
    await mutateControllerState(root, (state) => {
      state.tasks.a.review.documentConfirmation = { by: 'operator', confirmedAt: '2027-01-01T00:00:00.000Z', documents: { [designRecord.path]: designRecord } };
    });
    task = await taskOf(root, 'a');
    assert.equal(task.status, 'accepted');
    assert.equal(task.staleAcceptance, undefined);
    assert.deepEqual(task.review.documentConfirmation, { by: 'operator', confirmedAt: '2027-01-01T00:00:00.000Z', paths: [designRecord.path] });

    await writeFile(join(root, `${CHANGE}/design.md`), '# Design, revised again\n');
    task = await taskOf(root, 'a');
    assert.equal(task.status, 'stale');
    assert.equal(task.staleAcceptance.confirmable, true);
  } finally {
    await cleanup(root);
  }
});

test('a deleted shared document is stale and not confirmable', async () => {
  const folders = { a: 'a' };
  const root = await featureProject(folders);
  try {
    await register(root, folders, 'a');
    await accept(root, 'a');
    await rm(join(root, `${CHANGE}/design.md`));
    const task = await taskOf(root, 'a');
    assert.equal(task.status, 'stale');
    assert.deepEqual(task.staleAcceptance, { confirmable: false, files: [{ path: `${CHANGE}/design.md`, kind: 'other' }], reasons: [{ code: 'protected', path: `${CHANGE}/design.md` }] });
  } finally {
    await cleanup(root);
  }
});

test('changes that are never confirmable stale an accepted slice, alone or beside a shared document', async () => {
  const folders = { a: 'a', b: 'b' };
  const root = await featureProject(folders);
  try {
    for (const id of ['a', 'b']) await register(root, folders, id);
    await accept(root, 'a');
    const cases = [
      ['changed candidate file', 'src/a.ts', 'a edited\n'],
      ['own slice brief', `${CHANGE}/slices/a/brief.md`, '# Slice a, edited\n'],
      ['feature test', FEATURE_TEST, 'feature test, edited\n'],
      ['protected contract', CONTRACT, 'contract, edited\n'],
      ['constitution', CONSTITUTION, 'constitution, edited\n'],
    ];
    for (const [label, path, content] of cases) {
      const original = await readFile(join(root, path), 'utf8');
      await writeFile(join(root, path), content);
      const task = await taskOf(root, 'a');
      assert.equal(task.status, 'stale', label);
      assert.equal(task.staleAcceptance.confirmable, false, label);
      await writeFile(join(root, path), original);
      assert.equal(await statusOf(root, 'a'), 'accepted', `${label} restored`);
    }
    // A confirmable shared change does not make a candidate change confirmable.
    await writeFile(join(root, `${CHANGE}/design.md`), '# Design, revised\n');
    await writeFile(join(root, 'src/a.ts'), 'a edited\n');
    const combined = await taskOf(root, 'a');
    assert.equal(combined.status, 'stale');
    assert.equal(combined.staleAcceptance.confirmable, false);
  } finally {
    await cleanup(root);
  }
});

test('an ambiguous own folder (two siblings with identical briefs) keeps the strict rule', async () => {
  const folders = { a: 'x', b: 'y' };
  const root = await featureProject(folders);
  try {
    const same = '# Same brief\n';
    await writeFile(join(root, `${CHANGE}/slices/x/brief.md`), same);
    await writeFile(join(root, `${CHANGE}/slices/y/brief.md`), same);
    await register(root, folders, 'a');
    await register(root, folders, 'b');
    await accept(root, 'a');
    await writeFile(join(root, `${CHANGE}/slices/y/brief.md`), '# Slice b, re-cut\n');
    const task = await taskOf(root, 'a');
    assert.equal(task.status, 'stale');
    assert.equal(task.staleAcceptance.confirmable, false);
  } finally {
    await cleanup(root);
  }
});

test('folder names that share a prefix, nested files and a folder name that differs from the id', async () => {
  // Task a lives in folder alpha; alpha-two is a sibling whose name starts with alpha.
  const folders = { a: 'alpha', b: 'alpha-two' };
  const root = await featureProject(folders);
  try {
    const nested = `${CHANGE}/slices/alpha-two/sub/notes.md`;
    const stray = `${CHANGE}/slices/stray.md`;
    const otherChange = 'changes/feat-two/design.md';
    await writeFiles(root, { [nested]: 'nested note\n', [stray]: 'stray\n', [otherChange]: 'other change\n' });
    await register(root, folders, 'a', { extra: [nested, stray, otherChange] });
    await register(root, folders, 'b');
    await accept(root, 'a');

    // A nested file inside a sibling folder is not one of its four files: strict.
    await writeFile(join(root, nested), 'nested note, edited\n');
    assert.equal((await taskOf(root, 'a')).staleAcceptance.confirmable, false, 'nested file in a sibling folder');
    await writeFile(join(root, nested), 'nested note\n');
    assert.equal(await statusOf(root, 'a'), 'accepted', 'nested file restored');

    // The sibling's brief changed; its folder name shares a prefix with the own folder.
    await writeFile(join(root, `${CHANGE}/slices/alpha-two/brief.md`), '# Slice b, re-cut\n');
    assert.equal(await statusOf(root, 'a'), 'accepted', 'sibling whose name shares a prefix with the own folder');
    await writeFile(join(root, `${CHANGE}/slices/alpha-two/brief.md`), '# Slice b\n');

    // A bound file directly under slices/ belongs to no slice folder: strict.
    await writeFile(join(root, stray), 'stray, edited\n');
    assert.equal((await taskOf(root, 'a')).staleAcceptance.confirmable, false, 'a file directly under slices/');
    await writeFile(join(root, stray), 'stray\n');

    // A bound document of changes/feat-two is not a document of changes/feat.
    await writeFile(join(root, otherChange), 'other change, edited\n');
    assert.equal((await taskOf(root, 'a')).staleAcceptance.confirmable, false, 'a document of changes/feat-two');
    await writeFile(join(root, otherChange), 'other change\n');
    assert.equal(await statusOf(root, 'a'), 'accepted', 'restored');

    // The own folder is the one whose brief matched, whatever its name: alpha/brief.md is the own change.
    await writeFile(join(root, `${CHANGE}/slices/alpha/brief.md`), '# Slice a, edited\n');
    const own = await taskOf(root, 'a');
    assert.equal(own.status, 'stale');
    assert.equal(own.staleAcceptance.confirmable, false);
  } finally {
    await cleanup(root);
  }
});

test('a task without a feature keeps the strict rule', async () => {
  const folders = { a: 'a', b: 'b' };
  const root = await featureProject(folders);
  try {
    const preparation = preparationFor(folders);
    await addTask(root, {
      id: 'a',
      brief: `${CHANGE}/slices/a/brief.md`,
      allow: ['src/a.ts'],
      protect: [FEATURE_TEST, CONTRACT, ...preparation],
      preparation: preparation.map((path) => ({ path })),
    });
    await accept(root, 'a');
    await writeFile(join(root, `${CHANGE}/slices/b/brief.md`), '# Slice b, re-cut\n');
    assert.equal(await statusOf(root, 'a'), 'stale');
    assert.equal((await taskOf(root, 'a')).staleAcceptance.confirmable, false);
  } finally {
    await cleanup(root);
  }
});

test('a state file written before this change reads an accepted task the same way', async () => {
  const folders = { a: 'a', b: 'b' };
  const root = await featureProject(folders);
  try {
    await register(root, folders, 'a');
    await accept(root, 'a');
    // An acceptance from before this change has none of the new fields.
    const state = await rawState(root);
    assert.equal(state.tasks.a.review.documentConfirmation, undefined);
    assert.equal(state.tasks.a.review.verdict, 'accepted');
    await writeFile(join(root, '.tinysdd', 'runs', 'controller.json'), JSON.stringify(state));
    const task = await taskOf(root, 'a');
    assert.equal(task.status, 'accepted');
    assert.equal(task.staleAcceptance, undefined);
    assert.equal(task.review.current, true);
  } finally {
    await cleanup(root);
  }
});

test('a malformed documentConfirmation is refused in state', async () => {
  const folders = { a: 'a' };
  const root = await featureProject(folders);
  try {
    await register(root, folders, 'a');
    await accept(root, 'a');
    const design = `${CHANGE}/design.md`;
    // A confirmation records only files that existed when confirmed.
    await assert.rejects(mutateControllerState(root, (state) => {
      state.tasks.a.review.documentConfirmation = { by: 'operator', confirmedAt: '2027-01-01T00:00:00.000Z', documents: { [design]: { path: design, exists: false } } };
    }), { code: 'STATE_MALFORMED' });
    // A confirmation on a review that is not an acceptance is refused too.
    await assert.rejects(mutateControllerState(root, (state) => {
      state.tasks.a.review.verdict = 'revision';
      state.tasks.a.review.documentConfirmation = { by: 'operator', confirmedAt: '2027-01-01T00:00:00.000Z', documents: { [design]: { path: design, exists: true, bytes: 1, sha256: '0'.repeat(64) } } };
    }), { code: 'STATE_MALFORMED' });
  } finally {
    await cleanup(root);
  }
});


test('a changed cited excerpt stales an accepted slice and is never confirmable', async () => {
  const folders = { a: 'a' };
  const root = await featureProject(folders);
  try {
    await writeFiles(root, {
      'src/cited.ts': 'cited\n',
      'docs/context.json': `${JSON.stringify({ schemaVersion: 1, facts: [], resources: [{ path: 'src/cited.ts', startLine: 1, endLine: 1, purpose: 'the cited rule' }] })}\n`,
    });
    const preparation = preparationFor(folders);
    await addTask(root, {
      id: 'a',
      feature: FEATURE,
      brief: `${CHANGE}/slices/a/brief.md`,
      allow: ['src/a.ts'],
      context: 'docs/context.json',
      protect: [FEATURE_TEST, CONTRACT, ...preparation],
      preparation: preparation.map((path) => ({ path })),
    });
    await accept(root, 'a');
    assert.equal(await statusOf(root, 'a'), 'accepted');
    await writeFile(join(root, 'src/cited.ts'), 'cited, edited\n');
    const task = await taskOf(root, 'a');
    assert.equal(task.status, 'stale');
    assert.equal(task.staleAcceptance.confirmable, false);
    assert.deepEqual(task.staleAcceptance.files, []);
  } finally {
    await cleanup(root);
  }
});

// A <- B <- C: B depends on A and C depends on B. Once A is not current, neither B
// nor C may report a current acceptance, and C may not be dispatched.
async function buildChain(root, folders, { cAccepted, extraA = [] }) {
  await register(root, folders, 'a', { extra: extraA });
  await accept(root, 'a');
  await register(root, folders, 'b', { dependsOn: ['a'] });
  await accept(root, 'b');
  await register(root, folders, 'c', { dependsOn: ['b'] });
  if (cAccepted) await accept(root, 'c');
  else await approveTask(root, { id: 'c', by: 'operator', reason: 'scope' });
}

async function assertChainHeld(root, cAccepted, label) {
  assert.notEqual((await taskOf(root, 'a')).status, 'accepted', `${label}: a`);
  const b = await taskOf(root, 'b');
  assert.equal(b.status, 'blocked', `${label}: b`);
  assert.notEqual(b.review?.current, true, `${label}: b is not current`);
  const c = await taskOf(root, 'c');
  assert.equal(c.status, 'blocked', `${label}: c`);
  assert.notEqual(c.review?.current, true, `${label}: c is not current`);
  if (!cAccepted) {
    await assert.rejects(resolveTaskPacket(root, 'c'), { code: 'TASK_NOT_READY' }, `${label}: c is not dispatchable`);
  }
}

const CHAIN_SCENARIOS = [
  ['candidate file of a edited', async (root) => writeFile(join(root, 'src/a.ts'), 'a edited\n')],
  // The digest the acceptance recorded for a's evidence no longer matches; the files are untouched.
  ['changed evidence digest of a', async (root) => mutateControllerState(root, (state) => {
    state.tasks.a.review.evidenceDigest = '0'.repeat(64);
  })],
  ['unconfirmed shared change bound by a only', async (root) => writeFile(join(root, `${CHANGE}/deltas/only-a.json`), '{"edited":true}\n')],
  ['a reviewed as revision', async (root) => mutateControllerState(root, (state) => {
    state.tasks.a.review.verdict = 'revision';
    delete state.tasks.a.review.candidatePaths;
  })],
];

for (const cAccepted of [false, true]) {
  for (const [label, breakA] of CHAIN_SCENARIOS) {
    test(`a dependent of a broken acceptance is held back (${label}, c ${cAccepted ? 'accepted' : 'approved'})`, async () => {
      const folders = { a: 'a', b: 'b', c: 'c' };
      const root = await featureProject(folders);
      try {
        await writeFiles(root, { [`${CHANGE}/deltas/only-a.json`]: '{}\n' });
        await buildChain(root, folders, { cAccepted, extraA: [`${CHANGE}/deltas/only-a.json`] });
        assert.equal(await statusOf(root, 'c'), cAccepted ? 'accepted' : 'ready');
        await breakA(root);
        await assertChainHeld(root, cAccepted, label);
      } finally {
        await cleanup(root);
      }
    });
  }
}

test('a dependent of a dependency whose own dependency is stale is held back (grand-dependency)', async () => {
  const folders = { z: 'z', a: 'a', b: 'b', c: 'c' };
  const root = await featureProject(folders);
  try {
    await register(root, folders, 'z');
    await accept(root, 'z');
    await register(root, folders, 'a', { dependsOn: ['z'] });
    await accept(root, 'a');
    await register(root, folders, 'b', { dependsOn: ['a'] });
    await accept(root, 'b');
    await register(root, folders, 'c', { dependsOn: ['b'] });
    await approveTask(root, { id: 'c', by: 'operator', reason: 'scope' });
    await writeFile(join(root, 'src/z.ts'), 'z edited\n');
    assert.equal(await statusOf(root, 'z'), 'stale');
    assert.equal((await taskOf(root, 'a')).status, 'blocked');
    assert.notEqual((await taskOf(root, 'a')).review?.current, true);
    assert.equal((await taskOf(root, 'b')).status, 'blocked');
    assert.notEqual((await taskOf(root, 'b')).review?.current, true);
    assert.equal((await taskOf(root, 'c')).status, 'blocked');
    await assert.rejects(resolveTaskPacket(root, 'c'), { code: 'TASK_NOT_READY' });
  } finally {
    await cleanup(root);
  }
});

test('a sibling edit keeps a whole accepted chain accepted', async () => {
  const folders = { a: 'a', b: 'b', c: 'c', d: 'd' };
  const root = await featureProject(folders);
  try {
    await buildChain(root, folders, { cAccepted: true });
    await writeFile(join(root, `${CHANGE}/slices/d/brief.md`), '# Slice d, re-cut\n');
    for (const id of ['a', 'b', 'c']) assert.equal(await statusOf(root, id), 'accepted', id);
    assert.equal((await taskOf(root, 'c')).review.current, true);
  } finally {
    await cleanup(root);
  }
});

// Each shared document, alone, makes an accepted slice stale and confirmable, and its
// confirmation is what makes it current again.
for (const [label, path] of [
  ['change.json', `${CHANGE}/change.json`],
  ['proposal.md', `${CHANGE}/proposal.md`],
  ['design.md', `${CHANGE}/design.md`],
  ['feature-checks.json', `${CHANGE}/feature-checks.json`],
  ['a direct delta', `${CHANGE}/deltas/d.json`],
]) {
  test(`${label} is a shared document: stale and confirmable, and confirming it keeps the acceptance`, async () => {
    const folders = { a: 'a' };
    const root = await featureProject(folders);
    try {
      await register(root, folders, 'a');
      await accept(root, 'a');
      const edited = Buffer.from(`${label}, edited\n`);
      await writeFile(join(root, path), edited);
      const task = await taskOf(root, 'a');
      assert.equal(task.status, 'stale');
      assert.deepEqual(task.staleAcceptance, { confirmable: true, files: [{ path, kind: 'shared', confirmed: false }], reasons: [{ code: 'shared', path }] });
      await mutateControllerState(root, (state) => {
        state.tasks.a.review.documentConfirmation = { by: 'operator', confirmedAt: '2027-01-01T00:00:00.000Z', documents: { [path]: { path, exists: true, bytes: edited.byteLength, sha256: sha256(edited) } } };
      });
      assert.equal(await statusOf(root, 'a'), 'accepted');
    } finally {
      await cleanup(root);
    }
  });
}

test('a delta that is not a direct deltas/<name>.json is never confirmable', async () => {
  const folders = { a: 'a' };
  const root = await featureProject(folders);
  try {
    await writeFiles(root, { [`${CHANGE}/deltas/contract.mjs`]: 'contract\n', [`${CHANGE}/deltas/nested/x.json`]: '{}\n' });
    await register(root, folders, 'a', { extra: [`${CHANGE}/deltas/contract.mjs`, `${CHANGE}/deltas/nested/x.json`] });
    await accept(root, 'a');
    for (const path of [`${CHANGE}/deltas/contract.mjs`, `${CHANGE}/deltas/nested/x.json`]) {
      const original = await readFile(join(root, path), 'utf8');
      await writeFile(join(root, path), `${original}edited\n`);
      const task = await taskOf(root, 'a');
      assert.equal(task.status, 'stale', path);
      assert.deepEqual(task.staleAcceptance, { confirmable: false, files: [{ path, kind: 'other' }], reasons: [{ code: 'protected', path }] }, path);
      await writeFile(join(root, path), original);
    }
  } finally {
    await cleanup(root);
  }
});

test('a protected contract or feature test in a sibling folder stales an accepted slice and is never confirmable', async () => {
  const folders = { a: 'a', b: 'b' };
  const root = await featureProject(folders);
  try {
    const contract = `${CHANGE}/slices/b/contract.mjs`;
    const featureTest = `${CHANGE}/slices/b/feature.test.mjs`;
    await writeFiles(root, { [contract]: 'sibling contract\n', [featureTest]: 'feature test in a sibling folder\n' });
    await register(root, folders, 'a', { extra: [contract, featureTest] });
    await register(root, folders, 'b');
    await accept(root, 'a');
    for (const path of [contract, featureTest]) {
      const original = await readFile(join(root, path), 'utf8');
      await writeFile(join(root, path), 'edited\n');
      const task = await taskOf(root, 'a');
      assert.equal(task.status, 'stale', path);
      assert.equal(task.staleAcceptance.confirmable, false, path);
      assert.deepEqual(task.staleAcceptance.files, [{ path, kind: 'other' }], path);
      await writeFile(join(root, path), original);
    }
  } finally {
    await cleanup(root);
  }
});

test('a brief whose bytes match another bound file has no owner, so a sibling edit is strict', async () => {
  const folders = { a: 'a', b: 'b' };
  const root = await featureProject(folders);
  try {
    const notes = `${CHANGE}/notes.md`;
    await writeFiles(root, { [notes]: '# Slice a\n' });
    await register(root, folders, 'a', { extra: [notes] });
    await register(root, folders, 'b');
    await accept(root, 'a');
    await writeFile(join(root, `${CHANGE}/slices/b/brief.md`), '# Slice b, re-cut\n');
    const task = await taskOf(root, 'a');
    assert.equal(task.status, 'stale');
    assert.equal(task.staleAcceptance.confirmable, false);
  } finally {
    await cleanup(root);
  }
});

test("a task's own checks file is not a sibling file even inside a sibling folder", async () => {
  const folders = { a: 'a', b: 'b' };
  const root = await featureProject(folders);
  try {
    const checks = `${CHANGE}/slices/b/checks.json`;
    const manifest = { schemaVersion: 1, dependencyMounts: [], checks: [{ id: 'slice', argv: ['node', 'tests/slice.test.mjs'], criteria: ['C1'] }] };
    await writeFiles(root, { [checks]: `${JSON.stringify(manifest)}\n` });
    const preparation = preparationFor(folders, [checks]);
    await addTask(root, {
      id: 'a',
      feature: FEATURE,
      brief: `${CHANGE}/slices/a/brief.md`,
      checks,
      allow: ['src/a.ts'],
      protect: [FEATURE_TEST, CONTRACT, ...preparation],
      preparation: preparation.map((path) => ({ path })),
    });
    await accept(root, 'a');
    await writeFile(join(root, checks), `${JSON.stringify({ ...manifest, edited: true })}\n`);
    const task = await taskOf(root, 'a');
    assert.equal(task.status, 'stale');
    assert.equal(task.staleAcceptance.confirmable, false);
  } finally {
    await cleanup(root);
  }
});


// A registered slice's context and checks are copies under .tinysdd/tasks, and
// their sources can sit in a sibling's folder. The source is a preparation file
// of the slice, so an edit to it is the slice's own change, not a sibling's.
for (const kind of ['context', 'checks']) {
  test(`a registered slice's own ${kind} source in a sibling folder is its own: an edit stales it`, async () => {
    const folders = { a: 'a', b: 'b' };
    const root = await featureProject(folders);
    try {
      const source = `${CHANGE}/slices/b/${kind}.json`;
      const manifest = kind === 'context'
        ? { schemaVersion: 1, facts: [], resources: [{ path: CONTRACT, startLine: 1, endLine: 1, purpose: 'the contract' }] }
        : { schemaVersion: 1, dependencyMounts: [], checks: [{ id: 'slice', argv: ['node', 'tests/slice.test.mjs'], criteria: ['C1'] }] };
      const text = `${JSON.stringify(manifest)}\n`;
      await writeFiles(root, { [source]: text, [`.tinysdd/tasks/a.${kind}.json`]: text, 'tests/slice.test.mjs': 'slice\n' });
      const preparation = preparationFor(folders, [source]);
      await addTask(root, {
        id: 'a',
        feature: FEATURE,
        brief: `${CHANGE}/slices/a/brief.md`,
        allow: ['src/a.ts'],
        [kind]: `.tinysdd/tasks/a.${kind}.json`,
        protect: [FEATURE_TEST, CONTRACT, ...preparation],
        preparation: preparation.map((path) => ({ path })),
      });
      await accept(root, 'a');
      assert.equal(await statusOf(root, 'a'), 'accepted');
      // The copy is what the worker reads; the sibling folder's file is not a sibling's to edit here.
      await writeFile(join(root, source), `${text.trimEnd()}\n\n`);
      const task = await taskOf(root, 'a');
      assert.equal(task.status, 'stale');
      assert.equal(task.staleAcceptance.confirmable, false);
      assert.ok(task.staleAcceptance.reasons.some((reason) => reason.code === kind && reason.path === source));
    } finally {
      await cleanup(root);
    }
  });
}

// Small slices often have the same context or checks bytes. The file in the slice's own folder is the source then.
for (const kind of ['context', 'checks']) {
  test(`a sibling's ${kind} file with the same bytes is not the slice's own: only an edit to the own file stales it`, async () => {
    const folders = { a: 'a', b: 'b' };
    const root = await featureProject(folders);
    try {
      const own = `${CHANGE}/slices/a/${kind}.json`;
      const sibling = `${CHANGE}/slices/b/${kind}.json`;
      const manifest = kind === 'context'
        ? { schemaVersion: 1, facts: [], resources: [{ path: CONTRACT, startLine: 1, endLine: 1, purpose: 'the contract' }] }
        : { schemaVersion: 1, dependencyMounts: [], checks: [{ id: 'slice', argv: ['node', 'tests/slice.test.mjs'], criteria: ['C1'] }] };
      const text = `${JSON.stringify(manifest)}\n`;
      await writeFiles(root, { [own]: text, [sibling]: text, [`.tinysdd/tasks/a.${kind}.json`]: text, 'tests/slice.test.mjs': 'slice\n' });
      const preparation = preparationFor(folders, [own, sibling]);
      await addTask(root, {
        id: 'a',
        feature: FEATURE,
        brief: `${CHANGE}/slices/a/brief.md`,
        allow: ['src/a.ts'],
        [kind]: `.tinysdd/tasks/a.${kind}.json`,
        protect: [FEATURE_TEST, CONTRACT, ...preparation],
        preparation: preparation.map((path) => ({ path })),
      });
      await accept(root, 'a');
      await writeFile(join(root, sibling), `${text}\n`);
      assert.equal(await statusOf(root, 'a'), 'accepted');
      await writeFile(join(root, own), `${text}\n`);
      assert.equal(await statusOf(root, 'a'), 'stale');
    } finally {
      await cleanup(root);
    }
  });
}

test('the preparation an accepted task binds: a file the change adds is not a difference, a file it drops is named', async () => {
  const folders = { a: 'a', b: 'b' };
  const root = await featureProject(folders);
  try {
    await register(root, folders, 'a');
    await register(root, folders, 'b');
    await accept(root, 'a');
    const task = (await rawState(root)).tasks.a;
    const records = [];
    for (const entry of task.preparation) {
      const text = await readFile(join(root, entry.path), 'utf8');
      records.push({ path: entry.path, exists: true, bytes: Buffer.byteLength(text), sha256: sha256(text) });
    }
    assert.equal((await acceptedPreparationChanges(root, task, records)).ok, true, 'same bytes');
    const added = [...records, { path: 'src/added.ts', exists: false }];
    assert.equal((await acceptedPreparationChanges(root, task, added)).ok, true, 'a file the task does not bind');
    const dropped = records.filter((record) => record.path !== `${CHANGE}/design.md`);
    const result = await acceptedPreparationChanges(root, task, dropped);
    assert.equal(result.ok, false);
    assert.deepEqual(result.blocking.map((change) => change.path), [`${CHANGE}/design.md`]);
  } finally {
    await cleanup(root);
  }
});

test('one confirmation settles a whole accepted chain with a shared document, and a dependent of a refused slice is refused', async () => {
  const folders = { a: 'a', b: 'b' };
  const root = await featureProject(folders);
  try {
    await register(root, folders, 'a');
    await register(root, folders, 'b', { dependsOn: ['a'] });
    await accept(root, 'a');
    await accept(root, 'b');
    await writeFile(join(root, `${CHANGE}/design.md`), '# Design, revised\n');
    let plan = await confirmationPlanFor(root, await readControllerState(root), FEATURE);
    assert.deepEqual(plan.tasks.map((item) => item.id), ['a', 'b']);
    assert.deepEqual(plan.refused, []);

    // A candidate edit refuses a, so b (which depends on a) is refused too, with the dependency as its reason.
    await writeFile(join(root, 'src/a.ts'), 'edited candidate\n');
    plan = await confirmationPlanFor(root, await readControllerState(root), FEATURE);
    assert.deepEqual(plan.tasks, []);
    assert.deepEqual(plan.refused.map((item) => item.id), ['a', 'b']);
    const dependent = plan.refused.find((item) => item.id === 'b');
    assert.ok(dependent.reasons.some((reason) => reason.code === 'dependency' && reason.task === 'a'));
  } finally {
    await cleanup(root);
  }
});

test("an edit to a registered slice's own brief source is reported as brief, not as a protected path", async () => {
  const folders = { a: 'a', b: 'b' };
  const root = await featureProject(folders);
  try {
    // The registered brief is a copy; its source sits in the slice folder and is a preparation file.
    const source = `${CHANGE}/slices/a/brief.md`;
    const text = await readFile(join(root, source), 'utf8');
    await writeFiles(root, { '.tinysdd/tasks/a.md': text });
    const preparation = preparationFor(folders);
    await addTask(root, {
      id: 'a',
      feature: FEATURE,
      brief: '.tinysdd/tasks/a.md',
      allow: ['src/a.ts'],
      protect: [FEATURE_TEST, CONTRACT, ...preparation],
      preparation: preparation.map((path) => ({ path })),
    });
    await accept(root, 'a');
    await writeFile(join(root, source), `${text}\nre-cut\n`);
    const task = await taskOf(root, 'a');
    assert.equal(task.status, 'stale');
    assert.deepEqual(task.staleAcceptance.reasons, [{ code: 'brief', path: source }]);
  } finally {
    await cleanup(root);
  }
});
