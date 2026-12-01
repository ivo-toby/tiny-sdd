import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const FIXTURE_RUN_ID = 'worker-2026-12-01T10-00-05-000Z-abcd1234';

/** The raw Pi events the core's `worker events` normalizes; see tests/worker-events.test.mjs in the repository. */
export type RawEvent = Record<string, unknown>;

export function runDirectory(project: string, runId: string): string {
  return join(project, '.tinysdd', 'runs', runId);
}

export interface RunFiles {
  readonly events?: readonly RawEvent[];
  readonly runtime?: Record<string, unknown> | null;
  readonly packet?: Record<string, unknown> | null;
  readonly workerName?: string;
}

const RUNTIME = {
  schemaVersion: 1,
  adapter: 'pi',
  provider: 'local',
  model: 'qwen3-coder-30b',
  limits: { timeoutMs: 600_000, maxToolCalls: 40, maxCheckRuns: 5, firstWriteMs: null, maxRawOutputBytes: 8_000_000 },
  runChecks: { declared: true, available: true, maxCheckRuns: 5, runner: 'pi-extension' },
};

/** Creates the run folder as a worker leaves it while running: runtime.json, packet.json and the first output. */
export function startRun(project: string, runId: string, files: RunFiles = {}): string {
  const directory = runDirectory(project, runId);
  mkdirSync(directory, { recursive: true });
  const runtime = files.runtime === undefined ? { ...RUNTIME, ...(files.workerName === undefined ? {} : { workerSelection: { workerName: files.workerName, source: 'task' } }) } : files.runtime;
  if (runtime !== null) {
    writeFileSync(join(directory, 'runtime.json'), JSON.stringify(runtime));
  }
  const packet = files.packet === undefined ? { schemaVersion: 1, taskId: 'T-002' } : files.packet;
  if (packet !== null) {
    writeFileSync(join(directory, 'packet.json'), JSON.stringify(packet));
  }
  writeFileSync(join(directory, 'stdout.jsonl'), (files.events ?? []).map((event) => `${JSON.stringify(event)}\n`).join(''));
  return directory;
}

export function appendEvents(project: string, runId: string, events: readonly RawEvent[]): void {
  appendFileSync(join(runDirectory(project, runId), 'stdout.jsonl'), events.map((event) => `${JSON.stringify(event)}\n`).join(''));
}

export function finishRun(project: string, runId: string, outcome: string, extra: Record<string, unknown> = {}): void {
  const result = {
    schemaVersion: 1,
    runId,
    taskId: 'T-002',
    outcome,
    model: { provider: 'local', id: 'qwen3-coder-30b' },
    observed: { processTermination: { elapsedMs: 187_000 } },
    ...extra,
  };
  writeFileSync(join(runDirectory(project, runId), 'result.json'), JSON.stringify(result));
}

const MINUTE_MS = 60_000;
const CHECK_MS = 800;
const TIME = Date.now() - MINUTE_MS;

export function readStep(path: string, at = 0): RawEvent[] {
  return [
    { type: 'tool_execution_start', toolName: 'read', args: { path }, timestamp: TIME + at },
    { type: 'tool_execution_end', toolName: 'read', isError: false, result: { content: [{ type: 'text', text: `contents of ${path}` }] }, timestamp: TIME + at + 100 },
  ];
}

export function thinkingStep(thinking: string, text: string, at = 0): RawEvent[] {
  const message = {
    role: 'assistant',
    timestamp: TIME + at,
    content: [
      { type: 'thinking', thinking },
      { type: 'text', text },
    ],
    usage: { input: 1200, output: 300, totalTokens: 1500 },
  };
  return [{ type: 'message_end', message }];
}

export function checkStep(passed: boolean, at = 0): RawEvent[] {
  const response = { results: [{ checkId: 'unit', run: 1, exitCode: passed ? 0 : 1, signal: null, timedOut: false, durationMs: CHECK_MS, tail: passed ? 'ok' : 'FAIL: expected 3, got 2', truncated: false }], runs: 1, maxCheckRuns: 5 };
  return [
    { type: 'tool_execution_start', toolName: 'run_checks', args: {}, timestamp: TIME + at },
    { type: 'tool_execution_end', toolName: 'run_checks', isError: false, result: { content: [{ type: 'text', text: JSON.stringify(response) }], details: response }, timestamp: TIME + at + CHECK_MS },
  ];
}
