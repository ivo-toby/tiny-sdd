import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fail, ok, type Result } from '../result.js';
import type { RunCompleteData, RunEvent, RunEventsPage, RunProblemData } from '../tinysdd/types.js';
import { createRunStreams, type RunSink } from './run-stream.js';

const RUN = 'worker-2026-12-01T10-00-05-000Z-abcd1234';
const PROJECT = '/projects/demo';

function event(index: number): RunEvent {
  return { index, time: null, kind: 'tool_call', tool: 'read', path: `src/${String(index)}.ts` };
}

interface FakeRun {
  readonly calls: { at: number; after: number }[];
  readonly grow: (count: number) => void;
  readonly finish: () => void;
  readonly breakWith: (next: { code: 'RUN_NOT_FOUND' | 'TINYSDD_TIMEOUT'; message: string } | null) => void;
  readonly read: (path: string, runId: string, after: number) => Promise<Result<RunEventsPage>>;
}

/** A run that the test grows; `read` answers like `worker events` and counts its calls. */
function fakeRun(): FakeRun {
  const events: RunEvent[] = [];
  const state: { outcome: string | null; failure: { code: 'RUN_NOT_FOUND' | 'TINYSDD_TIMEOUT'; message: string } | null } = { outcome: null, failure: null };
  const calls: { at: number; after: number }[] = [];
  return {
    calls,
    grow: (count) => {
      for (let i = 0; i < count; i += 1) {
        events.push(event(events.length + 1));
      }
    },
    finish: () => {
      state.outcome = 'completed';
    },
    breakWith: (next) => {
      state.failure = next;
    },
    read: (_path, _runId, after) => {
      calls.push({ at: Date.now(), after });
      if (state.failure !== null) {
        return Promise.resolve(fail(state.failure.code, state.failure.message));
      }
      const page = events.filter((item) => item.index > after);
      return Promise.resolve(ok({ runId: RUN, runner: 'pi', events: page, nextCursor: page.at(-1)?.index ?? after, hasMore: false, complete: state.outcome !== null, outcome: state.outcome }));
    },
  };
}

interface Recorder {
  readonly seen: number[];
  readonly completed: RunCompleteData[];
  readonly problems: RunProblemData[];
  readonly gone: string[];
  readonly sink: RunSink;
}

function recorder(): Recorder {
  const seen: number[] = [];
  const completed: RunCompleteData[] = [];
  const problems: RunProblemData[] = [];
  const gone: string[] = [];
  const sink: RunSink = {
    event: (item) => seen.push(item.index),
    complete: (data) => completed.push(data),
    problem: (data) => problems.push(data),
    gone: (failure) => gone.push(failure.code),
  };
  return { seen, completed, problems, gone, sink };
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, 'timed out');
    await wait(5);
  }
}

