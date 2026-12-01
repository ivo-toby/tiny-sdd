import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ConversationEvent, ConversationItem } from '../../src/api/conversation-contract.js';
import { applyEvent, firstCommandLine, runsTinysdd } from './conversation-model.js';

function run(events: readonly ConversationEvent[]): { items: ConversationItem[]; working: boolean | null } {
  let items: ConversationItem[] = [];
  let working: boolean | null = null;
  events.forEach((event, index) => {
    const applied = applyEvent(items, event, index + 1);
    items = applied.items;
    working = applied.working ?? working;
  });
  return { items, working };
}

describe('runsTinysdd', () => {
  it('finds the CLI as a word of a shell command', () => {
    for (const command of ['tinysdd status', 'cd app && tinysdd task add --json', '/usr/local/bin/tinysdd next', 'x | tinysdd', '(tinysdd init)']) {
      assert.equal(runsTinysdd(command), true, command);
    }
    for (const command of ['ls', 'echo tinysdd-ui', 'cat tinysdd.md', 'mytinysdd run', null]) {
      assert.equal(runsTinysdd(command), false, String(command));
    }
  });

  it('shows the first non-empty line of a command', () => {
    assert.equal(firstCommandLine('\n  tinysdd status \nmore'), 'tinysdd status');
  });
});

describe('applyEvent', () => {
  it('builds the same items the daemon does', () => {
    const { items, working } = run([
      { type: 'turn_started' },
      { type: 'user_message', id: 'u1', text: 'hi', truncated: false },
      { type: 'reasoning_delta', id: 'r1', text: 'th' },
      { type: 'reasoning_final', id: 'r1', text: 'think', truncated: false },
      { type: 'text_delta', id: 'a1', text: 'He' },
      { type: 'text_delta', id: 'a1', text: 'llo' },
      { type: 'tool_started', id: 't1', name: 'bash', command: 'tinysdd status', args: '{}' },
      { type: 'tool_ended', id: 't1', name: 'bash', result: 'ok', truncated: false, isError: false, durationMs: 4 },
      { type: 'error', code: 'AGENT_ERROR', message: 'boom' },
    ]);
    assert.equal(working, true);
    assert.deepEqual(items, [
      { kind: 'user', id: 'u1', text: 'hi', truncated: false },
      { kind: 'reasoning', id: 'r1', text: 'think', truncated: false, streaming: false },
      { kind: 'assistant', id: 'a1', text: 'Hello', truncated: false, streaming: true },
      { kind: 'tool', id: 't1', name: 'bash', command: 'tinysdd status', args: '{}', state: 'done', result: 'ok', truncated: false, isError: false, durationMs: 4 },
      { kind: 'error', id: 'n9', code: 'AGENT_ERROR', message: 'boom' },
    ]);
  });

  it('replaces a changed item by a new object and leaves the others alone', () => {
    const first = applyEvent([], { type: 'text_delta', id: 'a', text: 'x' }, 1).items;
    const second = applyEvent(first, { type: 'notice', message: 'n' }, 2).items;
    const [before, other] = second;
    const third = applyEvent(second, { type: 'text_delta', id: 'a', text: 'y' }, 3).items;
    assert.notEqual(third[0], before);
    assert.equal(third[1], other);
    assert.equal(second.length, 2, 'the array it was given is not changed');
  });

  it('settles streaming text and stops a running tool when the turn is aborted', () => {
    const { items, working } = run([{ type: 'turn_started' }, { type: 'text_delta', id: 'a', text: 'x' }, { type: 'tool_started', id: 't', name: 'bash', command: 'sleep 9', args: '{}' }, { type: 'turn_settled', aborted: true }]);
    assert.equal(working, false);
    assert.deepEqual(items[0], { kind: 'assistant', id: 'a', text: 'x', truncated: false, streaming: false });
    assert.deepEqual(items[1], { kind: 'tool', id: 't', name: 'bash', command: 'sleep 9', args: '{}', state: 'done', result: 'Stopped.', truncated: false, isError: true, durationMs: null });
  });
});
