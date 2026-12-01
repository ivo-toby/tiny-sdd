import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ConversationEvent } from '../api/conversation-contract.js';
import { Transcript } from './transcript.js';

const AT = '2026-12-01T10:00:00.000Z';

function feed(transcript: Transcript, events: readonly ConversationEvent[]): void {
  for (const event of events) {
    transcript.apply(event, AT);
  }
}

describe('Transcript', () => {
  it('builds items from events and settles streaming ones', () => {
    const transcript = new Transcript();
    feed(transcript, [
      { type: 'turn_started' },
      { type: 'user_message', id: 'u1', text: 'hi', truncated: false },
      { type: 'text_delta', id: 'a1', text: 'He' },
      { type: 'text_delta', id: 'a1', text: 'llo' },
      { type: 'tool_started', id: 't1', name: 'bash', command: 'tinysdd status', args: '{}' },
    ]);
    let snapshot = transcript.snapshot();
    assert.equal(snapshot.working, true);
    assert.deepEqual(snapshot.items.map((item) => item.kind), ['user', 'assistant', 'tool']);
    assert.deepEqual(snapshot.items[1], { kind: 'assistant', id: 'a1', text: 'Hello', truncated: false, streaming: true });
    feed(transcript, [{ type: 'text_final', id: 'a1', text: 'Hello!', truncated: false }, { type: 'tool_ended', id: 't1', name: 'bash', result: 'ok', truncated: false, isError: false, durationMs: 5 }, { type: 'turn_settled', aborted: false }]);
    snapshot = transcript.snapshot();
    assert.equal(snapshot.working, false);
    assert.deepEqual(snapshot.items[1], { kind: 'assistant', id: 'a1', text: 'Hello!', truncated: false, streaming: false });
    assert.deepEqual(snapshot.items[2], { kind: 'tool', id: 't1', name: 'bash', command: 'tinysdd status', args: '{}', state: 'done', result: 'ok', truncated: false, isError: false, durationMs: 5 });
  });

  it('marks a running tool as stopped when the turn is aborted', () => {
    const transcript = new Transcript();
    feed(transcript, [{ type: 'turn_started' }, { type: 'tool_started', id: 't1', name: 'bash', command: 'sleep 9', args: '{}' }, { type: 'turn_settled', aborted: true }]);
    assert.deepEqual(transcript.snapshot().items[0], { kind: 'tool', id: 't1', name: 'bash', command: 'sleep 9', args: '{}', state: 'done', result: 'Stopped.', truncated: false, isError: true, durationMs: null });
  });

  it('replays what a follower is missing, the running turn without a cursor, and asks for a resync when it cannot', () => {
    const transcript = new Transcript();
    feed(transcript, [{ type: 'notice', message: 'before' }, { type: 'turn_started' }, { type: 'text_delta', id: 'a', text: 'x' }]);
    const turn = transcript.replay(undefined);
    assert.ok(turn.kind === 'frames');
    assert.deepEqual(turn.frames.map((frame) => frame.seq), [2, 3]);
    const later = transcript.replay(2);
    assert.ok(later.kind === 'frames');
    assert.deepEqual(later.frames.map((frame) => frame.seq), [3]);
    assert.deepEqual(transcript.replay(3), { kind: 'frames', frames: [] });
    assert.deepEqual(transcript.replay(99), { kind: 'resync' });
    transcript.seed([]);
    assert.deepEqual(transcript.replay(1), { kind: 'resync' });
    feed(transcript, [{ type: 'turn_settled', aborted: false }]);
    assert.deepEqual(transcript.replay(undefined), { kind: 'frames', frames: [] });
  });

  it('keeps a bounded number of items', () => {
    const transcript = new Transcript();
    for (let index = 0; index < 1100; index += 1) {
      transcript.apply({ type: 'notice', message: String(index) }, AT);
    }
    assert.equal(transcript.snapshot().items.length, 1000);
  });
});
