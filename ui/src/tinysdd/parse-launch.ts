import { fail, isRecord, type Result } from '../result.js';
import { createReader, finish, problemsFailure, type Json, type Reader } from './reader.js';
import type { Launch, LaunchState } from './types.js';

const LAUNCH_STATES: readonly LaunchState[] = ['starting', 'running', 'stopping', 'finished', 'interrupted'];

export function isLaunchState(value: unknown): value is LaunchState {
  return LAUNCH_STATES.some((state) => state === value);
}

export interface LaunchParts {
  /** `request.json` of the launch, as `worker start` wrote it. */
  readonly request: unknown;
  /** `result.json` of the launch, or undefined while there is none. */
  readonly result: unknown;
  readonly state: LaunchState;
  readonly stopRequestedAt: string | null;
  readonly finishedAt: string | null;
}

interface ResultFields {
  readonly runId: string | null;
  readonly outcome: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
}

/** result.json is `{ ok, data? }` or `{ ok: false, error, data? }`; the run and outcome live under `data`. */
function resultFields(reader: Reader, result: Json | null): ResultFields {
  if (result === null) {
    return { runId: null, outcome: null, errorCode: null, errorMessage: null };
  }
  const data = isRecord(result['data']) ? result['data'] : {};
  const error = isRecord(result['error']) ? result['error'] : {};
  return {
    runId: reader.optStr(data, 'result.data', 'runId'),
    outcome: reader.optStr(data, 'result.data', 'outcome'),
    errorCode: reader.optStr(error, 'result.error', 'code'),
    errorMessage: reader.optStr(error, 'result.error', 'message'),
  };
}

function pidOf(reader: Reader, request: Json): number | null {
  if (request['pid'] === undefined || request['pid'] === null) {
    return null;
  }
  return reader.num(request, 'request', 'pid');
}

export function parseLaunch(parts: LaunchParts): Result<Launch> {
  const reader = createReader();
  const request = reader.object(parts.request, 'request');
  const result = parts.result === undefined ? null : reader.object(parts.result, 'result');
  const fields = resultFields(reader, result);
  return finish(reader, {
    id: reader.str(request, 'request', 'id'),
    task: reader.str(request, 'request', 'taskId'),
    worker: reader.str(request, 'request', 'worker'),
    state: parts.state,
    pid: pidOf(reader, request),
    startedAt: reader.str(request, 'request', 'requestedAt'),
    finishedAt: parts.finishedAt,
    ...fields,
    stopRequestedAt: parts.stopRequestedAt,
    raw: { request, result },
  });
}

/** The data of `tinysdd worker status --id`: `{ id, status, stopRequestedAt?, request, result? }`. */
export function parseWorkerStatus(data: unknown): Result<Launch> {
  const reader = createReader();
  const source = reader.object(data, 'data');
  const state = source['status'];
  if (!isLaunchState(state)) {
    return fail('TINYSDD_INVALID_OUTPUT', `Unexpected tinysdd output: data.status ${JSON.stringify(state)} is not a launch state`);
  }
  const stopRequestedAt = reader.optStr(source, 'data', 'stopRequestedAt');
  if (reader.problems.length > 0) {
    return problemsFailure(reader);
  }
  return parseLaunch({ request: source['request'], result: source['result'], state, stopRequestedAt, finishedAt: null });
}
