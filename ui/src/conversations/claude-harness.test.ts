import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';
import type { ConversationEvent } from '../api/conversation-contract.js';
import { claudeStateFile } from './claude-state.js';
import { makeClaudeRig, type ClaudeRig } from './claude-test-support.js';
import { until } from './test-support.js';

const types = (events: readonly ConversationEvent[]): string[] => events.map((event) => event.type);
const rigs: ClaudeRig[] = [];

function rig(): ClaudeRig {
  const made = makeClaudeRig();
  rigs.push(made);
  return made;
}

async function started(r: ClaudeRig, name: string, extra?: Parameters<ClaudeRig['options']>[1]): Promise<ReturnType<ClaudeRig['make']>> {
  const harness = r.make(r.options(name, extra));
  const result = await harness.start();
  assert.ok(result.ok, result.ok ? '' : result.error.message);
  return harness;
}

const settled = (r: ClaudeRig, count = 1): Promise<void> => until(() => r.events.filter((event) => event.type === 'turn_settled').length >= count);

afterEach(async () => {
  for (const r of rigs.splice(0)) {
    await Promise.all(r.open.map((harness) => harness.stop()));
  }
});

describe('the Claude harness against a fake SDK', () => {
  it('streams a reply as the events of the page and keeps the answer and the usage', async () => {
    const r = rig();
    const harness = await started(r, 'a');
    const sent = await harness.send('hello there', 'prompt');
    assert.ok(sent.ok && sent.value === 'started');
    await settled(r);
    assert.deepEqual(types(r.events).filter((type, at, all) => type !== all[at - 1]), ['turn_started', 'user_message', 'text_delta', 'text_final', 'turn_settled']);
    const final = r.events.find((event) => event.type === 'text_final');
    assert.equal(final?.type === 'text_final' ? final.text : '', 'Hello, you said: hello there');
    const answer = await harness.lastAnswer();
    assert.deepEqual(answer.ok && answer.value, { text: 'Hello, you said: hello there', stopReason: 'stop', errorMessage: null });
    assert.deepEqual(harness.lastUsage(), { inputTokens: 10, outputTokens: 5, cacheReadTokens: 3, cacheCreationTokens: 2, totalCostUsd: 0.0123, turnCostUsd: 0.0123, durationMs: 12, numTurns: 1 });
  });

  it('shows reasoning and a tool call with its arguments and result, under Pi\'s tool names', async () => {
    const r = rig();
    const harness = await started(r, 'b');
    await harness.send('use a tool', 'prompt');
    await settled(r);
    assert.ok(r.events.some((event) => event.type === 'reasoning_final' && event.text === 'Planning.'));
    const begun = r.events.find((event) => event.type === 'tool_started');
    assert.deepEqual(begun, { type: 'tool_started', id: 'call-1', name: 'bash', command: 'echo hi', args: '{"command":"echo hi"}' });
    const ended = r.events.find((event) => event.type === 'tool_ended');
    assert.ok(ended?.type === 'tool_ended' && ended.result === 'hi' && !ended.isError && ended.name === 'bash' && ended.durationMs !== null);
  });

  it('marks a failed tool call as an error and goes on', async () => {
    const r = rig();
    const harness = await started(r, 'c');
    await harness.send('toolfail', 'prompt');
    await settled(r);
    const ended = r.events.find((event) => event.type === 'tool_ended');
    assert.ok(ended?.type === 'tool_ended' && ended.isError && ended.result === 'boom');
    assert.equal(r.events.some((event) => event.type === 'error'), false);
  });

  it('takes the text of a complete message when the stream had no partial ones', async () => {
    const r = rig();
    const harness = await started(r, 'd');
    await harness.send('nostream', 'prompt');
    await settled(r);
    assert.ok(r.events.some((event) => event.type === 'text_final' && event.text === 'No stream here.'));
  });

  it('turns a failed call into an error event with the way to fix a sign-in, and an error answer', async () => {
    const r = rig();
    const harness = await started(r, 'e');
    await harness.send('error', 'prompt');
    await settled(r);
    assert.ok(r.events.some((event) => event.type === 'notice' && event.message.includes('retrying')));
    const error = r.events.find((event) => event.type === 'error');
    assert.ok(error?.type === 'error' && error.code === 'AGENT_ERROR' && error.message.includes('/login') && error.message.includes('Invalid API key'));
    const answer = await harness.lastAnswer();
    assert.ok(answer.ok && answer.value.stopReason === 'error' && (answer.value.errorMessage ?? '').includes('sign-in'));
  });

  it('reports a cut-off answer as length', async () => {
    const r = rig();
    const harness = await started(r, 'f');
    await harness.send('empty', 'prompt');
    await settled(r);
    const answer = await harness.lastAnswer();
    assert.ok(answer.ok && answer.value.stopReason === 'length');
  });

  it('refuses a plain prompt while a turn runs, holds a steer, and stops the turn on abort without an error', async () => {
    const r = rig();
    const harness = await started(r, 'g');
    await harness.send('slow one', 'prompt');
    const refused = await harness.send('again', 'prompt');
    assert.ok(!refused.ok && refused.error.code === 'CONTROLLER_COMMAND_FAILED');
    const steered = await harness.send('and this', 'steer');
    assert.ok(steered.ok && steered.value === 'queued');
    assert.deepEqual(r.fake.calls.at(0)?.prompts, ['slow one']);
    const stopped = await harness.abort();
    assert.ok(stopped.ok);
    assert.deepEqual(r.events.at(-1), { type: 'turn_settled', aborted: true });
    assert.equal(r.events.some((event) => event.type === 'error'), false);
    const answer = await harness.lastAnswer();
    assert.ok(answer.ok && answer.value.stopReason === 'aborted');
    // The held steer died with the turn, and the next prompt starts a turn.
    const next = await harness.send('after', 'prompt');
    assert.ok(next.ok && next.value === 'started');
    await settled(r, 2);
    assert.deepEqual(r.fake.calls.at(0)?.prompts, ['slow one', 'after']);
  });

  it('drops what it holds on clearQueue', async () => {
    const r = rig();
    const harness = await started(r, 'h');
    await harness.send('slow', 'prompt');
    await harness.send('held', 'steer');
    await harness.clearQueue();
    await harness.abort();
    assert.deepEqual(r.fake.calls.at(0)?.prompts, ['slow']);
  });

  it('keeps the session id beside the session file and resumes it in a later harness', async () => {
    const r = rig();
    const first = r.make(r.options('s'));
    assert.ok((await first.start()).ok);
    assert.equal(r.fake.calls[0]?.options.resume, undefined);
    await first.send('hi', 'prompt');
    await settled(r);
    const file = claudeStateFile(r.options('s').sessionFile);
    assert.equal(existsSync(file), true);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { version: 1, sessionId: '11111111-2222-3333-4444-555555555555', totalCostUsd: 0.0123 });
    await first.stop();
    const second = r.make(r.options('s'));
    assert.ok((await second.start()).ok);
    assert.equal(r.fake.calls[1]?.options.resume, '11111111-2222-3333-4444-555555555555');
  });

  it('reads the history of a session back as items', async () => {
    const r = rig();
    r.fake.history = [
      { type: 'user', message: { role: 'user', content: 'what is here?' }, parent_tool_use_id: null },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Look.' }, { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a' } }] }, parent_tool_use_id: null },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'file text' }] }, parent_tool_use_id: null },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'A file.' }, { type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'x' } }] }, parent_tool_use_id: null },
    ];
    const first = r.make(r.options('hist'));
    assert.ok((await first.start()).ok);
    await first.send('hi', 'prompt');
    await settled(r);
    const history = await first.history();
    assert.ok(history.ok);
    assert.deepEqual(history.value.map((item) => item.kind), ['user', 'reasoning', 'tool', 'assistant', 'tool']);
    const [, , read, , lost] = history.value;
    assert.ok(read?.kind === 'tool' && read.name === 'read' && read.result === 'file text' && read.state === 'done');
    assert.ok(lost?.kind === 'tool' && lost.isError && lost.state === 'done');
  });

  it('reports a crash as unexpected and an orderly stop as expected', async () => {
    const r = rig();
    const harness = await started(r, 'x');
    await harness.send('crash now', 'prompt');
    await until(() => r.exits.length > 0);
    assert.equal(r.exits[0]?.unexpected, true);
    assert.match(r.exits.at(0)?.detail ?? '', /crashed/u);
    assert.equal(harness.alive, false);
    const other = await started(r, 'y');
    await other.stop();
    assert.equal(r.exits[1]?.unexpected, false);
    const late = await other.send('hi', 'prompt');
    assert.ok(!late.ok && late.error.code === 'CONTROLLER_EXITED');
  });

  it('fails clearly when the agent does not start', async () => {
    const r = rig();
    r.fake.failInit = 'no executable';
    const harness = r.make(r.options('z'));
    const result = await harness.start();
    assert.ok(!result.ok && result.error.code === 'CONTROLLER_START_FAILED' && result.error.message.includes('no executable'));
    assert.equal(harness.alive, false);
  });

  it('says nothing was said before the first answer', async () => {
    const r = rig();
    const harness = await started(r, 'n');
    const answer = await harness.lastAnswer();
    assert.ok(!answer.ok);
  });
});
