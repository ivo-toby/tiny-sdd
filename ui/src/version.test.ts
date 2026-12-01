import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compareSemver, parseSemver, readOwnVersion } from './version.js';

function compare(a: string, b: string): number {
  const left = parseSemver(a);
  const right = parseSemver(b);
  assert.ok(left !== undefined && right !== undefined);
  return Math.sign(compareSemver(left, right));
}

describe('parseSemver', () => {
  it('reads a plain version', () => {
    assert.deepEqual(parseSemver('0.17.3'), { major: 0, minor: 17, patch: 3, prerelease: false });
  });

  it('finds the version inside other output and flags a prerelease', () => {
    assert.deepEqual(parseSemver('TinySDD 1.2.3-rc.1\n'), { major: 1, minor: 2, patch: 3, prerelease: true });
  });

  it('returns undefined when there is no version', () => {
    assert.equal(parseSemver('not a version'), undefined);
    assert.equal(parseSemver(''), undefined);
  });
});

describe('compareSemver', () => {
  it('compares numerically, not as text', () => {
    assert.equal(compare('0.9.0', '0.17.0'), -1);
    assert.equal(compare('0.17.10', '0.17.9'), 1);
    assert.equal(compare('10.0.0', '9.99.99'), 1);
  });

  it('treats equal versions as equal', () => {
    assert.equal(compare('0.17.3', '0.17.3'), 0);
  });

  it('sorts a prerelease below its release', () => {
    assert.equal(compare('0.17.3-rc.1', '0.17.3'), -1);
  });
});

describe('readOwnVersion', () => {
  it('returns the version of ui/package.json', () => {
    const result = readOwnVersion();
    assert.ok(result.ok);
    assert.match(result.value, /^\d+\.\d+\.\d+$/);
  });
});
