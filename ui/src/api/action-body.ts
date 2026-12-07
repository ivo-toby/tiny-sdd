import { fail, isRecord, ok, type Result } from '../result.js';
import {
  REVIEW_VERDICTS,
  type AcceptFeatureRequest,
  type ApplyRequest,
  type ApproveRequest,
  type ReviewRequest,
  type ReviewVerdict,
  type StartRequest,
  type StopRequest,
  type VerifyRequest,
} from '../tinysdd/action-args.js';
import { isRunId } from '../tinysdd/client.js';

type Params = Readonly<Record<string, string>>;

const MAX_ID = 200;
const MAX_LABEL = 100;
const MAX_REASON = 2000;
const MAX_PATH = 500;
const BAD_TASK = 'The task id is not valid.';
const LAUNCH_ID = /^launch-[a-f0-9-]{36}$/u;

function invalid(what: string): Result<never> {
  return fail('INVALID_BODY', what);
}

/** Text that is not blank, not longer than `max`, and has no NUL. It is returned trimmed. */
export function boundedText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string' || value.includes('\0')) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed !== '' && trimmed.length <= max ? trimmed : undefined;
}

/** An id of a task or feature: one word that cannot be taken for a flag. */
export function identifier(value: string | undefined): string | undefined {
  const text = boundedText(value, MAX_ID);
  return text === undefined || /\s/u.test(text) || text.startsWith('-') ? undefined : text;
}

/** The JSON object of a request, with no key outside `allowed`; a missing body counts as `{}` when `optional`. */
export function objectOf(raw: unknown, allowed: readonly string[], optional = false): Result<Record<string, unknown>> {
  if (raw === undefined && optional) {
    return ok({});
  }
  if (!isRecord(raw)) {
    return invalid('Send a JSON object.');
  }
  const unknown = Object.keys(raw).find((key) => !allowed.includes(key));
  return unknown === undefined ? ok(raw) : invalid(`Unknown field "${unknown}". Send only ${allowed.map((key) => `"${key}"`).join(', ')}.`);
}

const NEEDS = {
  by: 'Send "by": who is deciding, at most 100 characters.',
  reason: 'Send "reason": why, at most 2000 characters.',
  evidence: 'Send "evidence": the project path of the review notes.',
};

export function parseApprove(params: Params, raw: unknown): Result<ApproveRequest> {
  const body = objectOf(raw, ['by', 'reason']);
  const taskId = identifier(params['taskId']);
  if (!body.ok) {
    return body;
  }
  const by = boundedText(body.value['by'], MAX_LABEL);
  const reason = boundedText(body.value['reason'], MAX_REASON);
  if (taskId === undefined) {
    return invalid(BAD_TASK);
  }
  if (by === undefined || reason === undefined) {
    return invalid(by === undefined ? NEEDS.by : NEEDS.reason);
  }
  return ok({ taskId, by, reason });
}

export function parseStart(params: Params, raw: unknown): Result<StartRequest> {
  const body = objectOf(raw, ['worker'], true);
  const taskId = identifier(params['taskId']);
  if (!body.ok) {
    return body;
  }
  const given = body.value['worker'];
  const named = typeof given === 'string' ? given : undefined;
  const worker = identifier(named);
  if (taskId === undefined || (given !== undefined && worker === undefined)) {
    return invalid('The task id or the worker name is not valid.');
  }
  return ok(worker === undefined ? { taskId } : { taskId, worker });
}

export function parseStop(params: Params, raw: unknown): Result<StopRequest> {
  const body = objectOf(raw, [], true);
  const launchId = params['launchId'] ?? '';
  if (!body.ok) {
    return body;
  }
  return LAUNCH_ID.test(launchId) ? ok({ launchId }) : invalid('A launch id looks like launch-0123abcd-0123-0123-0123-0123456789ab.');
}

export function parseApply(params: Params, raw: unknown): Result<ApplyRequest> {
  const body = objectOf(raw, ['runId', 'by']);
  const taskId = identifier(params['taskId']);
  if (!body.ok) {
    return body;
  }
  const runId = boundedText(body.value['runId'], MAX_ID);
  const by = boundedText(body.value['by'], MAX_LABEL);
  if (taskId === undefined) {
    return invalid(BAD_TASK);
  }
  if (runId === undefined || !isRunId(runId)) {
    return invalid('Send "runId": a run id like worker-2026-01-01T00-00-00-000Z-0a1b2c3d.');
  }
  return by === undefined ? invalid(NEEDS.by) : ok({ taskId, runId, by });
}

export function parseVerify(params: Params, raw: unknown): Result<VerifyRequest> {
  const body = objectOf(raw, ['runId']);
  const taskId = identifier(params['taskId']);
  if (!body.ok) {
    return body;
  }
  const runId = boundedText(body.value['runId'], MAX_ID);
  if (taskId === undefined) {
    return invalid(BAD_TASK);
  }
  return runId !== undefined && isRunId(runId) ? ok({ taskId, runId }) : invalid('Send "runId": a run id like worker-2026-01-01T00-00-00-000Z-0a1b2c3d.');
}

function isVerdict(value: unknown): value is ReviewVerdict {
  return REVIEW_VERDICTS.some((verdict) => verdict === value);
}

export function parseReview(params: Params, raw: unknown): Result<ReviewRequest> {
  const body = objectOf(raw, ['verdict', 'evidence', 'by']);
  const taskId = identifier(params['taskId']);
  if (!body.ok) {
    return body;
  }
  const { verdict } = body.value;
  const evidence = boundedText(body.value['evidence'], MAX_PATH);
  const by = boundedText(body.value['by'], MAX_LABEL);
  if (taskId === undefined) {
    return invalid(BAD_TASK);
  }
  if (!isVerdict(verdict)) {
    return invalid(`Send "verdict": one of ${REVIEW_VERDICTS.join(', ')}.`);
  }
  if (evidence === undefined || by === undefined) {
    return invalid(evidence === undefined ? NEEDS.evidence : NEEDS.by);
  }
  return ok({ taskId, verdict, evidence, by });
}

export function parseAcceptFeature(params: Params, raw: unknown): Result<AcceptFeatureRequest> {
  const body = objectOf(raw, ['by', 'reason']);
  const feature = identifier(params['feature']);
  if (!body.ok) {
    return body;
  }
  const by = boundedText(body.value['by'], MAX_LABEL);
  const reason = boundedText(body.value['reason'], MAX_REASON);
  if (feature === undefined) {
    return invalid('The feature name is not valid.');
  }
  if (by === undefined || reason === undefined) {
    return invalid(by === undefined ? NEEDS.by : NEEDS.reason);
  }
  return ok({ feature, by, reason });
}
