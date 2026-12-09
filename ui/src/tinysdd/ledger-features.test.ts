import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { ledgerFeatures } from './ledger-features.js';

describe('the features a usage ledger names', () => {
  it('lists each feature once and skips lines that are not records', async () => {
    const project = makeTempDir();
    mkdirSync(join(project, '.tinysdd', 'runs'), { recursive: true });
    const lines = [{ feature: 'alpha' }, { feature: 'alpha' }, { taskId: 'only-a-task' }, { feature: '../escape' }, { feature: 'beta-2' }].map((line) => JSON.stringify(line));
    writeFileSync(join(project, '.tinysdd', 'runs', 'usage.jsonl'), `${lines.join('\n')}\nnot json\n`);
    assert.deepEqual((await ledgerFeatures(project)).sort(), ['alpha', 'beta-2']);
  });

  it('is empty without a ledger', async () => {
    assert.deepEqual(await ledgerFeatures(makeTempDir()), []);
  });
});
