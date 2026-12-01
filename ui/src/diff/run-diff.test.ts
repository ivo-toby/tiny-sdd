import assert from 'node:assert/strict';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { writeDiffRun } from './fixtures.js';
import { readLines } from './lines.js';
import { diffOfRun } from './run-diff.js';

const FIRST = 'worker-2026-12-01T10-00-00-000Z-aaaa1111';
const SECOND = 'worker-2026-12-01T11-00-00-000Z-bbbb2222';
const ORPHAN = 'worker-2026-12-01T13-00-00-000Z-dddd4444';
const LONE = 'worker-2026-12-01T14-00-00-000Z-eeee5555';

const BASE = { 'src/a.ts': 'one\ntwo\nthree\n', 'src/keep.ts': 'keep\n', 'README.md': 'readme\n' };
const AFTER_FIRST = { ...BASE, 'src/a.ts': 'one\nTWO\nthree\n', 'src/new.ts': 'export {};\n' };
const AFTER_SECOND = { ...AFTER_FIRST, 'src/a.ts': 'one\nTWO\nthree\nfour\n', 'src/stray.txt': 'oops\n' };

function projectWithRuns(): string {
  const project = join(makeTempDir(), 'p');
  mkdirSync(join(project, '.tinysdd', 'runs'), { recursive: true });
  writeDiffRun(project, FIRST, { before: BASE, after: AFTER_FIRST, allowed: ['src/a.ts', 'src/new.ts'] });
  writeDiffRun(project, SECOND, { before: AFTER_FIRST, after: AFTER_SECOND, baseRun: FIRST, allowed: ['src/a.ts', 'src/new.ts'] });
  writeDiffRun(project, ORPHAN, { before: AFTER_SECOND, after: { ...AFTER_SECOND, 'src/a.ts': 'x\n' }, baseRun: 'worker-2026-12-01T09-00-00-000Z-gone0000' });
  writeDiffRun(project, LONE, { before: BASE, after: { ...BASE, 'README.md': 'changed\n' }, patch: null, allowed: null });
  return project;
}

function paths(data: Awaited<ReturnType<typeof diffOfRun>>): string[] {
  assert.ok(data.ok, data.ok ? '' : data.error.message);
  return data.value.set?.files.map((file) => file.path) ?? [];
}

