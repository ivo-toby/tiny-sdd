import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { UseFigures } from '../../src/api/feature-contract.js';
import { featureUseLine, formatCost, roundUseLine, stepUseLines, useText } from './use-text.js';

const some: UseFigures = { input: 84120, output: 6310, cacheRead: 0, cacheWrite: 0, cacheObserved: true, costUsd: 0.41, known: 1, unknown: 0 };
const other: UseFigures = { input: 12400, output: 900, cacheRead: 0, cacheWrite: 0, cacheObserved: false, costUsd: null, known: 1, unknown: 0 };
const none: UseFigures = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheObserved: false, costUsd: null, known: 0, unknown: 1 };

describe('the words for the use of a model', () => {
  it('writes a round as one plain line, with thousands separators and the cost only when a model reported one', () => {
    assert.equal(roundUseLine({ writer: some, reviewer: other }), 'Writer: 84,120 tokens in, 6,310 out, about $0.41 · Reviewer: 12,400 in, 900 out, cache use not reported');
    assert.equal(roundUseLine({ writer: null, reviewer: other }), 'Reviewer: 12,400 tokens in, 900 out, cache use not reported');
    assert.equal(roundUseLine({ writer: null, reviewer: null }), null);
  });

  it('says unknown when a model reported nothing, never zero', () => {
    assert.equal(roundUseLine({ writer: none, reviewer: other }), 'Writer: the model reported no use · Reviewer: 12,400 in, 900 out, cache use not reported');
    assert.equal(useText({ ...some, unknown: 2 }), '84,120 tokens in, 6,310 out, about $0.41 (2 more turns reported nothing)');
  });

  it('names cache reads and writes a cost under a cent', () => {
    assert.equal(useText({ ...other, cacheRead: 310000, costUsd: 0.0042 }), '12,400 tokens in, 900 out, 310,000 read from cache, under $0.01');
    assert.equal(formatCost(0.0042), 'under $0.01');
    assert.equal(formatCost(1.236), 'about $1.24');
  });

  it('gives the whole feature one short line', () => {
    assert.equal(featureUseLine({ ...some, input: 214300, output: 18200, costUsd: 1.24 }), 'Model use so far: 214,300 in, 18,200 out, about $1.24');
    assert.equal(featureUseLine(null), null);
  });

  it('starts the technical details with the step total, then the interview, the comments and what is not listed', () => {
    assert.deepEqual(stepUseLines({ total: some, interview: other, comments: null, unlisted: 2 }), [
      'This step used 84,120 tokens in, 6,310 out, about $0.41.',
      'Interview before the brief: 12,400 tokens in, 900 out, cache use not reported.',
      "2 turns are not in the project's usage list: the TinySDD command that records it refused it, or the daemon stopped while it wrote.",
    ]);
    assert.deepEqual(stepUseLines({ total: null, interview: null, comments: null, unlisted: 0 }), []);
  });
});
