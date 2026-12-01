import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { bearer, eventually, json, openStream, send, startHarness, touchTasks, type Harness } from './harness.js';

const REPLAYS = ['next-empty.json', 'handmade-next-accepted.json', 'next.json'];

function latestId(h: Harness): number {
  const project = h.hub.get('alpha');
  return project?.available === true ? project.events.latestId() : -1;
}

/** Makes the stub answer differently, touches the ledger, and waits for the daemon to notice. */
async function changeTasks(h: Harness, round: number): Promise<void> {
  const before = latestId(h);
  h.stub.set({ replay: { next: REPLAYS[round % REPLAYS.length] ?? 'next.json' } });
  touchTasks(h.projectPath('alpha'), round + 1);
  await eventually(() => latestId(h) > before);
}

async function settled(h: Harness): Promise<number> {
  let last = -1;
  await eventually(async () => {
    const current = latestId(h);
    await new Promise((resolve) => setTimeout(resolve, 250));
    const stable = current === latestId(h) && current === last;
    last = current;
    return stable;
  });
  return last;
}

function frameIds(text: string): number[] {
  return [...text.matchAll(/^id: (\d+)$/gm)].map((match) => Number(match[1]));
}

describe('events stream', () => {
  let h: Harness;
  before(async () => {
    h = await startHarness({ hub: { eventBuffer: 3 }, server: { heartbeatMs: 60 } });
  });
  after(async () => {
    await h.close();
  });

  const events = (headers: Record<string, string> = {}): ReturnType<typeof openStream> =>
    openStream(h, '/api/projects/alpha/events', { ...bearer(), ...headers });

  it('needs the key', async () => {
    assert.equal((await send(h, { path: '/api/projects/alpha/events' })).status, 401);
  });

  it('delivers an event with the changed parts after a fixture change, and sends heartbeats', async () => {
    const stream = await events();
    try {
      assert.equal(stream.status, 200);
      assert.match(stream.headers['content-type'] ?? '', /^text\/event-stream/);
      await changeTasks(h, 0);
      await eventually(() => stream.text().includes('event: snapshot'));
      const data = /event: snapshot\ndata: (.+)\n/.exec(stream.text())?.[1];
      assert.ok(data !== undefined);
      const parsed: unknown = JSON.parse(data);
      assert.ok(typeof parsed === 'object' && parsed !== null && 'parts' in parsed && Array.isArray(parsed.parts) && parsed.parts.includes('tasks'));
      await eventually(() => stream.text().includes(': heartbeat'));
    } finally {
      stream.close();
    }
  });

  it('replays what a client missed from Last-Event-ID', async () => {
    const latest = await settled(h);
    const stream = await events({ 'last-event-id': String(latest - 1) });
    try {
      await eventually(() => frameIds(stream.text()).includes(latest));
      assert.equal(frameIds(stream.text()).includes(latest - 1), false);
      assert.equal(stream.text().includes('event: resync'), false);
    } finally {
      stream.close();
    }
  });

  it('sends one resync when the id is older than the buffer or from a previous run', async () => {
    for (let round = 1; round <= 3; round += 1) {
      await changeTasks(h, round);
    }
    const latest = await settled(h);
    for (const stale of ['0', String(latest + 100)]) {
      const stream = await events({ 'last-event-id': stale });
      try {
        await eventually(() => stream.text().includes('event: resync'));
        assert.equal((stream.text().match(/event: resync/g) ?? []).length, 1);
        assert.equal(stream.text().includes('event: snapshot'), false);
        assert.deepEqual(frameIds(stream.text()), [latest]);
      } finally {
        stream.close();
      }
    }
  });

  it('puts the id of the snapshot in the snapshot, so a page can resume from it', async () => {
    const latest = await settled(h);
    const body = json(await send(h, { path: '/api/projects/alpha', headers: bearer() }));
    assert.ok(typeof body === 'object' && body !== null && 'data' in body && typeof body.data === 'object' && body.data !== null && 'eventId' in body.data);
    assert.equal(body.data.eventId, latest);
  });
});
