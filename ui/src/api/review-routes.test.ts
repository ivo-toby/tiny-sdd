import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Transcript } from '../conversations/transcript.js';
import { fail, isRecord, ok, type Result } from '../result.js';
import type { ReviewEngine } from '../review/engine.js';
import type { ReviewStream } from '../review/reviewer.js';
import type { LiveReview } from '../review/engine.js';
import { eventually, bearer, errorCode, json, openStream, sameOrigin, send, startHarness, type Harness, type Reply } from './harness.js';
import type { ReviewLoopSummary, ReviewLoopView, ReviewSettingsView } from './review-contract.js';

const RUN = 'worker-2026-12-01T10-00-05-000Z-abcd1234';
const SETTINGS: ReviewSettingsView = { enabled: true, threshold: 'P2', maxRounds: 3, operatorSet: true, autoAccept: { requested: false, available: false, reason: 'no checks' }, reviewer: { provider: 'p', model: 'm' }, problem: null, armedAt: null };

const SUMMARY: ReviewLoopSummary = { taskId: 'alpha', mode: 'loop', state: 'clean', threshold: 'P2', maxRounds: 3, round: 1, runId: RUN, rounds: [], reason: null, autoAccept: { requested: false, applied: false, note: null }, updatedAt: '2026-12-01T10:00:00.000Z' };
const VIEW: ReviewLoopView = { ...SUMMARY, rounds: [{ n: 1, runId: RUN, state: 'done', counts: null, blocking: 0, reportPath: 'docs/reviews/alpha/round-1.md', startedAt: 'a', finishedAt: 'b', reviewer: 'p/m', verdict: 'clean', summary: 's', findings: [], failure: null, live: false }] };

interface Fake extends ReviewEngine {
  readonly calls: string[];
  live: { run: LiveReview; round: number } | undefined;
  override: ReviewLoopView | undefined;
}

function fakeEngine(): Fake {
  const calls: string[] = [];
  const engine: Fake = {
    calls,
    live: undefined,
    override: undefined,
    start: () => undefined,
    close: () => Promise.resolve(),
    request: () => undefined,
    idle: () => Promise.resolve(),
    snapshotData: () => ({ settings: SETTINGS, loops: { alpha: SUMMARY } }),
    loopOf: (_project, taskId) => engine.override ?? (taskId === 'alpha' ? VIEW : null),
    liveRun: () => engine.live,
    stop: (_project, taskId): Promise<Result<{ readonly stopped: true }>> => {
      calls.push(`stop ${taskId}`);
      return Promise.resolve(taskId === 'alpha' ? ok({ stopped: true }) : fail('REVIEW_NOT_FOUND', 'nothing to stop'));
    },
    startManual: (_project, taskId, runId): Promise<Result<ReviewLoopSummary>> => {
      calls.push(`start ${taskId} ${runId}`);
      return Promise.resolve(taskId === 'busy' ? fail('REVIEW_BUSY', 'busy') : ok(SUMMARY));
    },
  };
  return engine;
}

