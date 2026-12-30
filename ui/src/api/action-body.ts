import { fail, isRecord, ok, type Result } from '../result.js';
import {
  REVIEW_VERDICTS,
  type AcceptFeatureRequest,
  type ApplyRequest,
  type ApproveRequest,
  type GoRequest,
  type OkRequest,
  type SendBackRequest,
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
const MAX_REMARK = 4000;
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

function optionalIdentifier(value: unknown): Result<string | undefined> {
  if (value === undefined) {
    return ok(undefined);
  }
  const found = typeof value === 'string' ? identifier(value) : undefined;
  return found === undefined ? invalid('The worker name is not valid.') : ok(found);
}

function optionalRunId(value: unknown): Result<string | undefined> {
  if (value === undefined) {
    return ok(undefined);
  }
  const found = typeof value === 'string' ? boundedText(value, MAX_ID) : undefined;
  return found !== undefined && isRunId(found) ? ok(found) : invalid('"runId" must be a run id like worker-2026-01-01T00-00-00-000Z-0a1b2c3d.');
}

export function parseStart(params: Params, raw: unknown): Result<StartRequest> {
  const body = objectOf(raw, ['worker', 'baseRun'], true);
  const taskId = identifier(params['taskId']);
  if (!body.ok) {
    return body;
  }
  const worker = optionalIdentifier(body.value['worker']);
  const baseRun = optionalRunId(body.value['baseRun']);
  if (taskId === undefined || !worker.ok || !baseRun.ok) {
    return invalid('The task id, the worker name or the base run is not valid.');
  }
  return ok({ taskId, ...(worker.value === undefined ? {} : { worker: worker.value }), ...(baseRun.value === undefined ? {} : { baseRun: baseRun.value }) });
}

export function parseGo(params: Params, raw: unknown): Result<GoRequest> {
  const body = objectOf(raw, ['by', 'reason', 'worker']);
  const taskId = identifier(params['taskId']);
  if (!body.ok) {
    return body;
  }
  const by = boundedText(body.value['by'], MAX_LABEL);
  const reason = boundedText(body.value['reason'], MAX_REASON);
  const worker = optionalIdentifier(body.value['worker']);
  if (taskId === undefined) {
    return invalid(BAD_TASK);
  }
  if (by === undefined || reason === undefined) {
    return invalid(by === undefined ? NEEDS.by : NEEDS.reason);
  }
  return worker.ok ? ok({ taskId, by, reason, ...(worker.value === undefined ? {} : { worker: worker.value }) }) : worker;
}

export function parseOk(params: Params, raw: unknown): Result<OkRequest> {
  const body = objectOf(raw, ['by', 'runId', 'evidence']);
  const taskId = identifier(params['taskId']);
  if (!body.ok) {
    return body;
  }
  const by = boundedText(body.value['by'], MAX_LABEL);
  const runId = optionalRunId(body.value['runId']);
  const given = body.value['evidence'];
  const evidence = given === undefined ? undefined : boundedText(given, MAX_PATH);
  if (taskId === undefined) {
    return invalid(BAD_TASK);
  }
  if (by === undefined) {
    return invalid(NEEDS.by);
  }
  if (!runId.ok) {
    return runId;
  }
  if (given !== undefined && evidence === undefined) {
    return invalid(NEEDS.evidence);
  }
  return ok({ taskId, by, ...(runId.value === undefined ? {} : { runId: runId.value }), ...(evidence === undefined ? {} : { evidence }) });
}

export function parseSendBack(params: Params, raw: unknown): Result<SendBackRequest> {
  const body = objectOf(raw, ['by', 'remark', 'runId', 'worker']);
  const taskId = identifier(params['taskId']);
  if (!body.ok) {
    return body;
  }
  const by = boundedText(body.value['by'], MAX_LABEL);
  const remark = boundedText(body.value['remark'], MAX_REMARK);
  const runId = optionalRunId(body.value['runId']);
  const worker = optionalIdentifier(body.value['worker']);
  if (taskId === undefined) {
    return invalid(BAD_TASK);
  }
  if (by === undefined || remark === undefined) {
    return invalid(by === undefined ? NEEDS.by : `Send "remark": what the worker should change, at most ${String(MAX_REMARK)} characters.`);
  }
  if (!runId.ok || runId.value === undefined || !worker.ok) {
    return invalid('Send "runId": the run that is sent back, and a valid worker name if you name one.');
  }
  return ok({ taskId, by, remark, runId: runId.value, ...(worker.value === undefined ? {} : { worker: worker.value }) });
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
  const given = body.value['evidence'];
  const evidence = given === undefined ? undefined : boundedText(given, MAX_PATH);
  const by = boundedText(body.value['by'], MAX_LABEL);
  if (taskId === undefined) {
    return invalid(BAD_TASK);
  }
  if (!isVerdict(verdict)) {
    return invalid(`Send "verdict": one of ${REVIEW_VERDICTS.join(', ')}.`);
  }
  if (by === undefined) {
    return invalid(NEEDS.by);
  }
  if (given !== undefined && evidence === undefined) {
    return invalid(NEEDS.evidence);
  }
  return ok({ taskId, verdict, by, ...(evidence === undefined ? {} : { evidence }) });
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
