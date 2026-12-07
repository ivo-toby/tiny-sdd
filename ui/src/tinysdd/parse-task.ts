import { fail, type Result } from '../result.js';
import { checkSchemaVersion, createReader, finish, type Json, type Reader } from './reader.js';
import type {
  NextAction,
  NextData,
  StatusData,
  Task,
  TaskApplied,
  TaskApproval,
  TaskClosure,
  TaskReview,
  TaskVerification,
} from './types.js';

function approvalOf(reader: Reader, task: Json, path: string): TaskApproval | null {
  if (task['approval'] === undefined || task['approval'] === null) {
    return null;
  }
  const source = reader.object(task['approval'], `${path}.approval`);
  const at = `${path}.approval`;
  return {
    by: reader.str(source, at, 'by'),
    reason: reader.str(source, at, 'reason'),
    approvedAt: reader.str(source, at, 'approvedAt'),
    current: reader.bool(source, at, 'current'),
  };
}

function appliedFromRunOf(reader: Reader, review: Json, path: string): TaskReview['appliedFromRun'] {
  if (review['appliedFromRun'] === undefined || review['appliedFromRun'] === null) {
    return null;
  }
  const at = `${path}.appliedFromRun`;
  const source = reader.object(review['appliedFromRun'], at);
  return { runId: reader.str(source, at, 'runId'), identical: reader.optBool(source, at, 'identical') };
}

function reviewOf(reader: Reader, task: Json, path: string): TaskReview | null {
  if (task['review'] === undefined || task['review'] === null) {
    return null;
  }
  const at = `${path}.review`;
  const source = reader.object(task['review'], at);
  return {
    verdict: reader.str(source, at, 'verdict'),
    by: reader.str(source, at, 'by'),
    reviewedAt: reader.str(source, at, 'reviewedAt'),
    current: reader.optBool(source, at, 'current'),
    appliedFromRun: appliedFromRunOf(reader, source, at),
  };
}

function appliedOf(reader: Reader, task: Json, path: string): TaskApplied | null {
  if (task['applied'] === undefined || task['applied'] === null) {
    return null;
  }
  const at = `${path}.applied`;
  const source = reader.object(task['applied'], at);
  return {
    runId: reader.str(source, at, 'runId'),
    appliedAt: reader.str(source, at, 'appliedAt'),
    files: reader.num(source, at, 'files'),
  };
}

function closureOf(reader: Reader, task: Json, path: string): TaskClosure | null {
  if (task['closure'] === undefined || task['closure'] === null) {
    return null;
  }
  const at = `${path}.closure`;
  const source = reader.object(task['closure'], at);
  return {
    kind: reader.str(source, at, 'kind'),
    by: reader.str(source, at, 'by'),
    reason: reader.str(source, at, 'reason'),
    closedAt: reader.str(source, at, 'closedAt'),
    supersededBy: reader.optStrList(source, at, 'supersededBy') ?? [],
  };
}

/** One verification as `task verify` and `status` print it; `status` adds `current` and `staleReasons`. */
export function verificationOf(reader: Reader, value: unknown, path: string): TaskVerification {
  const source = reader.object(value, path);
  const status = reader.str(source, path, 'status');
  const checks = reader.list(source, path, 'checks').map((item, index) => {
    const at = `${path}.checks[${String(index)}]`;
    const check = reader.object(item, at);
    return {
      id: reader.str(check, at, 'id'),
      outcome: reader.str(check, at, 'outcome'),
      exitCode: check['exitCode'] === undefined || check['exitCode'] === null ? null : reader.num(check, at, 'exitCode'),
      timedOut: reader.optBool(check, at, 'timedOut') ?? false,
      durationMs: reader.num(check, at, 'durationMs'),
      truncated: reader.optBool(check, at, 'truncated') ?? false,
      tail: reader.optStr(check, at, 'tail') ?? '',
    };
  });
  if (status !== 'passed' && status !== 'failed') {
    reader.problems.push(`${path}.status must be passed or failed, got ${status}`);
  }
  const allPassed = checks.length > 0 && checks.every((check) => check.outcome === 'passed');
  return {
    verificationId: reader.str(source, path, 'verificationId'),
    runId: reader.str(source, path, 'runId'),
    // A record that says passed while a check did not is never shown as a pass.
    status: status === 'passed' && allPassed ? 'passed' : 'failed',
    verifiedAt: reader.str(source, path, source['verifiedAt'] === undefined ? 'finishedAt' : 'verifiedAt'),
    current: reader.bool(source, path, 'current'),
    staleReasons: reader.optStrList(source, path, 'staleReasons') ?? [],
    checks,
  };
}

function verificationsOf(reader: Reader, task: Json, path: string): TaskVerification[] {
  if (task['verifications'] === undefined) {
    return [];
  }
  return reader.list(task, path, 'verifications').map((item, index) => verificationOf(reader, item, `${path}.verifications[${String(index)}]`));
}

function taskOf(reader: Reader, value: unknown, path: string): Task {
  const source = reader.object(value, path);
  return {
    id: reader.str(source, path, 'id'),
    feature: reader.optStr(source, path, 'feature'),
    brief: reader.str(source, path, 'brief'),
    title: null,
    summary: null,
    status: reader.str(source, path, 'status'),
    order: reader.num(source, path, 'order'),
    dependsOn: reader.strList(source, path, 'dependsOn'),
    dependents: reader.strList(source, path, 'dependents'),
    blockedBy: reader.strList(source, path, 'blockedBy'),
    allow: reader.strList(source, path, 'allow'),
    protect: reader.optStrList(source, path, 'protect') ?? [],
    worker: reader.optStr(source, path, 'worker'),
    workerReason: reader.optStr(source, path, 'workerReason'),
    approval: approvalOf(reader, source, path),
    review: reviewOf(reader, source, path),
    applied: appliedOf(reader, source, path),
    closure: closureOf(reader, source, path),
    verifications: verificationsOf(reader, source, path),
    raw: source,
  };
}

/** `status` and the task part of `next`: both print `data.schemaVersion` 1 and `data.tasks`. */
export function parseStatus(data: unknown): Result<StatusData> {
  const reader = createReader();
  const source = reader.object(data, 'data');
  const version = checkSchemaVersion(source, 'schemaVersion', 'data');
  if (!version.ok) {
    return version;
  }
  const tasks = reader.list(source, 'data', 'tasks').map((item, index) => taskOf(reader, item, `data.tasks[${String(index)}]`));
  return finish(reader, { feature: reader.optStr(source, 'data', 'feature'), tasks, raw: source });
}

function nextActionOf(reader: Reader, source: Json): NextAction | null {
  if (source['next'] === null) {
    return null;
  }
  const next = reader.object(source['next'], 'data.next');
  return { action: reader.str(next, 'data.next', 'action'), taskId: reader.str(next, 'data.next', 'taskId') };
}

export function parseNext(data: unknown): Result<NextData> {
  const status = parseStatus(data);
  if (!status.ok) {
    return status;
  }
  const reader = createReader();
  if (!Object.hasOwn(status.value.raw, 'next')) {
    return fail('TINYSDD_INVALID_OUTPUT', 'Unexpected tinysdd output: data.next is missing');
  }
  const next = nextActionOf(reader, status.value.raw);
  return finish(reader, { ...status.value, next });
}
