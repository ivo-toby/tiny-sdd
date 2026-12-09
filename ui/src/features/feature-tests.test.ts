import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { plannedTests, sortTestWrites } from './feature-tests.js';

const ID = 'img';

function put(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function repo(featureTests: readonly unknown[]): string {
  const root = mkdtempSync(join(tmpdir(), 'tiny-sdd-ui-tests-'));
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  };
  git('init', '-q');
  put(root, 'tests/old.test.ts', 'old');
  put(root, 'src/index.ts', 'code');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base');
  put(root, `changes/${ID}/change.json`, JSON.stringify({ featureTests }));
  return root;
}

describe('the feature tests a plan may write outside its folder', () => {
  it('reads the paths the plan names and drops any that leave the project or enter a reserved folder', () => {
    const root = repo(['tests/a.feature.test.ts', '../x.ts', '/etc/passwd', '.git/hooks/pre-commit', 'changes/other/x.md', 'tests/../src/index.ts', 7]);
    assert.deepEqual(plannedTests(root, ID), ['tests/a.feature.test.ts']);
    assert.deepEqual(plannedTests(root, 'missing'), []);
  });

  it('accepts a new file the plan names, and refuses every other change outside', async () => {
    const root = repo(['tests/a.feature.test.ts']);
    put(root, 'tests/a.feature.test.ts', 'new');
    const sorted = await sortTestWrites({ projectPath: root, featureId: ID, outside: ['tests/a.feature.test.ts', 'src/extra.ts'], baseline: new Map(), earlier: new Set() });
    assert.deepEqual(sorted, { accepted: ['tests/a.feature.test.ts'], refused: ['src/extra.ts'] });
  });

  it('refuses a file of the project even when the plan names it as a feature test', async () => {
    const root = repo(['tests/old.test.ts', 'src/index.ts']);
    const sorted = await sortTestWrites({ projectPath: root, featureId: ID, outside: ['tests/old.test.ts', 'src/index.ts'], baseline: new Map(), earlier: new Set() });
    assert.deepEqual(sorted, { accepted: [], refused: ['tests/old.test.ts', 'src/index.ts'] });
  });

  it('refuses an uncommitted file that was there before the turn, unless an earlier turn of this document wrote it', async () => {
    const root = repo(['tests/a.feature.test.ts']);
    put(root, 'tests/a.feature.test.ts', 'changed');
    const baseline = new Map([['tests/a.feature.test.ts', 'hash-before']]);
    const mine = await sortTestWrites({ projectPath: root, featureId: ID, outside: ['tests/a.feature.test.ts'], baseline, earlier: new Set() });
    assert.deepEqual(mine.refused, ['tests/a.feature.test.ts']);
    const revised = await sortTestWrites({ projectPath: root, featureId: ID, outside: ['tests/a.feature.test.ts'], baseline, earlier: new Set(['tests/a.feature.test.ts']) });
    assert.deepEqual(revised.accepted, ['tests/a.feature.test.ts']);
  });
});
