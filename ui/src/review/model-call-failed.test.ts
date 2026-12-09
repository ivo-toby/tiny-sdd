import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cutOff, modelCallFailed } from './reviewer.js';

describe('the sentence for a failed model call', () => {
  it('quotes the provider and explains a time-out in plain words', () => {
    const text = modelCallFailed('writer', 'litellm.Timeout: APITimeoutError - Request timed out.');
    assert.match(text, /The provider said: "litellm\.Timeout: APITimeoutError - Request timed out\."/u);
    assert.match(text, /took too long to answer/u);
    assert.match(text, /starting again continues from there/u);
    assert.doesNotMatch(modelCallFailed('reviewer', 'Request timed out'), /continues from there/u);
  });

  it('says so when the provider gave no reason, and adds nothing to another error', () => {
    assert.match(cutOff('writer', 'length'), /reached its limit for one answer.*Thinking counts/u);
    assert.equal(cutOff('writer', 'aborted'), 'The writer\'s answer ended with "aborted", so it may be cut off.');
    assert.equal(modelCallFailed('reviewer', null), 'The reviewer model call failed, and the provider gave no reason.');
    assert.equal(modelCallFailed('writer', '401 invalid key'), 'The writer model call failed. The provider said: "401 invalid key".');
  });
});