describe('run streams', () => {
  it('sends the events found so far, then new ones as the run grows, and ends with complete', async () => {
    const run = fakeRun();
    run.grow(2);
    const streams = createRunStreams({ read: run.read, pollMs: 20, maxPollMs: 40 });
    const one = recorder();
    const sub = await streams.subscribe(PROJECT, RUN, 0, one.sink);
    assert.ok(sub.ok);
    assert.deepEqual(one.seen, [1, 2]);
    run.grow(3);
    await until(() => one.seen.length === 5);
    assert.deepEqual(one.seen, [1, 2, 3, 4, 5], 'each event once, in order');
    run.finish();
    await until(() => one.completed.length === 1);
    assert.deepEqual(one.completed, [{ runId: RUN, outcome: 'completed' }]);
    assert.equal(streams.pollerCount(), 0, 'the poller ends with the run');
  });

  it('resumes after the given index', async () => {
    const run = fakeRun();
    run.grow(6);
    const streams = createRunStreams({ read: run.read, pollMs: 20 });
    const one = recorder();
    await streams.subscribe(PROJECT, RUN, 4, one.sink);
    assert.deepEqual(one.seen, [5, 6]);
  });

  it('completes at once for a run that is already over, and leaves no poller', async () => {
    const run = fakeRun();
    run.grow(2);
    run.finish();
    const streams = createRunStreams({ read: run.read, pollMs: 20 });
    const one = recorder();
    await streams.subscribe(PROJECT, RUN, 0, one.sink);
    assert.deepEqual([one.seen, one.completed.length], [[1, 2], 1]);
    assert.equal(streams.pollerCount(), 0);
  });

  it('shares one poller between subscribers and stops it when the last one leaves', async () => {
    const run = fakeRun();
    run.grow(1);
    const streams = createRunStreams({ read: run.read, pollMs: 25, maxPollMs: 25 });
    const a = recorder();
    const b = recorder();
    const first = await streams.subscribe(PROJECT, RUN, 0, a.sink);
    const second = await streams.subscribe(PROJECT, RUN, 0, b.sink);
    assert.ok(first.ok && second.ok);
    assert.equal(streams.pollerCount(), 1, 'one poller for the run');
    const before = run.calls.length;
    run.grow(1);
    await wait(300);
    const polls = run.calls.length - before;
    assert.ok(polls <= 14, `two subscribers cost one poll per interval, not two (${String(polls)} reads in 300 ms at 25 ms)`);
    assert.deepEqual(a.seen, [1, 2]);
    assert.deepEqual(b.seen, [1, 2]);
    first.value.close();
    assert.equal(streams.pollerCount(), 1, 'one subscriber is left');
    second.value.close();
    assert.equal(streams.pollerCount(), 0);
    const after = run.calls.length;
    await wait(120);
    assert.equal(run.calls.length, after, 'a stopped poller reads nothing more');
  });

  it('keeps a subscriber that joins late gap-free and duplicate-free', async () => {
    const run = fakeRun();
    run.grow(3);
    const streams = createRunStreams({ read: run.read, pollMs: 20, maxPollMs: 20 });
    const early = recorder();
    await streams.subscribe(PROJECT, RUN, 0, early.sink);
    run.grow(2);
    await until(() => early.seen.length === 5);
    const late = recorder();
    await streams.subscribe(PROJECT, RUN, 2, late.sink);
    run.grow(2);
    await until(() => late.seen.length === 7 - 2);
    assert.deepEqual(late.seen, [3, 4, 5, 6, 7]);
    assert.equal(streams.pollerCount(), 1);
  });

  it('backs off while nothing is new and starts over when something is', async () => {
    const run = fakeRun();
    const streams = createRunStreams({ read: run.read, pollMs: 15, maxPollMs: 120 });
    const one = recorder();
    await streams.subscribe(PROJECT, RUN, 0, one.sink);
    await wait(450);
    const stamps = run.calls.map((call) => call.at);
    const gaps = stamps.slice(1).map((at, index) => at - (stamps[index] ?? at));
    assert.ok((gaps.at(-1) ?? 0) > (gaps[1] ?? 0) * 2, `gaps grow: ${gaps.join(', ')}`);
    assert.ok(stamps.length < 15, `${String(stamps.length)} reads in 450 ms`);
  });

  it('refuses a run that cannot be read, and tells subscribers when it disappears', async () => {
    const run = fakeRun();
    run.breakWith({ code: 'RUN_NOT_FOUND', message: 'run not found' });
    const streams = createRunStreams({ read: run.read, pollMs: 20 });
    const refused = await streams.subscribe(PROJECT, RUN, 0, recorder().sink);
    assert.ok(!refused.ok && refused.error.code === 'RUN_NOT_FOUND');
    assert.equal(streams.pollerCount(), 0);

    const live = fakeRun();
    live.grow(1);
    const one = recorder();
    const other = createRunStreams({ read: live.read, pollMs: 20 });
    await other.subscribe(PROJECT, RUN, 0, one.sink);
    live.breakWith({ code: 'RUN_NOT_FOUND', message: 'gone' });
    await until(() => one.gone.length === 1);
    assert.deepEqual(one.gone, ['RUN_NOT_FOUND']);
    assert.equal(other.pollerCount(), 0);
  });

  it('reports a read that keeps failing once and goes on polling', async () => {
    const run = fakeRun();
    run.grow(1);
    const streams = createRunStreams({ read: run.read, pollMs: 10, maxPollMs: 20 });
    const one = recorder();
    await streams.subscribe(PROJECT, RUN, 0, one.sink);
    run.breakWith({ code: 'TINYSDD_TIMEOUT', message: 'slow' });
    await until(() => one.problems.length === 1);
    await wait(150);
    assert.equal(one.problems.length, 1, 'told once per streak');
    run.breakWith(null);
    run.grow(1);
    await until(() => one.seen.length === 2);
    assert.equal(streams.pollerCount(), 1);
  });
});
