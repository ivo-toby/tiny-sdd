import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { ConversationData, ConversationFrame, ConversationSummary } from '../api/conversation-contract.js';
import { invocationFile } from './fake-pi.js';
import { createConversationManager, type ConversationManager, type ProjectInfo } from './manager.js';
import type { StreamMessage } from './live-conversation.js';
import { makeFixture, readInvocation, until, type Fixture } from './test-support.js';

const managers: ConversationManager[] = [];

function manage(fixture: Fixture, extra: Parameters<Fixture['options']>[0] = {}): ConversationManager {
  const manager = createConversationManager({ ...fixture.options(), idleMs: 60_000, ...extra });
  managers.push(manager);
  return manager;
}

afterEach(async () => {
  await Promise.all(managers.splice(0).map((manager) => manager.close()));
});

function project(fixture: Fixture): ProjectInfo {
  return { id: 'alpha', path: fixture.project };
}

function created(manager: ConversationManager, info: ProjectInfo, title?: string): ConversationSummary {
  const result = manager.create(info, title);
  assert.ok(result.ok, result.ok ? '' : result.error.message);
  return result.value;
}

function listen(manager: ConversationManager, info: ProjectInfo, id: string, after?: number): { frames: ConversationFrame[]; messages: StreamMessage[] } {
  const frames: ConversationFrame[] = [];
  const messages: StreamMessage[] = [];
  const followed = manager.follow(info, id, after, (message) => {
    messages.push(message);
    if (message.kind === 'frame') {
      frames.push(message.frame);
    }
  });
  assert.ok(followed.ok);
  return { frames, messages };
}

const settled = (frames: readonly ConversationFrame[]): number => frames.filter((frame) => frame.event.type === 'turn_settled').length;

async function opened(manager: ConversationManager, info: ProjectInfo, id: string): Promise<ConversationData> {
  const data = await manager.open(info, id);
  assert.ok(data.ok, data.ok ? '' : data.error.message);
  return data.value;
}

function sessionOf(fixture: Fixture, id: string): string {
  return join(fixture.dataDir, 'conversations', 'alpha', 'sessions', `${id}.jsonl`);
}

