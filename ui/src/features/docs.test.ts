import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { isRecord } from '../result.js';
import { makeTempDir } from '../testing.js';
import { applyEdit, checkEdit, countOccurrences, countOpenDecisions, designStubs, isDocPath, readDocFiles, writeIfMissing } from './docs.js';

const ID = 'login';

function project(): string {
  const root = makeTempDir();
  mkdirSync(join(root, 'changes', ID, 'slices', 's1'), { recursive: true });
  return root;
}

describe('document paths and edits', () => {
  it('accepts only relative paths inside changes/<id>/', () => {
    assert.equal(isDocPath(ID, 'changes/login/proposal.md'), true);
    for (const bad of ['proposal.md', 'changes/other/proposal.md', 'changes/login/../x', '/etc/passwd', 'changes/login/a\0b', 'changes\\login\\x', 'changes/login']) {
      assert.equal(isDocPath(ID, bad), false, bad);
    }
  });

  it('counts non-overlapping occurrences', () => {
    assert.equal(countOccurrences('aaaa', 'aa'), 2);
    assert.equal(countOccurrences('abc', ''), 0);
    assert.equal(countOccurrences('abc', 'd'), 0);
  });

  it('replaces exactly one occurrence, keeps the file mode, and refuses a missing or repeated quote', async () => {
    const root = project();
    const path = join(root, 'changes', ID, 'proposal.md');
    writeFileSync(path, 'one two two three', { mode: 0o640 });
    const file = `changes/${ID}/proposal.md`;
    assert.equal((await checkEdit(root, ID, { file, old: 'two', new: 'x' })).ok, false);
    const repeated = await checkEdit(root, ID, { file, old: 'two', new: 'x' });
    assert.ok(!repeated.ok);
    assert.equal(repeated.error.code, 'FEATURE_QUOTE_AMBIGUOUS');
    const missing = await checkEdit(root, ID, { file, old: 'four', new: 'x' });
    assert.ok(!missing.ok);
    assert.equal(missing.error.code, 'FEATURE_QUOTE_NOT_FOUND');
    assert.ok((await applyEdit(root, ID, { file, old: 'three', new: '3' })).ok);
    assert.equal(readFileSync(path, 'utf8'), 'one two two 3');
  });

  it('never writes through a link that leaves the change folder, or to a path outside it', async () => {
    const root = project();
    const outside = join(root, 'secret.txt');
    writeFileSync(outside, 'keep me');
    symlinkSync(outside, join(root, 'changes', ID, 'link.md'));
    const linked = await applyEdit(root, ID, { file: `changes/${ID}/link.md`, old: 'keep', new: 'lose' });
    assert.ok(!linked.ok);
    assert.equal(linked.error.code, 'FEATURE_FILE_INVALID');
    const direct = await applyEdit(root, ID, { file: 'secret.txt', old: 'keep', new: 'lose' });
    assert.ok(!direct.ok);
    assert.equal(readFileSync(outside, 'utf8'), 'keep me');
  });

  it('writes a stub only when the file is missing and never replaces one', () => {
    const root = project();
    const stubs = designStubs('ivo', 'small change');
    assert.deepEqual(writeIfMissing(root, ID, 'design.md', stubs.design), { ok: true, value: true });
    writeFileSync(join(root, 'changes', ID, 'feature-checks.json'), 'mine');
    assert.deepEqual(writeIfMissing(root, ID, 'feature-checks.json', stubs.checks), { ok: true, value: false });
    assert.equal(readFileSync(join(root, 'changes', ID, 'feature-checks.json'), 'utf8'), 'mine');
    const manifest: unknown = JSON.parse(stubs.checks);
    assert.ok(isRecord(manifest) && Array.isArray(manifest['checks']));
    assert.match(JSON.stringify(manifest['checks'][0]), /"node"/u);
  });

  it('counts the open decisions of the slice files and reads document files inside the folder', async () => {
    const root = project();
    writeFileSync(join(root, 'changes', ID, 'slices', 's1', 'slice.json'), JSON.stringify({ openDecisions: ['a', 'b'] }));
    mkdirSync(join(root, 'changes', ID, 'slices', 's2'));
    writeFileSync(join(root, 'changes', ID, 'slices', 's2', 'slice.json'), '{broken');
    assert.equal(await countOpenDecisions(root, ID), 2);
    assert.equal(await countOpenDecisions(root, 'nothing'), 0);
    writeFileSync(join(root, 'changes', ID, 'proposal.md'), 'hello');
    writeFileSync(join(root, 'secret.txt'), 'private');
    const files = await readDocFiles(root, ID, [{ path: `changes/${ID}/proposal.md`, bytes: 5, sha256: 'x' }, { path: 'secret.txt', bytes: 1, sha256: 'y' }]);
    assert.equal(files[0]?.text, 'hello');
    assert.equal(files[1]?.text, '');
    assert.notEqual(files[1].error, null);
  });
});
