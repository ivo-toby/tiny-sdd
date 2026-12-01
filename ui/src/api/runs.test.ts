import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { isRecord } from '../result.js';
import { appendEvents, checkStep, finishRun, FIXTURE_RUN_ID, readStep, runDirectory, startRun, thinkingStep } from '../tinysdd/run-fixtures.js';
import { REAL_CLI } from '../tinysdd/stub-binary.js';
import { bearer, errorCode, eventually, json, openStream, send, startHarness, type Harness, type Reply } from './harness.js';

const OTHER_RUN = 'worker-2026-12-01T11-00-00-000Z-11112222';
const NO_OUTPUT_RUN = 'worker-2026-12-01T12-00-00-000Z-33334444';
const GONE_RUN = 'worker-2026-12-01T13-00-00-000Z-55556666';

function data(reply: Reply): Record<string, unknown> {
  const body = json(reply);
  const value = isRecord(body) ? body['data'] : undefined;
  assert.ok(isRecord(value), reply.text);
  return value;
}

function eventCalls(h: Harness): string[][] {
  return h.stub.calls().filter((call) => call[3] === 'worker' && call[4] === 'events');
}

/** The `run-event` frames of a stream text, as `[id, kind]`. */
function frames(text: string): [number, string][] {
  return [...text.matchAll(/^id: (\d+)\nevent: run-event\ndata: (.+)$/gm)].map((match) => {
    const event: unknown = JSON.parse(match[2] ?? '{}');
    return [Number(match[1]), isRecord(event) ? String(event['kind']) : '?'];
  });
}