describe('the conversation manager', () => {
  it('stores the feature and step of a conversation and reads an index from before them as conversations without a feature', () => {
    const fixture = makeFixture();
    const manager = manage(fixture);
    const info = project(fixture);
    const result = manager.create(info, 'Talk', { feature: 'notify-reviews', step: 'design' });
    assert.ok(result.ok);
    assert.equal(result.value.feature, 'notify-reviews');
    assert.equal(result.value.step, 'design');
    const older = created(manager, info);
    assert.equal(older.feature, null);
    const index = join(fixture.dataDir, 'conversations', 'alpha', 'index.json');
    const stored: unknown = JSON.parse(readFileSync(index, 'utf8'));
    assert.ok(typeof stored === 'object' && stored !== null && 'conversations' in stored && Array.isArray(stored.conversations));
    const second: unknown = stored.conversations[1];
    assert.ok(typeof second === 'object' && second !== null);
    assert.deepEqual(Object.keys(second).sort(), ['createdAt', 'id', 'lastActivityAt', 'sessionFile', 'title']);
    const again = manage(fixture).list(info);
    assert.ok(again.ok);
    assert.deepEqual(again.value.map((item) => [item.feature, item.step]).sort(), [[null, null], ['notify-reviews', 'design']]);
  });

  it('refuses to create a conversation without provider and model, or without the skill', () => {
    const bare = makeFixture();
    const none = manage(bare, { controller: undefined }).create(project(bare));
    assert.ok(!none.ok);
    assert.equal(none.error.code, 'CONTROLLER_NOT_CONFIGURED');
    assert.match(none.error.message, /"controller.provider" and "controller.model"/u);
    const noSkill = makeFixture({ skillPath: join(bare.root, 'missing') });
    const refused = manage(noSkill).create(project(noSkill));
    assert.ok(!refused.ok);
    assert.equal(refused.error.code, 'CONTROLLER_SKILL_MISSING');
  });

  it('keeps a private index and starts the agent only when the first message is sent', async () => {
    const fixture = makeFixture();
    const manager = manage(fixture);
    const info = project(fixture);
    assert.deepEqual(manager.list(info), { ok: true, value: [] });
    const conversation = created(manager, info);
    assert.equal(conversation.title, 'New conversation');
    const indexFile = join(fixture.dataDir, 'conversations', 'alpha', 'index.json');
    assert.equal(statSync(indexFile).mode & 0o777, 0o600);
    await opened(manager, info, conversation.id);
    assert.equal(existsSync(invocationFile(sessionOf(fixture, conversation.id))), false, 'create, list and open start no process');
    const events = listen(manager, info, conversation.id);
    const sent = await manager.send(info, conversation.id, 'plan a feature\nwith details');
    assert.ok(sent.ok);
    assert.deepEqual(sent.value, { mode: 'prompt' });
    await until(() => settled(events.frames) === 1);
    assert.equal(existsSync(invocationFile(sessionOf(fixture, conversation.id))), true);
    const listed = manager.list(info);
    assert.ok(listed.ok);
    const [entry] = listed.value;
    assert.deepEqual([entry?.title, entry?.running], ['plan a feature', true]);
    const data = await opened(manager, info, conversation.id);
    assert.deepEqual(data.items.map((item) => item.kind), ['user', 'assistant']);
    assert.equal(data.working, false);
    assert.equal(data.seq, events.frames.at(-1)?.seq);
    assert.equal(readFileSync(indexFile, 'utf8').includes(conversation.id), true);
  });

  it('sends a second message during a turn as a steer and lets a late joiner see the running turn', async () => {
    const fixture = makeFixture();
    const manager = manage(fixture);
    const info = project(fixture);
    const { id } = created(manager, info);
    const first = listen(manager, info, id);
    await manager.send(info, id, 'slow work');
    await until(() => first.frames.some((frame) => frame.event.type === 'text_delta'));
    const late = listen(manager, info, id);
    assert.equal(late.messages.length, 0, 'frames are replayed by the route, not pushed on joining');
    const followed = manager.follow(info, id, undefined, () => undefined);
    assert.ok(followed.ok);
    assert.ok(followed.value.replay.kind === 'frames' && followed.value.replay.frames[0]?.event.type === 'turn_started');
    const steer = await manager.send(info, id, 'also this');
    assert.ok(steer.ok);
    assert.equal(steer.value.mode, 'steer');
    await until(() => settled(first.frames) === 1);
    assert.ok(first.frames.some((frame) => frame.event.type === 'user_message' && frame.event.text === 'also this'));
    await until(() => late.frames.some((frame) => frame.event.type === 'turn_settled'));
    assert.deepEqual(late.frames.map((frame) => frame.seq), first.frames.slice(-late.frames.length).map((frame) => frame.seq), 'a second listener gets the same frames as the first');
  });

  it('sends a message that arrives as the turn ends as the next prompt, never dropping it', async () => {
    const fixture = makeFixture();
    const manager = manage(fixture);
    const info = project(fixture);
    const { id } = created(manager, info);
    const listener = listen(manager, info, id);
    await manager.send(info, id, 'linger a little');
    await until(() => listener.frames.some((frame) => frame.event.type === 'turn_started'));
    const late = await manager.send(info, id, 'late word');
    assert.ok(late.ok);
    assert.equal(late.value.mode, 'steer', 'Pi queued it behind the running turn');
    await until(() => settled(listener.frames) === 2);
    assert.ok(listener.frames.some((frame) => frame.event.type === 'user_message' && frame.event.text === 'late word'));
    assert.ok(listener.frames.some((frame) => frame.event.type === 'text_final' && frame.event.text.includes('you said: late word')));
  });

  it('does not send a queued message again after the operator stops the turn', async () => {
    const fixture = makeFixture();
    const manager = manage(fixture);
    const info = project(fixture);
    const { id } = created(manager, info);
    const listener = listen(manager, info, id);
    await manager.send(info, id, 'linger a little');
    await until(() => listener.frames.some((frame) => frame.event.type === 'turn_started'));
    await manager.send(info, id, 'never mind');
    await manager.abort(info, id);
    await until(() => settled(listener.frames) === 1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(settled(listener.frames), 1);
    assert.ok(!listener.frames.some((frame) => frame.event.type === 'user_message' && frame.event.text === 'never mind'));
  });

  it('stops a turn with abort', async () => {
    const fixture = makeFixture();
    const manager = manage(fixture);
    const info = project(fixture);
    const { id } = created(manager, info);
    const events = listen(manager, info, id);
    const idle = await manager.abort(info, id);
    assert.deepEqual(idle, { ok: true, value: { aborted: false } });
    await manager.send(info, id, 'slow forever');
    await until(() => events.frames.filter((frame) => frame.event.type === 'text_delta').length > 2);
    const aborted = await manager.abort(info, id);
    assert.deepEqual(aborted, { ok: true, value: { aborted: true } });
    await until(() => settled(events.frames) === 1);
    assert.deepEqual(events.frames.at(-1)?.event, { type: 'turn_settled', aborted: true });
    assert.equal((await opened(manager, info, id)).working, false);
  });

  it('survives a daemon restart: listed from the index, history read back through the agent, then continued', async () => {
    const fixture = makeFixture();
    const info = project(fixture);
    const before = manage(fixture);
    const { id } = created(before, info);
    const events = listen(before, info, id);
    await before.send(info, id, 'use the tool');
    await until(() => settled(events.frames) === 1);
    await before.close();
    const after = manage(fixture);
    const listed = after.list(info);
    assert.ok(listed.ok);
    assert.deepEqual(listed.value.map((item) => [item.id, item.running]), [[id, false]]);
    const data = await opened(after, info, id);
    assert.equal(data.historyError, null);
    assert.deepEqual(data.items.map((item) => item.kind), ['user', 'reasoning', 'assistant', 'tool', 'assistant']);
    assert.equal(readInvocation(sessionOf(fixture, id)).resumed, true);
    const next = listen(after, info, id, data.seq);
    await after.send(info, id, 'continue please');
    await until(() => settled(next.frames) === 1);
    const continued = await opened(after, info, id);
    assert.equal(continued.items.length, data.items.length + 2);
  });

  it('stops an idle agent and starts it again with the same session on the next message', async () => {
    const fixture = makeFixture();
    const manager = manage(fixture, { idleMs: 150 });
    const info = project(fixture);
    const { id } = created(manager, info);
    const events = listen(manager, info, id);
    await manager.send(info, id, 'hello');
    await until(() => settled(events.frames) === 1);
    await until(() => {
      const listed = manager.list(info);
      return listed.ok && listed.value[0]?.running === false;
    });
    const data = await opened(manager, info, id);
    assert.equal(data.items.length, 2, 'the transcript stays while a tab listens');
    await manager.send(info, id, 'again');
    await until(() => settled(events.frames) === 2);
    assert.equal(readInvocation(sessionOf(fixture, id)).resumed, true);
    assert.equal((await opened(manager, info, id)).items.length, 4);
  });

  it('refuses a message beyond the cap of running agents, with the config key, and admits it once one is gone', async () => {
    const fixture = makeFixture();
    const manager = manage(fixture, { maxProcesses: 1 });
    const info = project(fixture);
    const one = created(manager, info);
    const two = created(manager, info);
    const events = listen(manager, info, one.id);
    await manager.send(info, one.id, 'hello');
    await until(() => settled(events.frames) === 1);
    const refused = await manager.send(info, two.id, 'hello');
    assert.ok(!refused.ok);
    assert.equal(refused.error.code, 'CONVERSATION_LIMIT');
    assert.match(refused.error.message, /controller\.maxProcesses/u);
    assert.ok((await manager.remove(info, one.id)).ok);
    assert.ok((await manager.send(info, two.id, 'hello')).ok);
  });

  it('deletes a conversation: stops the agent, ends the streams, removes the index entry and the session file', async () => {
    const fixture = makeFixture();
    const manager = manage(fixture);
    const info = project(fixture);
    const { id } = created(manager, info);
    const events = listen(manager, info, id);
    await manager.send(info, id, 'hello');
    await until(() => settled(events.frames) === 1);
    assert.equal(existsSync(sessionOf(fixture, id)), true);
    assert.ok((await manager.remove(info, id)).ok);
    assert.deepEqual(events.messages.at(-1), { kind: 'closed', reason: 'deleted' });
    assert.equal(existsSync(sessionOf(fixture, id)), false);
    assert.deepEqual(manager.list(info), { ok: true, value: [] });
    const gone = await manager.open(info, id);
    assert.ok(!gone.ok);
    assert.equal(gone.error.code, 'CONVERSATION_NOT_FOUND');
  });

  it('reports a crashed agent in the conversation and starts a new one on the next message', async () => {
    const fixture = makeFixture();
    const manager = manage(fixture);
    const info = project(fixture);
    const { id } = created(manager, info);
    const events = listen(manager, info, id);
    await manager.send(info, id, 'please exit');
    await until(() => settled(events.frames) === 1);
    assert.ok(events.frames.some((frame) => frame.event.type === 'error' && frame.event.code === 'CONTROLLER_EXITED'));
    assert.deepEqual(events.frames.at(-1)?.event, { type: 'turn_settled', aborted: true });
    await manager.send(info, id, 'hello again');
    await until(() => settled(events.frames) === 2);
  });

  it('rejects ids that are not conversations and project ids that are not folder names', async () => {
    const fixture = makeFixture();
    const manager = manage(fixture);
    const info = project(fixture);
    for (const id of ['c-../../x', '../x', 'c-123', '']) {
      const result = await manager.open(info, id);
      assert.ok(!result.ok);
      assert.equal(result.error.code, 'CONVERSATION_NOT_FOUND');
    }
    const unsafe = manager.list({ id: '../escape', path: fixture.project });
    assert.ok(!unsafe.ok);
    assert.equal((await manager.send(info, 'c-aaaaaaaaaaaa', 'x')).ok, false);
    const { id } = created(manager, info);
    const empty = await manager.send(info, id, '   ');
    assert.ok(!empty.ok);
    assert.equal(empty.error.code, 'INVALID_BODY');
  });

  it('stops every agent and ends every stream on close', async () => {
    const fixture = makeFixture();
    const manager = manage(fixture);
    const info = project(fixture);
    const { id } = created(manager, info);
    const events = listen(manager, info, id);
    await manager.send(info, id, 'slow thing');
    await until(() => events.frames.some((frame) => frame.event.type === 'text_delta'));
    await manager.close();
    assert.deepEqual(events.messages.at(-1), { kind: 'closed', reason: 'shutdown' });
    const after = await manager.open(info, id);
    assert.ok(!after.ok);
  });

  it('reports a history that cannot be loaded instead of failing the page', async () => {
    const fixture = makeFixture();
    const info = project(fixture);
    const good = manage(fixture);
    const { id } = created(good, info);
    const events = listen(good, info, id);
    await good.send(info, id, 'hello');
    await until(() => settled(events.frames) === 1);
    await good.close();
    const broken = manage(fixture, { controller: { ...fixture.config, piBin: join(fixture.root, 'no-such-pi') } });
    const data = await opened(broken, info, id);
    assert.deepEqual(data.items, []);
    assert.equal(data.historyError?.code, 'CONTROLLER_BINARY_NOT_FOUND');
    assert.equal(data.conversation.id, id);
  });

  it('starts the agent with the project override for the model', async () => {
    const fixture = makeFixture();
    const info: ProjectInfo = { ...project(fixture), controller: { model: 'override-model' } };
    const manager = manage(fixture);
    const { id } = created(manager, info);
    const events = listen(manager, info, id);
    await manager.send(info, id, 'hello');
    await until(() => settled(events.frames) === 1);
    const { argv } = readInvocation(sessionOf(fixture, id));
    assert.equal(argv[argv.indexOf('--model') + 1], 'override-model');
  });
});