describe('diffOfRun', () => {
  let project = '';
  before(() => {
    project = projectWithRuns();
  });

  it('shows a first run from its patch.diff, with the scope of each path', async () => {
    const data = await diffOfRun(project, FIRST, 'run');
    assert.ok(data.ok);
    assert.deepEqual([data.value.source, data.value.baseRunId, data.value.chain, data.value.taskId, data.value.unavailable], ['patch', null, [FIRST], 'T-002', null]);
    assert.deepEqual(data.value.set?.files.map((file) => [file.path, file.status, file.scope, file.added, file.removed]), [['src/a.ts', 'modified', 'allowed', 1, 1], ['src/new.ts', 'added', 'allowed', 1, 0]]);
  });

  it("shows a revision's own delta against the run it builds on, and says which", async () => {
    const data = await diffOfRun(project, SECOND, 'run');
    assert.ok(data.ok);
    assert.equal(data.value.baseRunId, FIRST);
    assert.deepEqual(data.value.chain, [FIRST, SECOND]);
    assert.deepEqual(data.value.set?.files.map((file) => [file.path, file.scope, file.added, file.removed]), [
      ['src/a.ts', 'allowed', 1, 0],
      ['src/stray.txt', 'outside', 1, 0],
    ]);
  });

  it('builds the whole-task change of a revision from the first run start to the last run end', async () => {
    const data = await diffOfRun(project, SECOND, 'task');
    assert.ok(data.ok);
    assert.deepEqual([data.value.source, data.value.scope, data.value.unavailable], ['snapshots', 'task', null]);
    assert.deepEqual(data.value.set?.files.map((file) => [file.path, file.status, file.scope, file.added, file.removed]), [
      ['src/a.ts', 'modified', 'allowed', 2, 1],
      ['src/new.ts', 'added', 'allowed', 1, 0],
      ['src/stray.txt', 'added', 'outside', 1, 0],
    ]);
    assert.match(data.value.notes.join(' '), /retained workspaces of 2 runs/u);
  });

  it('gives the same answer for the whole task of a first run as for the run', async () => {
    const run = await diffOfRun(project, FIRST, 'run');
    const task = await diffOfRun(project, FIRST, 'task');
    assert.ok(run.ok && task.ok);
    assert.deepEqual(task.value.set, run.value.set);
  });

  it('says so, instead of guessing, when a run of the lineage is gone', async () => {
    const data = await diffOfRun(project, ORPHAN, 'task');
    assert.ok(data.ok);
    assert.deepEqual([data.value.set, data.value.source, data.value.unavailable?.code], [null, null, 'RUN_CHAIN_BROKEN']);
    assert.match(data.value.unavailable?.message ?? '', /gone0000/u);
    const own = await diffOfRun(project, ORPHAN, 'run');
    assert.deepEqual(paths(own), ['src/a.ts']);
  });

  it('says so when the whole-task change needs a snapshot that was not kept', async () => {
    const other = join(makeTempDir(), 'p');
    mkdirSync(join(other, '.tinysdd', 'runs'), { recursive: true });
    writeDiffRun(other, FIRST, { before: BASE, after: AFTER_FIRST, noSnapshots: true });
    writeDiffRun(other, SECOND, { before: AFTER_FIRST, after: AFTER_SECOND, baseRun: FIRST, noSnapshots: true });
    const data = await diffOfRun(other, SECOND, 'task');
    assert.ok(data.ok);
    assert.equal(data.value.unavailable?.code, 'SNAPSHOTS_MISSING');
  });

  it('computes a run without patch.diff from its own workspaces and marks the paths unknown without a packet list', async () => {
    const data = await diffOfRun(project, LONE, 'run');
    assert.ok(data.ok);
    assert.deepEqual([data.value.source, data.value.allowed], ['snapshots', null]);
    assert.deepEqual(data.value.set?.files.map((file) => [file.path, file.scope]), [['README.md', 'unknown']]);
    assert.match(data.value.notes.join(' '), /no usable patch\.diff/u);
  });

  it('computes the diff from workspaces when patch.diff is empty although files changed (patch too big)', async () => {
    const other = join(makeTempDir(), 'p');
    mkdirSync(join(other, '.tinysdd', 'runs'), { recursive: true });
    writeDiffRun(other, FIRST, { before: BASE, after: AFTER_FIRST, patch: '', patchTruncated: true });
    const data = await diffOfRun(other, FIRST, 'run');
    assert.ok(data.ok);
    assert.equal(data.value.source, 'snapshots');
  });

  it('fails with RUN_OUTPUT_MISSING when there is neither a patch nor workspaces, and RUN_NOT_FOUND for an unknown run', async () => {
    const other = join(makeTempDir(), 'p');
    mkdirSync(join(other, '.tinysdd', 'runs', FIRST), { recursive: true });
    const empty = await diffOfRun(other, FIRST, 'run');
    assert.ok(!empty.ok);
    assert.equal(empty.error.code, 'RUN_OUTPUT_MISSING');
    const missing = await diffOfRun(project, 'worker-2026-12-01T15-00-00-000Z-ffff6666', 'run');
    assert.ok(!missing.ok);
    assert.equal(missing.error.code, 'RUN_NOT_FOUND');
  });

  it('marks a file whose retained copy does not match its snapshot "unverified", and binary and huge files by name', async () => {
    const other = join(makeTempDir(), 'p');
    mkdirSync(join(other, '.tinysdd', 'runs'), { recursive: true });
    const huge = 'x\n'.repeat(200_000);
    writeDiffRun(other, FIRST, { before: { 'a.txt': 'a\n', 'b.bin': Buffer.from([0, 1]), 'huge.txt': huge, 'c.txt': 'c\n' }, after: { 'a.txt': 'A\n', 'b.bin': Buffer.from([0, 2]), 'huge.txt': `${huge}more\n`, 'c.txt': 'C\n' }, patch: null });
    writeFileSync(join(other, '.tinysdd', 'runs', FIRST, 'workspace-after', 'a.txt'), 'tampered\n');
    const data = await diffOfRun(other, FIRST, 'run');
    assert.ok(data.ok);
    assert.deepEqual(data.value.set?.files.map((file) => [file.path, file.hidden, file.added]), [['a.txt', 'unverified', null], ['b.bin', 'binary', null], ['c.txt', null, 1], ['huge.txt', 'too_large', null]]);
  });

  it('treats an allowed directory as covering what is under it, and never an outside prefix', async () => {
    const other = join(makeTempDir(), 'p');
    mkdirSync(join(other, '.tinysdd', 'runs'), { recursive: true });
    writeDiffRun(other, FIRST, { before: {}, after: { 'src/x.ts': 'x\n', 'src2/y.ts': 'y\n', 'srcfile': 'z\n' }, allowed: ['src/'] });
    const data = await diffOfRun(other, FIRST, 'run');
    assert.ok(data.ok);
    assert.deepEqual(data.value.set?.files.map((file) => [file.path, file.scope]), [['src/x.ts', 'allowed'], ['src2/y.ts', 'outside'], ['srcfile', 'outside']]);
  });

  it('marks a path outside the allowed files when the patch itself names a path with ".."', async () => {
    const other = join(makeTempDir(), 'p');
    mkdirSync(join(other, '.tinysdd', 'runs'), { recursive: true });
    writeDiffRun(other, FIRST, { before: {}, after: { 'a.txt': 'a\n' }, patch: 'diff --git a/../x b/../x\n--- a/../x\n+++ b/../x\n@@ -1 +1 @@\n-a\n+b\n', allowed: ['a.txt'] });
    const data = await diffOfRun(other, FIRST, 'run');
    assert.ok(data.ok);
    assert.deepEqual(data.value.set?.files.map((file) => [file.path, file.scope]), [['../x', 'outside']]);
  });
});

