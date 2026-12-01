import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createKeyMatcher } from './access-key.js';
import { createFailureLimiter } from './rate-limit.js';
import { createSessionStore } from './sessions.js';

describe('createKeyMatcher', () => {
  it('matches only the exact key, whatever the length of the candidate', () => {
    const matches = createKeyMatcher('k'.repeat(40));
    assert.equal(matches('k'.repeat(40)), true);
    for (const wrong of ['', 'k', 'k'.repeat(39), 'k'.repeat(41), `${'k'.repeat(39)}x`, 'k'.repeat(4000)]) {
      assert.equal(matches(wrong), false);
    }
  });
});

describe('createFailureLimiter', () => {
  it('limits per address, reports the wait, and forgets failures after the window', () => {
    let now = 0;
    const limiter = createFailureLimiter({ now: () => now, windowMs: 60_000, maxFailures: 5 });
    for (let count = 0; count < 5; count += 1) {
      assert.equal(limiter.retryAfterSeconds('a'), 0);
      limiter.recordFailure('a');
      now += 1000;
    }
    assert.equal(limiter.retryAfterSeconds('a'), 55);
    assert.equal(limiter.retryAfterSeconds('b'), 0);
    now += 55_000;
    assert.equal(limiter.retryAfterSeconds('a'), 0);
  });
});

describe('createSessionStore', () => {
  it('creates distinct unguessable ids, destroys them, and drops expired ones', () => {
    let now = 0;
    const store = createSessionStore({ now: () => now, idleMs: 100, absoluteMs: 1000 });
    const first = store.create();
    const second = store.create();
    assert.notEqual(first, second);
    assert.match(first, /^[A-Za-z0-9_-]{43}$/);
    store.destroy(first);
    assert.equal(store.touch(first), false);
    now = 101;
    assert.equal(store.touch(second), false);
    assert.equal(store.size(), 0);
  });
});
