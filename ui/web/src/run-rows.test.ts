import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RunEvent, RunInfoData } from '../../src/api/contract.js';
import { isRunEvent, isRunEventsPage } from './run-events.js';
import {
  addToCounts,
  atBottom,
  BOTTOM_SLACK_PX,
  followStep,
  growWindow,
  NO_COUNTS,
  ROW_CAP,
  ROW_MAX,
  rowOf,
  runStatus,
  tokenLine,
  usedOfLimit,
  widerCap,
  windowFor,
  type EventRow,
  type RunCounts,
} from './run-rows.js';
import { at } from './test-fixtures.js';

const BASE = { index: 1, time: null } as const;

function rowFor(event: RunEvent): EventRow {
  const row = rowOf(event);
  assert.ok(row !== null);
  return row;
}

describe('rowOf', () => {
  it('shows a tool call as the tool and its path, under the tools filter', () => {
    const row = rowFor({ ...BASE, kind: 'tool_call', tool: 'edit', path: 'src/a.ts' });
    assert.deepEqual([row.label, row.summary, row.detail, row.group, row.full], ['Tool', 'edit', 'src/a.ts', 'tools', null]);
    assert.equal(rowFor({ ...BASE, kind: 'tool_call', tool: 'run_checks', path: null }).detail, null);
  });

  it('shows a check as its id and run, a passed or failed pill and the exit code', () => {
    const failed = rowFor({ ...BASE, kind: 'check_run', checkId: 'unit', run: 2, exitCode: 1, timedOut: false, passed: false, text: 'FAIL: expected 3\nat line 4', truncated: false });
    assert.deepEqual([failed.summary, failed.detail, failed.pill, failed.group], ['unit #2', 'exit 1', { tone: 'blocked', label: 'failed' }, 'checks']);
    assert.equal(failed.full, 'FAIL: expected 3\nat line 4');
    const passed = rowFor({ ...BASE, kind: 'check_run', checkId: null, run: null, exitCode: 0, timedOut: false, passed: true, text: '', truncated: false });
    assert.deepEqual([passed.summary, passed.detail, passed.pill?.label, passed.full], ['check', 'exit 0', 'passed', null]);
    const slow = rowFor({ ...BASE, kind: 'check_run', checkId: 'slow', run: 1, exitCode: null, timedOut: true, passed: false, text: '', truncated: false });
    assert.equal(slow.detail, 'timed out');
  });

  it('shows the first line of a text and offers the whole text only when there is more', () => {
    const short = rowFor({ ...BASE, kind: 'assistant_text', text: 'Editing now.', truncated: false });
    assert.deepEqual([short.label, short.summary, short.full, short.tone], ['Says', 'Editing now.', null, 'text']);
    const long = rowFor({ ...BASE, kind: 'assistant_text', text: '\n\n  First line  \nSecond line\n', truncated: false });
    assert.deepEqual([long.summary, long.full], ['First line', 'First line  \nSecond line']);
    const wide = rowFor({ ...BASE, kind: 'assistant_text', text: 'x'.repeat(500), truncated: false });
    assert.equal(wide.summary.length, 161, 'cut at 160 characters with an ellipsis');
    assert.equal(wide.full, 'x'.repeat(500));
    const cut = rowFor({ ...BASE, kind: 'assistant_text', text: 'short', truncated: true });
    assert.match(cut.full ?? '', /keeps only the first 4,000 characters/);
  });

  it('sets reasoning apart from assistant text, in a quieter tone, under the same filter', () => {
    const thought = rowFor({ ...BASE, kind: 'reasoning', text: 'plan\nmore', truncated: false });
    assert.deepEqual([thought.label, thought.tone, thought.group, thought.full], ['Thinks', 'quiet', 'text', 'plan\nmore']);
  });

  it('shows a tool result as ok or failed with its first line, and says so when there is no text', () => {
    const ok = rowFor({ ...BASE, kind: 'tool_result', tool: 'read', ok: true, text: 'line one\nline two', truncated: false });
    assert.deepEqual([ok.pill, ok.summary, ok.detail, ok.full], [{ tone: 'ok', label: 'ok' }, 'line one', 'read', 'line one\nline two']);
    const bad = rowFor({ ...BASE, kind: 'tool_result', tool: 'edit', ok: false, text: '', truncated: false });
    assert.deepEqual([bad.pill?.label, bad.summary], ['failed', '(no text)']);
  });

  it('lists other events quietly with their type, and the outcome always shows', () => {
    const other = rowFor({ ...BASE, kind: 'other', type: 'agent_end' });
    assert.deepEqual([other.label, other.summary, other.tone], ['Event', 'agent_end', 'quiet']);
    const outcome = rowFor({ ...BASE, kind: 'outcome', outcome: 'tool_limit' });
    assert.deepEqual([outcome.group, outcome.pill], [null, { tone: 'blocked', label: 'tool_limit' }]);
    assert.equal(rowFor({ ...BASE, kind: 'outcome', outcome: 'completed' }).pill?.label, 'completed');
  });

  it('gives reasoning without text no row', () => {
    assert.equal(rowOf({ ...BASE, kind: 'reasoning', text: '  \n', truncated: false }), null);
  });

  it('gives usage no row', () => {
    assert.equal(rowOf({ ...BASE, kind: 'usage', input: 1, output: 2, reasoning: null, totalTokens: 3 }), null);
  });

  it('renders the time of an event in the viewer clock, or none', () => {
    assert.equal(rowFor({ ...BASE, kind: 'other', type: 'x' }).time, null);
    assert.match(rowFor({ ...BASE, time: '2026-12-01T10:00:05.000Z', kind: 'other', type: 'x' }).time ?? '', /^\d{2}:\d{2}:\d{2}$/);
  });
});