function post(h: Harness, path: string, body?: unknown): Promise<Reply> {
  return send(h, { method: 'POST', path: `/api/projects/alpha/tasks/${path}`, headers: { ...bearer(), ...sameOrigin(h) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

function dataOf(reply: Reply): Record<string, unknown> {
  const body = json(reply);
  const value = isRecord(body) ? body['data'] : undefined;
  assert.ok(isRecord(value), reply.text);
  return value;
}

describe('review routes', () => {
  let h: Harness;
  const engine = fakeEngine();

  before(async () => {
    h = await startHarness({ server: { review: engine } });
    const reports = join(h.projectPath('alpha'), 'docs', 'reviews', 'alpha');
    mkdirSync(reports, { recursive: true });
    writeFileSync(join(reports, 'round-1.md'), '# Review\n\nAll fine.');
  });
  after(async () => {
    await h.close();
  });

  it('reads need a session and a known project', async () => {
    const url = '/api/projects/alpha/tasks/alpha/review-loop';
    assert.equal((await send(h, { path: url })).status, 401);
    assert.equal((await send(h, { path: '/api/projects/none/tasks/alpha/review-loop', headers: bearer() })).status, 404);
    assert.equal((await send(h, { path: '/api/projects/alpha/tasks/alpha/review-loop/rounds/1/stream' })).status, 401);
  });

  it('reads the loop with its rounds, the settings and the report text', async () => {
    const data = dataOf(await send(h, { path: '/api/projects/alpha/tasks/alpha/review-loop', headers: bearer() }));
    assert.deepEqual(data['settings'], SETTINGS);
    assert.deepEqual(data['loop'], VIEW);
    assert.deepEqual(data['reports'], { 1: { path: 'docs/reviews/alpha/round-1.md', text: '# Review\n\nAll fine.', truncated: false } });
  });

  it('answers a task without a loop with loop null and no reports', async () => {
    const data = dataOf(await send(h, { path: '/api/projects/alpha/tasks/other/review-loop', headers: bearer() }));
    assert.equal(data['loop'], null);
    assert.deepEqual(data['reports'], {});
  });

  it('reports a report file that is a link out of the project as an error, not as text', async () => {
    const outside = join(h.root, 'secret.md');
    writeFileSync(outside, 'secret');
    const folder = join(h.projectPath('alpha'), 'docs', 'reviews', 'alpha');
    symlinkSync(outside, join(folder, 'round-2.md'));
    engine.override = { ...VIEW, rounds: VIEW.rounds.map((round) => ({ ...round, n: 2, reportPath: 'docs/reviews/alpha/round-2.md' })) };
    try {
      const data = dataOf(await send(h, { path: '/api/projects/alpha/tasks/alpha/review-loop', headers: bearer() }));
      const reports = data['reports'];
      assert.ok(isRecord(reports) && isRecord(reports['2']) && isRecord(reports['2']['error']));
      assert.equal(reports['2']['error']['code'], 'FILE_OUTSIDE_PROJECT');
      assert.ok(!JSON.stringify(data).includes('secret'));
    } finally {
      engine.override = undefined;
    }
  });

  it('writes need a session, the same Origin, JSON and a small body', async () => {
    for (const path of ['alpha/review-loop/stop', 'alpha/review-loop/start']) {
      const url = `/api/projects/alpha/tasks/${path}`;
      const body = JSON.stringify({ runId: RUN });
      assert.equal((await send(h, { method: 'POST', path: url, headers: sameOrigin(h), body })).status, 401, `${path} without a session`);
      assert.equal((await send(h, { method: 'POST', path: url, headers: { ...bearer(), 'content-type': 'application/json' }, body })).status, 403, `${path} without Origin`);
      assert.equal((await send(h, { method: 'POST', path: url, headers: { ...bearer(), origin: 'http://evil.example', 'content-type': 'application/json' }, body })).status, 403, `${path} foreign Origin`);
      assert.equal((await send(h, { method: 'POST', path: url, headers: { ...bearer(), ...sameOrigin(h), host: 'evil.example' }, body })).status, 421, `${path} foreign Host`);
      assert.equal((await send(h, { method: 'POST', path: url, headers: { ...bearer(), ...sameOrigin(h) }, body: JSON.stringify({ runId: 'x'.repeat(70_000) }) })).status, 413, `${path} too large`);
      assert.equal((await send(h, { path: url, headers: bearer() })).status, 405, `${path} by GET`);
    }
    assert.deepEqual(engine.calls, []);
  });

  it('stops a loop, and passes the refusal for a task without one', async () => {
    assert.deepEqual(dataOf(await post(h, 'alpha/review-loop/stop')), { stopped: true });
    const none = await post(h, 'other/review-loop/stop', {});
    assert.deepEqual([none.status, errorCode(none)], [404, 'REVIEW_NOT_FOUND']);
    assert.equal((await post(h, 'alpha/review-loop/stop', { extra: 1 })).status, 400);
    assert.deepEqual(engine.calls, ['stop alpha', 'stop other']);
  });

  it('starts a review by hand for a valid run id only', async () => {
    engine.calls.length = 0;
    assert.deepEqual(dataOf(await post(h, 'alpha/review-loop/start', { runId: RUN })), { loop: SUMMARY });
    for (const body of [{}, { runId: 'nope' }, { runId: RUN, extra: 1 }, { runId: 5 }, [RUN], { runId: '../x' }]) {
      const reply = await post(h, 'alpha/review-loop/start', body);
      assert.deepEqual([reply.status, errorCode(reply)], [400, 'INVALID_BODY'], JSON.stringify(body));
    }
    const busy = await post(h, 'busy/review-loop/start', { runId: RUN });
    assert.deepEqual([busy.status, errorCode(busy)], [409, 'REVIEW_BUSY']);
    assert.deepEqual(engine.calls, [`start alpha ${RUN}`, `start busy ${RUN}`]);
  });

  it('streams a running review: replays what happened, follows what comes, closes when it ends', async () => {
    const transcript = new Transcript();
    transcript.apply({ type: 'turn_started' }, 'now');
    const listeners = new Set<(message: ReviewStream) => void>();
    engine.live = { run: { transcript, listeners }, round: 1 };
    const stream = await openStream(h, '/api/projects/alpha/tasks/alpha/review-loop/rounds/1/stream', bearer());
    assert.equal(stream.status, 200);
    await eventually(() => stream.text().includes('event: conversation'));
    await eventually(() => listeners.size === 1);
    for (const listener of listeners) {
      listener({ kind: 'closed' });
    }
    await eventually(() => stream.ended());
    assert.match(stream.text(), /event: closed/u);
    assert.equal(listeners.size, 0);
    engine.live = undefined;
  });

  it('closes at once for a round that is not running', async () => {
    const stream = await openStream(h, '/api/projects/alpha/tasks/alpha/review-loop/rounds/2/stream', bearer());
    await eventually(() => stream.ended());
    assert.match(stream.text(), /event: closed/u);
  });
});

describe('the project snapshot', () => {
  it('carries the review settings and loops, off by default', async () => {
    const plain = await startHarness();
    try {
      const reply = await send(plain, { path: '/api/projects/alpha', headers: bearer() });
      const review = dataOf(reply)['review'];
      assert.ok(isRecord(review) && isRecord(review['settings']));
      assert.equal(review['settings']['enabled'], false);
      assert.equal(review['settings']['operatorSet'], false);
      assert.deepEqual(review['loops'], {});
    } finally {
      await plain.close();
    }
  });
});
