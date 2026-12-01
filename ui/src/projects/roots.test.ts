import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { checkInsideRoots, isInside, realPathWithTail } from './roots.js';

function layout(): { root: string; other: string } {
  const base = realpathSync(makeTempDir());
  const root = join(base, 'code');
  const other = join(base, 'elsewhere');
  mkdirSync(root);
  mkdirSync(other);
  return { root, other };
}

function refused(path: string, roots: readonly string[]): string {
  const result = checkInsideRoots(path, roots);
  assert.ok(!result.ok, `${path} should be refused`);
  return result.error.code;
}

describe('isInside', () => {
  it('is true for the root itself and below, false for a sibling with the same prefix', () => {
    assert.equal(isInside('/a/b', '/a/b'), true);
    assert.equal(isInside('/a/b', '/a/b/c/d'), true);
    assert.equal(isInside('/a/b', '/a/bc'), false);
    assert.equal(isInside('/a/b', '/a'), false);
  });
});

describe('checkInsideRoots', () => {
  it('accepts a folder below a root and the root itself', () => {
    const { root } = layout();
    assert.deepEqual(checkInsideRoots(join(root, 'app'), [root]), { ok: true, value: join(root, 'app') });
    assert.deepEqual(checkInsideRoots(root, [root]), { ok: true, value: root });
  });

  it('accepts a path that does not exist yet, however deep', () => {
    const { root } = layout();
    const deep = join(root, 'a', 'b', 'c');
    assert.deepEqual(checkInsideRoots(deep, [root]), { ok: true, value: deep });
  });

  it('refuses a path outside every root and one that climbs out with ..', () => {
    const { root, other } = layout();
    assert.equal(refused(other, [root]), 'PATH_OUTSIDE_ROOTS');
    assert.equal(refused(join(root, '..', 'elsewhere'), [root]), 'PATH_OUTSIDE_ROOTS');
    assert.equal(refused(`${root}/app/../../elsewhere/x`, [root]), 'PATH_OUTSIDE_ROOTS');
    assert.equal(refused(`${root}-sibling`, [root]), 'PATH_OUTSIDE_ROOTS');
  });

  it('accepts a path in any one of several roots', () => {
    const { root, other } = layout();
    assert.equal(checkInsideRoots(join(other, 'x'), [root, other]).ok, true);
  });

  it('refuses a symbolic link inside a root that leads out, also for a path that does not exist below it', () => {
    const { root, other } = layout();
    symlinkSync(other, join(root, 'escape'));
    assert.equal(refused(join(root, 'escape'), [root]), 'PATH_OUTSIDE_ROOTS');
    assert.equal(refused(join(root, 'escape', 'new', 'deeper'), [root]), 'PATH_OUTSIDE_ROOTS');
  });

  it('refuses a dangling symbolic link, because where it would land is unknown', () => {
    const { root, other } = layout();
    symlinkSync(join(other, 'not-there'), join(root, 'dangling'));
    assert.equal(refused(join(root, 'dangling'), [root]), 'PATH_OUTSIDE_ROOTS');
    assert.equal(refused(join(root, 'dangling', 'sub'), [root]), 'PATH_OUTSIDE_ROOTS');
  });

  it('accepts a symbolic link that stays inside the root and returns the real path', () => {
    const { root } = layout();
    mkdirSync(join(root, 'real'));
    symlinkSync(join(root, 'real'), join(root, 'alias'));
    assert.deepEqual(checkInsideRoots(join(root, 'alias', 'x'), [root]), { ok: true, value: join(root, 'real', 'x') });
  });

  it('works when the root itself is reached through a symbolic link', () => {
    const { root, other } = layout();
    symlinkSync(root, join(other, 'rootlink'));
    assert.equal(checkInsideRoots(join(other, 'rootlink', 'app'), [join(other, 'rootlink')]).ok, true);
    assert.equal(refused(join(other, 'rootlink', 'app'), [root]), 'PATH_OUTSIDE_ROOTS', 'a path that does not look like it is in the root is refused even if a link leads there');
    assert.deepEqual(checkInsideRoots(join(root, 'app'), [join(other, 'rootlink')]), { ok: true, value: join(root, 'app') });
  });

  it('refuses a relative path and a path with a NUL byte', () => {
    const { root } = layout();
    assert.equal(refused('code/app', [root]), 'INVALID_BODY');
    assert.equal(refused(`${root}/a\0b`, [root]), 'INVALID_BODY');
  });

  it('names the roots and the fix in the refusal', () => {
    const { root, other } = layout();
    const result = checkInsideRoots(other, [root]);
    assert.ok(!result.ok);
    assert.match(result.error.message, new RegExp(`${root}.*projectRoots`, 'u'));
  });

  it('treats a file in the way as inside the root; the later steps report it', () => {
    const { root } = layout();
    writeFileSync(join(root, 'file'), 'x');
    assert.deepEqual(checkInsideRoots(join(root, 'file', 'sub'), [root]), { ok: true, value: join(root, 'file', 'sub') });
  });
});

describe('realPathWithTail', () => {
  it('appends the missing part to the real path of the nearest existing ancestor', () => {
    const { root } = layout();
    assert.deepEqual(realPathWithTail(join(root, 'x', 'y')), { ok: true, value: join(root, 'x', 'y') });
  });
});