describe('counters', () => {
  function count(events: readonly RunEvent[]): RunCounts {
    return events.reduce(addToCounts, NO_COUNTS);
  }

  it('counts tool calls (run_checks included) and executed checks from the events', () => {
    const counts = count([
      { ...BASE, kind: 'tool_call', tool: 'read', path: 'a' },
      { ...BASE, kind: 'tool_call', tool: 'run_checks', path: null },
      { ...BASE, kind: 'check_run', checkId: 'unit', run: 1, exitCode: 0, timedOut: false, passed: true, text: '', truncated: false },
      { ...BASE, kind: 'check_run', checkId: 'lint', run: 2, exitCode: 0, timedOut: false, passed: true, text: '', truncated: false },
      { ...BASE, kind: 'tool_result', tool: 'read', ok: true, text: '', truncated: false },
    ]);
    assert.deepEqual([counts.toolCalls, counts.checkRuns, counts.tokens], [2, 2, null]);
  });

  it('adds tokens over usage events, using the total when given and input plus output otherwise; none without usage', () => {
    const counts = count([
      { ...BASE, kind: 'usage', input: 100, output: 20, reasoning: null, totalTokens: 130 },
      { ...BASE, kind: 'usage', input: 50, output: null, reasoning: null, totalTokens: null },
    ]);
    assert.deepEqual(counts.tokens, { input: 150, output: 20, total: 180 });
    assert.equal(count([]).tokens, null);
  });

  it('shows used against the limit, or only the used count without a limit', () => {
    assert.equal(usedOfLimit(12, 40), '12 / 40');
    assert.equal(usedOfLimit(12, null), '12');
  });
});

describe('status', () => {
  const info = (extra: Partial<RunInfoData> = {}): RunInfoData => ({
    runId: 'worker-x',
    taskId: 'T-1',
    startedAt: '2026-12-01T10:00:05.000Z',
    runner: 'pi',
    provider: 'local',
    model: 'qwen',
    worker: 'qwen',
    limits: { maxToolCalls: 40, maxCheckRuns: 5, timeoutMs: 600_000 },
    outcome: null,
    durationMs: null,
    ...extra,
  });

  it('is running from the start in the run id until an outcome arrives', () => {
    const status = runStatus({ info: info(), complete: null, launchState: 'running' });
    assert.deepEqual([status.kind, status.pill.label], ['running', 'running']);
    assert.equal(status.kind === 'running' ? status.since : 'no', '2026-12-01T10:00:05.000Z');
  });

  it('is finished with the outcome and duration once the stream completed or the run folder has a result', () => {
    const done = runStatus({ info: info({ durationMs: 187_000 }), complete: { runId: 'worker-x', outcome: 'timeout' }, launchState: 'finished' });
    assert.deepEqual(done.kind === 'finished' ? [done.outcome, done.durationMs, done.pill] : null, ['timeout', 187_000, { tone: 'blocked', label: 'timeout' }]);
    assert.equal(runStatus({ info: info({ outcome: 'completed' }), complete: null, launchState: null }).kind, 'finished');
  });

  it('is interrupted when the launcher died without a result', () => {
    assert.equal(runStatus({ info: info(), complete: null, launchState: 'interrupted' }).kind, 'interrupted');
    assert.equal(runStatus({ info: null, complete: null, launchState: null }).kind, 'running');
  });
});