describe('containment of run files', () => {
  it('does not follow a symlinked run directory out of .tinysdd/runs', async () => {
    const root = makeTempDir();
    const project = join(root, 'p');
    mkdirSync(join(project, '.tinysdd', 'runs'), { recursive: true });
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(join(elsewhere, '.tinysdd', 'runs'), { recursive: true });
    writeDiffRun(elsewhere, FIRST, { before: {}, after: { 'a.txt': 'a\n' } });
    symlinkSync(join(elsewhere, '.tinysdd', 'runs', FIRST), join(project, '.tinysdd', 'runs', FIRST));
    assert.ok((await diffOfRun(elsewhere, FIRST, 'run')).ok, 'the run itself is readable where it really is');
    const data = await diffOfRun(project, FIRST, 'run');
    assert.ok(!data.ok);
    assert.equal(data.error.code, 'RUN_NOT_FOUND');
  });

  it('does not follow a symlinked .tinysdd/runs folder out of the project', async () => {
    const root = makeTempDir();
    const project = join(root, 'p');
    const outside = join(root, 'outside');
    mkdirSync(join(project, '.tinysdd'), { recursive: true });
    mkdirSync(join(outside, '.tinysdd', 'runs'), { recursive: true });
    writeDiffRun(outside, FIRST, { before: {}, after: { 'a.txt': 'a\n' } });
    symlinkSync(join(outside, '.tinysdd', 'runs'), join(project, '.tinysdd', 'runs'));
    assert.ok((await diffOfRun(outside, FIRST, 'run')).ok, 'the run itself is readable where it really is');
    const data = await diffOfRun(project, FIRST, 'run');
    assert.ok(!data.ok);
    assert.equal(data.error.code, 'RUN_NOT_FOUND');
  });

  it('refuses a patch.diff or workspace file that is a symlink out of the run folder', async () => {
    const root = makeTempDir();
    const project = join(root, 'p');
    mkdirSync(join(project, '.tinysdd', 'runs'), { recursive: true });
    const directory = writeDiffRun(project, FIRST, { before: { 'a.txt': 'a\n' }, after: { 'a.txt': 'b\n' } });
    writeFileSync(join(root, 'secret.txt'), 'secret\n');
    rmSync(join(directory, 'patch.diff'));
    symlinkSync(join(root, 'secret.txt'), join(directory, 'patch.diff'));
    rmSync(join(directory, 'workspace-after', 'a.txt'));
    symlinkSync(join(root, 'secret.txt'), join(directory, 'workspace-after', 'a.txt'));
    const data = await diffOfRun(project, FIRST, 'run');
    assert.ok(data.ok);
    assert.deepEqual(data.value.set?.files.map((file) => [file.path, file.hidden]), [['a.txt', 'unreadable']]);
    const lines = await readLines(project, { runId: FIRST, path: 'a.txt', from: 1, count: 10 });
    assert.ok(!lines.ok);
    assert.equal(lines.error.code, 'FILE_OUTSIDE_PROJECT');
  });
});

describe('readLines', () => {
  it('reads lines of the new side of a changed file, from a line, and says where the file ends', async () => {
    const project = projectWithRuns();
    const some = await readLines(project, { runId: SECOND, path: 'src/a.ts', from: 2, count: 2 });
    assert.ok(some.ok);
    assert.deepEqual([some.value.from, some.value.lines, some.value.eof], [2, ['TWO', 'three'], false]);
    const end = await readLines(project, { runId: SECOND, path: 'src/a.ts', from: 3, count: 50 });
    assert.ok(end.ok);
    assert.deepEqual([end.value.lines, end.value.eof], [['three', 'four'], true]);
  });

  it('serves a path an earlier run of the lineage changed, and nothing the lineage did not change', async () => {
    const project = projectWithRuns();
    const earlier = await readLines(project, { runId: SECOND, path: 'src/new.ts', from: 1, count: 5 });
    assert.ok(earlier.ok);
    for (const path of ['README.md', '../p/.tinysdd/runs', '/etc/passwd', 'src/../README.md', '', 'src//a.ts']) {
      const refused = await readLines(project, { runId: SECOND, path, from: 1, count: 5 });
      assert.ok(!refused.ok, path);
      assert.equal(refused.error.code, 'FILE_OUTSIDE_PROJECT', path);
    }
  });
});
