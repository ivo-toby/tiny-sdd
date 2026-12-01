import type { RunCompleteData, RunEvent, RunEventsPage, RunInfoData, RunProblemData } from '../../src/api/contract.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string';
}

function isTextOrNull(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isNumberOrNull(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}

type Shape = (value: Record<string, unknown>) => boolean;

const isFlag = (value: unknown): boolean => typeof value === 'boolean';
const hasText = (value: Record<string, unknown>): boolean => isText(value['text']) && isFlag(value['truncated']);

const SHAPES: Readonly<Record<string, Shape>> = {
  assistant_text: hasText,
  reasoning: hasText,
  tool_call: (value) => isText(value['tool']) && isTextOrNull(value['path']),
  tool_result: (value) => isText(value['tool']) && isFlag(value['ok']) && hasText(value),
  check_run: (value) =>
    isTextOrNull(value['checkId']) && isNumberOrNull(value['run']) && isNumberOrNull(value['exitCode']) && isFlag(value['timedOut']) && isFlag(value['passed']) && isText(value['text']),
  usage: (value) => ['input', 'output', 'reasoning', 'totalTokens'].every((key) => isNumberOrNull(value[key])),
  outcome: (value) => isText(value['outcome']),
  other: (value) => isText(value['type']),
};

/** What the daemon sent is checked, not trusted: a frame of another shape is dropped, not rendered. */
export function isRunEvent(value: unknown): value is RunEvent {
  if (!isRecord(value) || typeof value['index'] !== 'number' || !isTextOrNull(value['time'])) {
    return false;
  }
  const kind = value['kind'];
  const shape = typeof kind === 'string' && Object.hasOwn(SHAPES, kind) ? SHAPES[kind] : undefined;
  return shape?.(value) === true;
}

export function isRunEventsPage(value: unknown): value is RunEventsPage {
  return isRecord(value) && Array.isArray(value['events']) && value['events'].every(isRunEvent) && typeof value['nextCursor'] === 'number' && typeof value['complete'] === 'boolean';
}

export function isRunInfo(value: unknown): value is RunInfoData {
  return isRecord(value) && isText(value['runId']) && isRecord(value['limits']) && isTextOrNull(value['taskId']) && isTextOrNull(value['startedAt']) && isTextOrNull(value['model']) && isTextOrNull(value['worker']) && isTextOrNull(value['outcome']) && isNumberOrNull(value['durationMs']);
}

export function isRunComplete(value: unknown): value is RunCompleteData {
  return isRecord(value) && isText(value['runId']) && isTextOrNull(value['outcome']);
}

export function isRunProblem(value: unknown): value is RunProblemData {
  return isRecord(value) && isText(value['code']) && isText(value['message']);
}

/** Parses the data of a stream frame; undefined when it is not JSON. */
export function parseFrame(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return undefined;
  }
}
