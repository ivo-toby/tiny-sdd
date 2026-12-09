import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { elapsedText, workingSentence } from './document-working.js';
import { progressText } from './review-live.js';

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

  it('says how many steps the model took and what the last one was', () => {
    const tool = (id: string, args: string): Parameters<typeof progressText>[1][number] => ({ kind: 'tool', id, name: 'read', command: null, args, state: 'done', result: null, truncated: false, isError: false, durationMs: 1 });
    assert.equal(progressText('writer', []), 'The writer is working.');
    assert.equal(progressText('writer', [tool('1', 'src/a.ts'), tool('2', 'src/b.ts')]), 'The writer is working: 2 steps so far. Last: read src/b.ts');
    assert.equal(progressText('reviewer', [tool('1', '{"limit":6,"offset":108,"path":"changes/x/design.md"}')]), 'The reviewer is working: 1 step so far. Last: read changes/x/design.md');
    assert.match(progressText('reviewer', [tool('1', 'x'.repeat(200))]), /1 step so far\. Last: read x{85}…$/u);
  });
});
