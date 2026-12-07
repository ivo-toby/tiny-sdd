import type { Launch, Task, UsageMetrics, UsageValue } from '../../src/api/contract.js';
import type { ProjectView } from './model.js';

export function task(id: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    feature: 'feat',
    brief: `briefs/${id}.md`,
    title: null,
    summary: null,
    status: 'ready',
    order: 1,
    dependsOn: [],
    dependents: [],
    blockedBy: [],
    allow: [],
    protect: [],
    worker: null,
    workerReason: null,
    approval: null,
    review: null,
    applied: null,
    closure: null,
    verifications: [],
    raw: {},
    ...overrides,
  };
}

export function launch(taskId: string, overrides: Partial<Launch> = {}): Launch {
  return {
    id: `launch-${taskId}`,
    task: taskId,
    worker: 'qwen',
    state: 'running',
    pid: 1,
    startedAt: '2026-12-01T10:00:00.000Z',
    finishedAt: null,
    runId: null,
    outcome: null,
    stopRequestedAt: null,
    errorCode: null,
    errorMessage: null,
    raw: { request: {}, result: null },
    ...overrides,
  };
}

export function view(overrides: Partial<ProjectView> = {}): ProjectView {
  return { path: '/work/demo', tasks: [], next: null, launches: [], workers: {}, features: {}, usage: {}, ...overrides };
}

export function metrics(input: UsageValue, output: UsageValue, total: UsageValue, known: Record<string, number | null> = {}): UsageMetrics {
  return { input, output, reasoning: 0, cacheRead: 0, cacheWrite: 0, totalTokens: total, knownSubtotals: known, missing: [], raw: {} };
}

/** The first element, or a failure that names the problem instead of an `undefined` later. */
export function first<T>(list: readonly T[]): T {
  const [head] = list;
  if (head === undefined) {
    throw new Error('expected at least one element');
  }
  return head;
}

export function at<T>(list: readonly T[], index: number): T {
  const found = list[index];
  if (found === undefined) {
    throw new Error(`expected an element at ${String(index)}`);
  }
  return found;
}
