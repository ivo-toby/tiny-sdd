import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { conversationPath, parseRoute } from './routes.js';

describe('the conversation route', () => {
  it('parses and builds /p/:projectId/c/:conversationId', () => {
    assert.deepEqual(parseRoute('/p/alpha/c/c-0123456789ab'), { name: 'conversation', projectId: 'alpha', conversationId: 'c-0123456789ab' });
    assert.deepEqual(parseRoute(conversationPath('a b', 'c-1')), { name: 'conversation', projectId: 'a b', conversationId: 'c-1' });
    for (const path of ['/p/a/c', '/p/a/c/x/y']) {
      assert.deepEqual(parseRoute(path), { name: 'not-found' }, path);
    }
  });
});