describe('follow the bottom', () => {
  it('is at the bottom within the slack, and not above it', () => {
    assert.equal(atBottom({ top: 1000, height: 800, content: 1800 }), true);
    assert.equal(atBottom({ top: 1000 - BOTTOM_SLACK_PX, height: 800, content: 1800 }), true);
    assert.equal(atBottom({ top: 1000 - BOTTOM_SLACK_PX - 1, height: 800, content: 1800 }), false);
    assert.equal(atBottom({ top: 0, height: 800, content: 600 }), true, 'a short page is at the bottom');
  });

  it('scrolls to the newest row only while following and only when rows arrived', () => {
    assert.deepEqual(followStep(true, 3, 10), { scrollToEnd: true, showJump: false });
    assert.deepEqual(followStep(true, 0, 10), { scrollToEnd: false, showJump: false });
    assert.deepEqual(followStep(false, 3, 10), { scrollToEnd: false, showJump: true });
    assert.deepEqual(followStep(false, 0, 0), { scrollToEnd: false, showJump: false });
  });
});

describe('row window', () => {
  it('keeps every row below the cap and the newest rows above it', () => {
    assert.deepEqual(windowFor(10, ROW_CAP), { start: 0, end: 10 });
    assert.deepEqual(windowFor(ROW_CAP + 40, ROW_CAP), { start: 40, end: ROW_CAP + 40 });
    assert.deepEqual(growWindow({ start: 0, end: 10 }, 12, ROW_CAP), { start: 0, end: 12 });
    assert.deepEqual(growWindow({ start: 0, end: ROW_CAP }, ROW_CAP + 5, ROW_CAP), { start: 5, end: ROW_CAP + 5 });
  });

  it('never moves the start back when rows are added', () => {
    assert.equal(growWindow({ start: 100, end: 600 }, 700, 1000).start, 100);
  });

  it('widens by steps up to the maximum', () => {
    assert.equal(widerCap(ROW_CAP), ROW_CAP + 500);
    assert.equal(widerCap(ROW_MAX - 100), ROW_MAX);
    assert.equal(widerCap(ROW_MAX), ROW_MAX);
  });
});

describe('what the daemon sends is checked', () => {
  it('accepts every kind and refuses a frame of another shape', () => {
    const good: RunEvent[] = [
      { ...BASE, kind: 'assistant_text', text: 'a', truncated: false },
      { ...BASE, kind: 'tool_call', tool: 'read', path: null },
      { ...BASE, kind: 'usage', input: null, output: null, reasoning: null, totalTokens: null },
      { ...BASE, kind: 'outcome', outcome: 'completed' },
    ];
    assert.ok(good.every(isRunEvent));
    for (const bad of [null, 'x', { index: 1, time: null, kind: 'tool_call' }, { ...BASE, kind: 'brand_new' }, { kind: 'other', type: 'x', time: null }, { ...BASE, kind: 'other', type: 7 }]) {
      assert.equal(isRunEvent(bad), false, JSON.stringify(bad));
    }
    assert.equal(isRunEventsPage({ events: [at(good, 0)], nextCursor: 1, complete: false }), true);
    assert.equal(isRunEventsPage({ events: [{ kind: 'x' }], nextCursor: 1, complete: false }), false);
  });
});

describe('tokenLine', () => {
  it('names the total, in and out', () => {
    assert.equal(tokenLine({ total: 22624, input: 7620, output: 844 }), 'total 22,624 · in 7,620 · out 844');
  });
});
