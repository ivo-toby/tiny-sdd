import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Transcript } from '../conversations/transcript.js';
import type { ReviewListener } from '../review/reviewer.js';
import { follow } from './review-routes.js';

describe('following a run that ends', () => {
  it('writes nothing after the stream is closed', async () => {
    const listeners = new Set<ReviewListener>();
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      follow(response, { run: { transcript: new Transcript(), listeners } }, undefined, 5);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const reply = await fetch(`http://127.0.0.1:${String(port)}/`);
    for (const listener of listeners) {
      listener({ kind: 'closed' });
    }
    // Several heartbeats pass here, and a late message arrives: neither may write to the ended response.
    await sleep(60);
    for (const listener of listeners) {
      listener({ kind: 'closed' });
    }
    assert.match(await reply.text(), /event: closed/u);
    await new Promise((resolve) => server.close(resolve));
  });
});