describe('run endpoints', () => {
  let h: Harness;
  let project = '';
  const path = (suffix: string, run = FIXTURE_RUN_ID): string => `/api/projects/alpha/runs/${run}${suffix}`;
  const get = (suffix: string, run = FIXTURE_RUN_ID): Promise<Reply> => send(h, { path: path(suffix, run), headers: bearer() });

  before(async () => {
    h = await startHarness({ server: { runPoll: { pollMs: 30, maxPollMs: 60 }, heartbeatMs: 5000 } });
    h.stub.set({ passthrough: { 'worker events': REAL_CLI } });
    project = h.projectPath('alpha');
    startRun(project, FIXTURE_RUN_ID, { events: [...readStep('src/a.ts'), ...thinkingStep('plan it', 'Editing now.', 1000)], workerName: 'qwen' });
    startRun(project, NO_OUTPUT_RUN);
    unlinkSync(join(runDirectory(project, NO_OUTPUT_RUN), 'stdout.jsonl'));
  });
  after(async () => {
    await h.close();
  });

  it('needs the key', async () => {
    for (const suffix of ['', '/events', '/stream']) {
      assert.equal((await send(h, { path: path(suffix) })).status, 401, suffix);
    }
  });

  it('rejects a run id of another shape before the CLI is called', async () => {
    const before = h.stub.calls().length;
    for (const run of ['..', 'worker-', 'worker-a%2Fb', 'launch-1', 'worker-a.b', 'x']) {
      for (const suffix of ['', '/events', '/stream']) {
        const reply = await get(suffix, run);
        assert.equal(reply.status, 400, `${run}${suffix}`);
        assert.equal(errorCode(reply), 'INVALID_RUN_ID');
      }
    }
    assert.equal(h.stub.calls().length, before, 'no CLI call was made');
  });

  it('answers 404 with the CLI codes for a run that does not exist or has no output', async () => {
    const missing = await get('/events', GONE_RUN);
    assert.deepEqual([missing.status, errorCode(missing)], [404, 'RUN_NOT_FOUND']);
    const noOutput = await get('/events', NO_OUTPUT_RUN);
    assert.deepEqual([noOutput.status, errorCode(noOutput)], [404, 'RUN_OUTPUT_MISSING']);
    for (const suffix of ['/stream']) {
      const gone = await get(suffix, GONE_RUN);
      assert.deepEqual([gone.status, errorCode(gone)], [404, 'RUN_NOT_FOUND']);
      const empty = await get(suffix, NO_OUTPUT_RUN);
      assert.deepEqual([empty.status, errorCode(empty)], [404, 'RUN_OUTPUT_MISSING']);
    }
    const info = await get('', GONE_RUN);
    assert.deepEqual([info.status, errorCode(info)], [404, 'RUN_NOT_FOUND']);
    assert.equal((await send(h, { path: `/api/projects/nope/runs/${FIXTURE_RUN_ID}/events`, headers: bearer() })).status, 404);
  });

  it('gives one page of events, from a cursor, with the CLI paging fields', async () => {
    const page = data(await get('/events'));
    assert.equal(page['runner'], 'pi');
    assert.equal(page['complete'], false);
    assert.equal(page['hasMore'], false);
    assert.deepEqual(
      Array.isArray(page['events']) ? page['events'].map((item: unknown) => (isRecord(item) ? [item['index'], item['kind']] : null)) : null,
      [[1, 'tool_call'], [2, 'tool_result'], [3, 'reasoning'], [4, 'assistant_text'], [5, 'usage']],
    );
    const next = data(await get('/events?after=3&limit=1'));
    assert.deepEqual([next['nextCursor'], next['hasMore'], Array.isArray(next['events']) ? next['events'].length : -1], [4, true, 1]);
    for (const query of ['?after=-1', '?after=x', '?limit=0', '?limit=5000', '?limit=1.5']) {
      const reply = await get(`/events${query}`);
      assert.deepEqual([reply.status, errorCode(reply)], [400, 'INVALID_QUERY'], query);
    }
  });

  it('reports what the run folder retains, and nothing else', async () => {
    const info = data(await get(''));
    assert.deepEqual(info, {
      runId: FIXTURE_RUN_ID,
      taskId: 'T-002',
      startedAt: '2026-12-01T10:00:05.000Z',
      runner: 'pi',
      provider: 'local',
      model: 'qwen3-coder-30b',
      worker: 'qwen',
      limits: { maxToolCalls: 40, maxCheckRuns: 5, timeoutMs: 600_000 },
      outcome: null,
      durationMs: null,
    });
    const bare = data(await get('', NO_OUTPUT_RUN));
    assert.equal(bare['worker'], null, 'no worker selection record: no worker name');
  });

  it('does not read a run file that is a link out of the run folder', async () => {
    const run = 'worker-2026-12-01T14-00-00-000Z-77778888';
    const directory = startRun(project, run, { runtime: null });
    writeFileSync(join(project, 'decoy.json'), JSON.stringify({ adapter: 'pi', model: 'LEAKED', limits: { maxToolCalls: 1 } }));
    symlinkSync(join(project, 'decoy.json'), join(directory, 'runtime.json'));
    const info = data(await get('', run));
    assert.deepEqual([info['model'], info['runner']], [null, null]);
  });

  it('streams the events found, new ones as the output grows, and ends with the outcome', async () => {
    const run = 'worker-2026-12-01T15-00-00-000Z-99990000';
    startRun(project, run, { events: readStep('src/a.ts') });
    const stream = await openStream(h, path('/stream', run), bearer());
    try {
      assert.equal(stream.status, 200);
      assert.match(stream.headers['content-type'] ?? '', /^text\/event-stream/);
      await eventually(() => frames(stream.text()).length === 2);
      appendEvents(project, run, checkStep(false, 5000));
      await eventually(() => frames(stream.text()).length === 4);
      appendEvents(project, run, thinkingStep('t', 'done', 9000));
      finishRun(project, run, 'completed');
      await eventually(() => stream.ended());
      assert.deepEqual(
        frames(stream.text()).map(([id]) => id),
        [1, 2, 3, 4, 5, 6, 7, 8],
        'ids are the event indexes, each once; the last is the outcome event',
      );
      assert.equal(frames(stream.text()).at(-1)?.[1], 'outcome');
      assert.match(stream.text(), /event: complete\ndata: \{"runId":"worker-2026-12-01T15-00-00-000Z-99990000","outcome":"completed"\}/);
    } finally {
      stream.close();
    }
  });

  it('resumes from Last-Event-ID and from ?lastEventId=, and replays complete for a finished run', async () => {
    const run = 'worker-2026-12-01T16-00-00-000Z-aaaa0000';
    startRun(project, run, { events: [...readStep('a'), ...readStep('b')] });
    finishRun(project, run, 'tool_limit');
    const viaHeader = await openStream(h, path('/stream', run), { ...bearer(), 'last-event-id': '3' });
    await eventually(() => viaHeader.ended());
    assert.deepEqual(frames(viaHeader.text()).map(([id]) => id), [4, 5], 'events 4 (the last read result) and the outcome');
    const viaQuery = await openStream(h, `${path('/stream', run)}?lastEventId=5`, bearer());
    await eventually(() => viaQuery.ended());
    assert.deepEqual(frames(viaQuery.text()), []);
    assert.match(viaQuery.text(), /event: complete\ndata: \{[^}]*"outcome":"tool_limit"/);
    const bad = await send(h, { path: `${path('/stream', run)}?lastEventId=abc`, headers: bearer() });
    assert.deepEqual([bad.status, errorCode(bad)], [400, 'INVALID_QUERY']);
  });

  it('shares one poller between two subscribers of a run and stops it when both leave', async () => {
    const run = 'worker-2026-12-01T17-00-00-000Z-bbbb0000';
    startRun(project, run, { events: readStep('a') });
    const a = await openStream(h, path('/stream', run), bearer());
    const b = await openStream(h, path('/stream', run), bearer());
    try {
      await eventually(() => frames(a.text()).length === 2 && frames(b.text()).length === 2);
      appendEvents(project, run, readStep('b', 2000));
      await eventually(() => frames(a.text()).length === 4 && frames(b.text()).length === 4);
      assert.deepEqual(frames(a.text()), frames(b.text()));
    } finally {
      a.close();
      b.close();
    }
    const seen = (): number => eventCalls(h).filter((call) => call.includes(run)).length;
    let last = -1;
    await eventually(async () => {
      const now = seen();
      await new Promise((resolve) => setTimeout(resolve, 250));
      const quiet = now === seen() && now === last;
      last = now;
      return quiet;
    });
    const settled = seen();
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(seen(), settled, 'no read after both subscribers left');
  });

  it('keeps run folders out of reach of other runs: the id names one folder only', async () => {
    mkdirSync(join(project, '.tinysdd', 'runs', OTHER_RUN), { recursive: true });
    const reply = await get('/events', `${OTHER_RUN}%2F..%2F..%2F..`);
    assert.equal(reply.status, 400);
  });
});
