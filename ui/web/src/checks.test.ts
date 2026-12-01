import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseChecks } from './checks.js';

describe('parseChecks', () => {
  it('reads id, command and timeout from a checks manifest', () => {
    const text = JSON.stringify({ schemaVersion: 1, dependencyMounts: [], checks: [{ id: 'unit', argv: ['node', '--test', 'a.test.mjs'], timeoutMs: 60000 }, { id: 'lint', argv: ['node', 'lint.mjs'] }] });
    assert.deepEqual(parseChecks(text), [
      { id: 'unit', command: 'node --test a.test.mjs', timeoutMs: 60000 },
      { id: 'lint', command: 'node lint.mjs', timeoutMs: null },
    ]);
  });

  it('returns undefined for anything that is not a manifest, so the page shows the text', () => {
    for (const text of ['not json', '[]', '{"checks":"x"}', '{"checks":[{"id":1,"argv":[]}]}', '{"checks":[{"id":"a","argv":[1]}]}', '']) {
      assert.equal(parseChecks(text), undefined, text);
    }
  });
});
