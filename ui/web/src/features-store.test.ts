import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { shownAfter } from './features-store.js';

interface Doc {
  readonly digest: string | null;
  readonly loop: { readonly state: string } | null;
}

const doc = (digest: string | null, state: string | null): Doc => ({ digest, loop: state === null ? null : { state } });

describe('shownAfter: which version of a document is on screen', () => {
  it('follows the file while there is nothing to read yet', () => {
    assert.equal(shownAfter(null, null, doc('a', null)).digest, 'a');
    assert.equal(shownAfter(doc(null, null), doc(null, null), doc('a', null)).digest, 'a');
  });

  it('follows the file while a model writes or reviews it, so a read in the middle is not the version later reads are compared with', () => {
    const middle = doc('half', 'writing');
    assert.equal(shownAfter(null, middle, doc('whole', 'writing')).digest, 'whole');
    assert.equal(shownAfter(doc('whole', 'writing'), doc('whole', 'writing'), doc('whole', 'reviewing')).digest, 'whole');
  });

  it('takes the file in the read that finds the loop ended, and offers that version to the operator', () => {
    assert.equal(shownAfter(doc('half', 'writing'), doc('half', 'writing'), doc('whole', 'clean')).digest, 'whole');
  });

  it('keeps the version on screen once the loop is over, so a later change is "behind" until the operator reads it', () => {
    const shown = doc('whole', 'clean');
    assert.equal(shownAfter(doc('whole', 'clean'), shown, doc('changed', 'clean')).digest, 'whole');
    assert.equal(shownAfter(doc('whole', null), doc('whole', null), doc('changed', null)).digest, 'whole');
  });
});
