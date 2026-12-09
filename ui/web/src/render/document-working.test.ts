import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { elapsedText, workingSentence } from './document-working.js';

describe('a model that works on a document', () => {
  it('counts the time it works in seconds, then in minutes', () => {
    const start = Date.parse('2026-01-01T10:00:00Z');
    assert.equal(elapsedText('2026-01-01T10:00:00Z', start + 40_000), '40 s');
    assert.equal(elapsedText('2026-01-01T10:00:00Z', start + 185_000), '3 min 05 s');
    assert.equal(elapsedText('2026-01-01T10:00:00Z', start - 5_000), '0 s');
    assert.equal(elapsedText('not a time', start), '');
  });

  it('says who works: the writer on a new or an existing text, or the reviewer', () => {
    assert.equal(workingSentence({ doc: 'brief', loop: { state: 'writing' }, files: [] }), 'The writer is writing the brief.');
    assert.equal(workingSentence({ doc: 'design', loop: { state: 'writing' }, files: ['proposal.md'] }), 'The writer is rewriting the design.');
    assert.equal(workingSentence({ doc: 'slices', loop: { state: 'reviewing' }, files: [] }), 'The reviewer is checking the plan of parts.');
    assert.equal(workingSentence({ doc: 'brief', loop: { state: 'clean' }, files: [] }), null);
    assert.equal(workingSentence({ doc: 'brief', loop: null, files: [] }), null);
  });
});
