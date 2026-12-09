import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { fingerprintOutside, outsideChanges } from './guard.js';

const ALLOWED = ['changes/login/', 'docs/reviews/features/'];

function repo(): string {
  const root = makeTempDir();
  execFileSync('git', ['init', '-q'], { cwd: root });
  writeFileSync(join(root, 'a.txt'), 'a');
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=t', 'commit', '-q', '-m', 'one'], { cwd: root });
  mkdirSync(join(root, 'changes', 'login'), { recursive: true });
  return root;
}

async function changes(root: string, act: () => void): Promise<string[]> {
  const before = await fingerprintOutside(root, ALLOWED);
  act();
  const after = await fingerprintOutside(root, ALLOWED);
  assert.ok(before.ok && after.ok);
  return outsideChanges(before.value, after.value);
}

describe('the outside-write guard', () => {
  it('sees nothing for writes inside the allowed folders', async () => {
    const root = repo();
    assert.deepEqual(await changes(root, () => {
      writeFileSync(join(root, 'changes', 'login', 'proposal.md'), 'x');
      mkdirSync(join(root, 'docs', 'reviews', 'features', 'login'), { recursive: true });
      writeFileSync(join(root, 'docs', 'reviews', 'features', 'login', 'brief-round-1.md'), 'r');
    }), []);
  });

  it("does not take the daemon's own usage ledger for the writer's doing, whether the project ignores it or not", async () => {
    const root = repo();
    assert.deepEqual(await changes(root, () => {
      mkdirSync(join(root, '.tinysdd', 'runs'), { recursive: true });
      writeFileSync(join(root, '.tinysdd', 'runs', 'usage.jsonl'), '{}\n');
    }), []);
    assert.deepEqual(await changes(root, () => {
      writeFileSync(join(root, '.tinysdd', 'runs', 'other.json'), '{}');
    }), ['.tinysdd/runs/other.json']);
  });

  it('names a modified tracked file, a new file, a deleted file and a file changed twice', async () => {
    const root = repo();
    writeFileSync(join(root, 'b.txt'), 'b');
    assert.deepEqual(await changes(root, () => {
      writeFileSync(join(root, 'a.txt'), 'changed');
      writeFileSync(join(root, 'new.txt'), 'n');
      writeFileSync(join(root, 'b.txt'), 'b2');
    }), ['a.txt', 'b.txt', 'new.txt']);
    assert.deepEqual(await changes(root, () => {
      rmSync(join(root, 'new.txt'));
    }), ['new.txt']);
  });

  it('does not name a sibling folder that merely starts with an allowed name', async () => {
    const root = repo();
    assert.deepEqual(await changes(root, () => {
      mkdirSync(join(root, 'changes', 'login-other'), { recursive: true });
      writeFileSync(join(root, 'changes', 'login-other', 'x.md'), 'x');
    }), ['changes/login-other/x.md']);
  });

  it('refuses to guess when the project is not a git repository', async () => {
    const result = await fingerprintOutside(makeTempDir(), ALLOWED);
    assert.ok(!result.ok);
    assert.equal(result.error.code, 'FEATURE_GUARD_UNAVAILABLE');
  });
});
