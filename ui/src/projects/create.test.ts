import assert from 'node:assert/strict';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { gitInit, makeDirectory } from './create.js';
import { checkGit } from './validate.js';

describe('makeDirectory', () => {
  it('creates a nested folder and accepts one that exists', () => {
    const path = join(makeTempDir(), 'a', 'b');
    assert.equal(makeDirectory(path).ok, true);
    assert.ok(statSync(path).isDirectory());
    assert.equal(makeDirectory(path).ok, true);
  });

  it('says what to do when the folder cannot be made', () => {
    const file = join(makeTempDir(), 'file');
    writeFileSync(file, 'x');
    const result = makeDirectory(join(file, 'sub'));
    assert.ok(!result.ok);
    assert.equal(result.error.code, 'PROJECT_CREATE_FAILED');
    assert.match(result.error.message, /permissions|pick another folder/);
  });
});

describe('gitInit', () => {
  it('makes a git work tree in an existing folder', async () => {
    const path = join(makeTempDir(), 'repo');
    mkdirSync(path);
    assert.deepEqual(await gitInit(path), { ok: true, value: undefined });
    assert.ok(existsSync(join(path, '.git')));
    assert.equal((await checkGit(path)).ok, true);
  });

  it('fails with GIT_INIT_FAILED and a hint where git cannot make the repository', async () => {
    const file = join(makeTempDir(), 'file');
    writeFileSync(file, 'x');
    const result = await gitInit(file);
    assert.ok(!result.ok);
    assert.equal(result.error.code, 'GIT_INIT_FAILED');
    assert.match(result.error.message, /Run "git init" there by hand/);
  });
});
