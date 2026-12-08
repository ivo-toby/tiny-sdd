import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { createConversationManager, type ConversationManager } from '../conversations/manager.js';
import { makeFixture, until, type Fixture } from '../conversations/test-support.js';
import { isRecord } from '../result.js';
import { bearer, errorCode, eventually, json, openStream, sameOrigin, send, startHarness, type Harness, type Reply } from './harness.js';

function data(reply: Reply): Record<string, unknown> {
  const body = json(reply);
  const value = isRecord(body) ? body['data'] : undefined;
  assert.ok(isRecord(value), reply.text);
  return value;
}

function frames(text: string): { seq: number; type: string }[] {
  return [...text.matchAll(/^id: (\d+)\nevent: conversation\ndata: (.*)$/gm)].map((match) => {
    const parsed: unknown = JSON.parse(match[2] ?? '');
    const event = isRecord(parsed) ? parsed['event'] : undefined;
    return { seq: Number(match[1]), type: isRecord(event) && typeof event['type'] === 'string' ? event['type'] : '' };
  });
}

describe('conversation routes', () => {
  let h: Harness;
  let fixture: Fixture;
  let manager: ConversationManager;
  const base = '/api/projects/alpha/conversations';

  before(async () => {
    fixture = makeFixture();
    manager = createConversationManager({ ...fixture.options(), idleMs: 60_000 });
    h = await startHarness({ projects: [{ name: 'alpha' }, { name: 'bare', initialised: false }], server: { conversations: manager, heartbeatMs: 60 } });
  });
  after(async () => {
    await manager.close();
    await h.close();
  });

  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = { ...bearer(), ...sameOrigin(h) }): Promise<Reply> =>
    send(h, { method, path, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

  async function create(): Promise<string> {
    const reply = await call('POST', base);
    assert.equal(reply.status, 200, reply.text);
    const conversation = data(reply)['conversation'];
    assert.ok(isRecord(conversation) && typeof conversation['id'] === 'string');
    return conversation['id'];
  }

  it('needs a session, and a state-changing call also needs a same-origin Origin and the right Host', async () => {
    assert.equal((await send(h, { path: base })).status, 401);
    assert.equal((await send(h, { method: 'POST', path: base, headers: sameOrigin(h) })).status, 401);
    const noOrigin = await send(h, { method: 'POST', path: base, headers: bearer() });
    assert.equal(noOrigin.status, 403);
    assert.equal(errorCode(noOrigin), 'ORIGIN_NOT_ALLOWED');
    const foreign = await send(h, { method: 'DELETE', path: `${base}/c-aaaaaaaaaaaa`, headers: { ...bearer(), origin: 'http://evil.example' } });
    assert.equal(foreign.status, 403);
    const host = await send(h, { path: base, headers: { ...bearer(), host: 'evil.example' } });
    assert.equal(host.status, 421);
    assert.equal(errorCode(await send(h, { path: `${base}/c-aaaaaaaaaaaa/stream` })), 'UNAUTHENTICATED');
  });

  it('lists, creates, opens and deletes a conversation', async () => {
    assert.deepEqual(data(await call('GET', base, undefined, bearer())), { conversations: [] });
    const id = await create();
    const listed = data(await call('GET', base, undefined, bearer()))['conversations'];
    assert.ok(Array.isArray(listed) && listed.length === 1);
    const opened = data(await call('GET', `${base}/${id}`, undefined, bearer()));
    assert.deepEqual(opened['items'], []);
    assert.equal(opened['working'], false);
    assert.equal(opened['historyError'], null);
    const removed = await call('DELETE', `${base}/${id}`);
    assert.deepEqual(data(removed), { deleted: true });
    const gone = await call('GET', `${base}/${id}`, undefined, bearer());
    assert.equal(gone.status, 404);
    assert.equal(errorCode(gone), 'CONVERSATION_NOT_FOUND');
  });

  it('sends a message, streams it to two tabs, and a late tab gets the running turn', async () => {
    const id = await create();
    const first = await openStream(h, `${base}/${id}/stream`, bearer());
    const second = await openStream(h, `${base}/${id}/stream`, bearer());
    assert.equal(first.status, 200);
    assert.match(String(first.headers['content-type']), /text\/event-stream/u);
    const sent = await call('POST', `${base}/${id}/messages`, { text: 'slow stream' });
    assert.deepEqual(data(sent), { mode: 'prompt' });
    await eventually(() => frames(first.text()).filter((frame) => frame.type === 'text_delta').length > 2);
    const late = await openStream(h, `${base}/${id}/stream`, bearer());
    await eventually(() => frames(late.text()).some((frame) => frame.type === 'turn_started'));
    assert.deepEqual(frames(late.text())[0]?.type, 'turn_started');
    const resumed = await openStream(h, `${base}/${id}/stream?after=2`, bearer());
    await eventually(() => frames(resumed.text()).length > 0);
    assert.equal(frames(resumed.text())[0]?.seq, 3);
    const stopped = await call('POST', `${base}/${id}/abort`);
    assert.deepEqual(data(stopped), { aborted: true });
    await eventually(() => frames(second.text()).some((frame) => frame.type === 'turn_settled'));
    assert.deepEqual(
      frames(first.text()).map((frame) => frame.seq),
      frames(second.text()).map((frame) => frame.seq),
      'both tabs see the same frames',
    );
    const ahead = await openStream(h, `${base}/${id}/stream?after=9999`, bearer());
    await eventually(() => ahead.text().includes('event: resync'));
    const header = await openStream(h, `${base}/${id}/stream`, { ...bearer(), 'last-event-id': '3' });
    await eventually(() => frames(header.text()).length > 0);
    assert.equal(frames(header.text())[0]?.seq, 4);
    await call('DELETE', `${base}/${id}`);
    await eventually(() => first.text().includes('event: closed'));
    assert.match(first.text(), /"reason":"deleted"/u);
    await eventually(() => first.ended());
    for (const stream of [first, second, late, resumed, ahead, header]) {
      stream.close();
    }
  });

  it('refuses a bad message body, a missing conversation and an unavailable project', async () => {
    const id = await create();
    for (const body of [{}, { text: '' }, { text: '  ' }, { text: 5 }, { text: 'x'.repeat(16_001) }, 'text']) {
      const reply = await call('POST', `${base}/${id}/messages`, body);
      assert.equal(reply.status, 400, JSON.stringify(body).slice(0, 40));
      assert.equal(errorCode(reply), 'INVALID_BODY');
    }
    const big = await call('POST', `${base}/${id}/messages`, { text: 'x'.repeat(70_000) });
    assert.equal(errorCode(big), 'BODY_TOO_LARGE');
    const badTitle = await call('POST', base, { title: 5 });
    assert.equal(errorCode(badTitle), 'INVALID_BODY');
    const missing = await call('POST', `${base}/c-aaaaaaaaaaaa/messages`, { text: 'hi' });
    assert.equal(errorCode(missing), 'CONVERSATION_NOT_FOUND');
    const unknown = await call('GET', '/api/projects/nope/conversations', undefined, bearer());
    assert.equal(errorCode(unknown), 'PROJECT_NOT_FOUND');
    const bare = await call('POST', '/api/projects/bare/conversations');
    assert.equal(errorCode(bare), 'PROJECT_UNAVAILABLE');
    await call('DELETE', `${base}/${id}`);
  });

  it('keeps the feature and step a conversation was started from, and refuses a half or unknown link', async () => {
    const reply = await call('POST', base, { title: 'Talk', feature: 'notify-reviews', step: 'brief' });
    assert.equal(reply.status, 200, reply.text);
    const linked = data(reply)['conversation'];
    assert.ok(isRecord(linked) && typeof linked['id'] === 'string');
    assert.equal(linked['feature'], 'notify-reviews');
    assert.equal(linked['step'], 'brief');
    const plain = await call('POST', base);
    const loose = data(plain)['conversation'];
    assert.ok(isRecord(loose));
    assert.equal(loose['feature'], null);
    assert.equal(loose['step'], null);
    const listed = data(await call('GET', base, undefined, bearer()))['conversations'];
    assert.ok(Array.isArray(listed));
    assert.ok(listed.some((entry) => isRecord(entry) && entry['id'] === linked['id'] && entry['feature'] === 'notify-reviews'));
    for (const body of [{ feature: 'notify-reviews' }, { step: 'brief' }, { feature: 'Not A Feature', step: 'brief' }, { feature: 'notify-reviews', step: 'tasks' }, { feature: 5, step: 'brief' }]) {
      const refused = await call('POST', base, body);
      assert.equal(errorCode(refused), 'INVALID_BODY', JSON.stringify(body));
    }
    await call('DELETE', `${base}/${linked['id']}`);
    await call('DELETE', `${base}/${String(loose['id'])}`);
  });

  it('says which config key is missing, and which limit was hit', async () => {
    const empty = makeFixture();
    const open = createConversationManager({ ...empty.options({ controller: undefined }), idleMs: 60_000 });
    const second = await startHarness({ server: { conversations: open } });
    const refused = await send(second, { method: 'POST', path: base, headers: { ...bearer(), ...sameOrigin(second) } });
    assert.equal(refused.status, 409);
    assert.equal(errorCode(refused), 'CONTROLLER_NOT_CONFIGURED');
    assert.match(refused.text, /controller\.provider/u);
    await open.close();
    await second.close();
    assert.equal(existsSync(empty.dataDir), false, 'nothing is written when the controller is not configured');
  });

  it('lists nothing and refuses to start one when the server was given no manager', async () => {
    const plain = await startHarness();
    const headers = { ...bearer(), ...sameOrigin(plain) };
    assert.deepEqual(data(await send(plain, { path: base, headers: bearer() })), { conversations: [] });
    assert.equal(errorCode(await send(plain, { method: 'POST', path: base, headers })), 'CONTROLLER_NOT_CONFIGURED');
    await plain.close();
  });

  it('keeps the daemon-wide cap visible in the refusal', async () => {
    const capped = makeFixture();
    const limited = createConversationManager({ ...capped.options(), maxProcesses: 1, idleMs: 60_000 });
    const third = await startHarness({ server: { conversations: limited } });
    const headers = { ...bearer(), ...sameOrigin(third) };
    const make = async (): Promise<string> => {
      const reply = await send(third, { method: 'POST', path: base, headers });
      const conversation = data(reply)['conversation'];
      assert.ok(isRecord(conversation) && typeof conversation['id'] === 'string');
      return conversation['id'];
    };
    const [one, two] = [await make(), await make()];
    const sentOne = await send(third, { method: 'POST', path: `${base}/${one}/messages`, headers, body: JSON.stringify({ text: 'hello' }) });
    assert.equal(sentOne.status, 200, sentOne.text);
    await until(async () => data(await send(third, { path: `${base}/${one}`, headers: bearer() }))['working'] === false);
    const sentTwo = await send(third, { method: 'POST', path: `${base}/${two}/messages`, headers, body: JSON.stringify({ text: 'hello' }) });
    assert.equal(sentTwo.status, 429);
    assert.equal(errorCode(sentTwo), 'CONVERSATION_LIMIT');
    await limited.close();
    await third.close();
  });
});
