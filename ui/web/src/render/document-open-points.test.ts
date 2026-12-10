import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { askTitle, type Document, retryOpen, roundLabel, seriousOpen, seriousTitles } from './document-open-points.js';

function view(state: string, blocking: number, small: readonly (string | null)[]): Document {
  return { loop: { state, rounds: [{ blocking, review: { state: 'done' } }] }, below: small.map((decision) => ({ decision })) };
}

describe('what a document asks when a check left points open', () => {
  it('asks for one more round at the limit, and names all open points on the button', () => {
    const at = view('limit', 2, [null, null, 'left']);
    assert.equal(seriousOpen(at), 2);
    assert.equal(askTitle(at), 'The last check found 2 serious points. Have them fixed in one more round?');
    assert.equal(roundLabel(at), 'Fix the 4 open points and check again');
  });

  it('offers to try again after a stopped or failed run that left points unfixed', () => {
    assert.equal(retryOpen(view('stopped', 2, [null])), 3);
    assert.equal(askTitle(view('stopped', 2, [null])), 'The last run was stopped. Try again?');
    assert.equal(askTitle(view('failed', 1, [])), 'The last run failed. Try again?');
  });

  it('asks nothing when the check was clean, and keeps the plain label', () => {
    assert.equal(askTitle(view('clean', 0, [])), null);
    assert.equal(roundLabel(view('clean', 0, [])), 'Have it checked once more');
    assert.equal(retryOpen(view('stopped', 0, [])), 0);
  });
});

describe('which points are serious', () => {
  it('names the serious findings of the last check when the rounds ran out', () => {
    const findings = [{ title: 'Breaks the type check', aboveThreshold: true }, { title: 'A name is unclear', aboveThreshold: false }];
    const view = { loop: { state: 'limit', rounds: [{ blocking: 1, review: { state: 'done' }, findings }] }, below: [] };
    assert.deepEqual(seriousTitles(view), ['Breaks the type check']);
    assert.deepEqual(seriousTitles({ ...view, loop: { ...view.loop, state: 'clean' } }), []);
  });
});
