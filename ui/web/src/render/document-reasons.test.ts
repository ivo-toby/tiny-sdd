import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { worthSaying, type Named } from './document-reasons.js';

const off = (prefix: string, code: string, message: string): Named => ({ prefix, allowed: { ok: false, code, message } });

describe('which refusals the page says aloud', () => {
  it('keeps quiet about a run that works and a step that is not approved yet', () => {
    assert.deepEqual(worthSaying([off('Approve', 'FEATURE_BUSY', 'in a run'), off('Creating the parts', 'CHANGE_DOC_NOT_APPROVED', 'approve first'), { prefix: 'Another check', allowed: { ok: true } }]), []);
  });

  it('says what the operator must fix, once', () => {
    const same = 'The writer and the reviewer are both x.';
    const said = worthSaying([off('Approve', 'CHANGE_DOC_INVALID', 'The plan does not validate.'), off('Starting', 'FEATURE_SAME_MODEL', same), off('Another check', 'FEATURE_SAME_MODEL', same)]);
    assert.deepEqual(said.map((item) => item.prefix), ['Approve', 'Starting']);
  });
});
