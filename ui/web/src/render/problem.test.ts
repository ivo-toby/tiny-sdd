import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { plainSentence } from './problem.js';

describe('plain sentences for errors', () => {
  it('keeps a short plain message as it is', () => {
    assert.equal(plainSentence('There is no change called alpha.'), 'There is no change called alpha.');
  });

  it('never shows a stack trace or a dump of stderr, but a generic sentence', () => {
    const dump = "tinysdd did not print a JSON envelope (exit 1). stderr: undefined at resolve (node:path:1257:7) at replay (file:///x/tinysdd.mjs:33:28) { code: 'ERR' }";
    const sentence = plainSentence(dump);
    assert.doesNotMatch(sentence, /stderr|node:path|\.mjs|envelope|at resolve/u);
    assert.match(sentence, /Something went wrong/u);
    assert.match(plainSentence('line one\nline two'), /Something went wrong/u);
    assert.match(plainSentence('x'.repeat(500)), /Something went wrong/u);
  });
});
