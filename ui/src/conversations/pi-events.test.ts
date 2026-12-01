import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_RESULT_CHARS, MAX_TEXT_CHARS } from './limits.js';
import { PiEventNormalizer } from './pi-events.js';
import { itemsFromMessages } from './pi-history.js';

function run(records: readonly Record<string, unknown>[]): unknown[] {
  const normalizer = new PiEventNormalizer('p');
  return records.flatMap((record) => normalizer.push(record));
}

describe('PiEventNormalizer', () => {
  it('turns a streamed answer into started, deltas, a final text and settled', () => {
    const events = run([
      { type: 'agent_start' },
      { type: 'agent_start' },
      { type: 'message_start', message: { role: 'user', content: 'hi' } },
      { type: 'message_end', message: { role: 'user', content: 'hi' } },
      { type: 'message_start', message: { role: 'assistant', content: [] } },
      { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'hm' } },
      { type: 'message_update', assistantMessageEvent: { type: 'thinking_end', contentIndex: 0, content: 'hmm' } },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: 'He' } },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: 'llo' } },
      { type: 'message_update', assistantMessageEvent: { type: 'text_end', contentIndex: 1, content: 'Hello' } },
      { type: 'message_end', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'Hello' }], stopReason: 'stop' } },
      { type: 'agent_settled', aborted: false },
    ]);
    assert.deepEqual(events, [
      { type: 'turn_started' },
      { type: 'user_message', id: 'pu1', text: 'hi', truncated: false },
      { type: 'reasoning_delta', id: 'pm2.0', text: 'hm' },
      { type: 'reasoning_final', id: 'pm2.0', text: 'hmm', truncated: false },
      { type: 'text_delta', id: 'pm2.1', text: 'He' },
      { type: 'text_delta', id: 'pm2.1', text: 'llo' },
      { type: 'text_final', id: 'pm2.1', text: 'Hello', truncated: false },
      { type: 'turn_settled', aborted: false },
    ]);
  });

  it('emits the final text from message_end when no stream preceded it, and an error for a failed call', () => {
    const events = run([
      { type: 'message_start', message: { role: 'assistant', content: [] } },
      { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'whole' }], stopReason: 'stop' } },
      { type: 'message_start', message: { role: 'assistant', content: [] } },
      { type: 'message_end', message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'boom' } },
    ]);
    assert.deepEqual(events, [
      { type: 'text_final', id: 'pm1.0', text: 'whole', truncated: false },
      { type: 'error', code: 'AGENT_ERROR', message: 'boom' },
    ]);
  });

  it('reports a tool call with its command and a capped result', () => {
    const events = run([
      { type: 'tool_execution_start', toolCallId: 't1', toolName: 'bash', args: { command: 'tinysdd status' } },
      { type: 'tool_execution_end', toolCallId: 't1', toolName: 'bash', result: { content: [{ type: 'text', text: 'x'.repeat(MAX_RESULT_CHARS + 5) }] }, isError: true, durationMs: 12.4 },
      { type: 'tool_execution_start', toolCallId: 't2', toolName: 'read', args: { path: 'a.md' } },
    ]);
    assert.deepEqual(events[0], { type: 'tool_started', id: 't1', name: 'bash', command: 'tinysdd status', args: '{"command":"tinysdd status"}' });
    assert.deepEqual(events[1], { type: 'tool_ended', id: 't1', name: 'bash', result: 'x'.repeat(MAX_RESULT_CHARS), truncated: true, isError: true, durationMs: 12 });
    assert.deepEqual(events[2], { type: 'tool_started', id: 't2', name: 'read', command: null, args: '{"path":"a.md"}' });
  });

  it('caps a streamed text and ignores unknown records', () => {
    const delta = (text: string): Record<string, unknown> => ({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text } });
    const events = run([delta('a'.repeat(MAX_TEXT_CHARS - 1)), delta('bcd'), delta('more'), { type: 'queue_update' }, { type: 'nonsense' }]);
    assert.equal(events.length, 2);
    assert.deepEqual(events[1], { type: 'text_delta', id: 'pm0.0', text: 'b' });
  });

  it('reports retries and compaction as notices and a final failure as an error', () => {
    const events = run([{ type: 'auto_retry_start', errorMessage: '529' }, { type: 'compaction_start' }, { type: 'auto_retry_end', success: false, finalError: 'gave up' }, { type: 'auto_retry_end', success: true }]);
    assert.deepEqual(events, [
      { type: 'notice', message: 'The model call failed, retrying (529).' },
      { type: 'notice', message: 'The agent is compacting the conversation.' },
      { type: 'error', code: 'AGENT_ERROR', message: 'gave up' },
    ]);
  });
});

describe('itemsFromMessages', () => {
  it('rebuilds user, reasoning, text and tool items and fills a tool result from its message', () => {
    const items = itemsFromMessages([
      { role: 'user', content: [{ type: 'text', text: 'idea' }] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'plan' }, { type: 'text', text: 'ok' }, { type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'ls' } }, { type: 'toolCall', id: 'c2', name: 'read', arguments: { path: 'x' } }] },
      { role: 'toolResult', toolCallId: 'c1', content: [{ type: 'text', text: 'a b' }], isError: false },
      { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'bad' },
      'junk',
    ]);
    assert.deepEqual(
      items.map((item) => item.kind),
      ['user', 'reasoning', 'assistant', 'tool', 'tool', 'error'],
    );
    assert.deepEqual(items[3], { kind: 'tool', id: 'c1', name: 'bash', command: 'ls', args: '{"command":"ls"}', state: 'done', result: 'a b', truncated: false, isError: false, durationMs: null });
    assert.deepEqual(items[4], { kind: 'tool', id: 'c2', name: 'read', command: null, args: '{"path":"x"}', state: 'done', result: '', truncated: false, isError: true, durationMs: null });
  });
});
