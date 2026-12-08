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
    assert.match(sentence, /This step failed/u);
    assert.match(plainSentence('Error: boom\n    at run (/x/y.js:1:2)'), /This step failed/u);
    assert.equal(plainSentence('The model answered with nothing.\n  see /home/x/log'), 'The model answered with nothing.');
    assert.match(plainSentence('x'.repeat(500)), /This step failed/u);
  });

  it('says a missing provider key as what is wrong and what to do', () => {
    const raw = 'No API key found for litellm.\n\nUse /login to log into a provider via OAuth or API key. See:\n  /home/x/docs/providers.md';
    assert.equal(plainSentence(raw), 'The model could not start: it got no API key for the provider "litellm". Start the daemon with that key, then try again.');
  });
});
