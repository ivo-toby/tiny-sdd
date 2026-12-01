import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createEventLog } from './event-log.js';

describe('event log', () => {
  it('numbers events from 1 and replays only what came after an id', () => {
    const log = createEventLog(10);
    log.append(['tasks']);
    log.append(['usage']);
    assert.equal(log.latestId(), 2);
    const replay = log.replayFrom(1);
    assert.deepEqual(replay.kind === 'events' ? replay.events.map((event) => event.id) : [], [2]);
    assert.deepEqual(log.replayFrom(2), { kind: 'events', events: [] });
  });

  it('asks for a resync when the buffer no longer reaches back or the id is from the future', () => {
    const log = createEventLog(2);
    for (let count = 0; count < 5; count += 1) {
      log.append(['tasks']);
    }
    assert.deepEqual(log.replayFrom(2), { kind: 'resync', id: 5 });
    assert.equal(log.replayFrom(3).kind, 'events');
    assert.deepEqual(log.replayFrom(99), { kind: 'resync', id: 5 });
  });

  it('tells subscribers about events and about the end, and stops after unsubscribe', () => {
    const log = createEventLog();
    const seen: string[] = [];
    const stop = log.subscribe((message) => seen.push(message.kind));
    log.append(['next']);
    log.close();
    stop();
    log.append(['next']);
    assert.deepEqual(seen, ['event', 'closed']);
  });
});
