import type { Result } from '../result.js';
import { createReader, finish, type Json, type Reader } from './reader.js';
import type { RunEvent, RunEventsPage } from './types.js';

function optNum(reader: Reader, source: Json, path: string, key: string): number | null {
  return source[key] === undefined || source[key] === null ? null : reader.num(source, path, key);
}

function textOf(reader: Reader, source: Json, path: string): { text: string; truncated: boolean } {
  return { text: reader.optStr(source, path, 'text') ?? '', truncated: reader.optBool(source, path, 'truncated') ?? false };
}

type Base = Pick<RunEvent, 'index' | 'time'>;
type Parse = (reader: Reader, source: Json, path: string, base: Base) => RunEvent;

const PARSERS: Readonly<Record<string, Parse>> = {
  assistant_text: (reader, source, path, base) => ({ ...base, kind: 'assistant_text', ...textOf(reader, source, path) }),
  reasoning: (reader, source, path, base) => ({ ...base, kind: 'reasoning', ...textOf(reader, source, path) }),
  tool_call: (reader, source, path, base) => ({ ...base, kind: 'tool_call', tool: reader.optStr(source, path, 'tool') ?? 'unknown', path: reader.optStr(source, path, 'path') }),
  tool_result: (reader, source, path, base) => ({
    ...base,
    kind: 'tool_result',
    tool: reader.optStr(source, path, 'tool') ?? 'unknown',
    ok: reader.optBool(source, path, 'ok') ?? false,
    ...textOf(reader, source, path),
  }),
  check_run: (reader, source, path, base) => ({
    ...base,
    kind: 'check_run',
    checkId: reader.optStr(source, path, 'checkId'),
    run: optNum(reader, source, path, 'run'),
    exitCode: optNum(reader, source, path, 'exitCode'),
    timedOut: reader.optBool(source, path, 'timedOut') ?? false,
    passed: reader.optBool(source, path, 'passed') ?? false,
    ...textOf(reader, source, path),
  }),
  usage: (reader, source, path, base) => ({
    ...base,
    kind: 'usage',
    input: optNum(reader, source, path, 'input'),
    output: optNum(reader, source, path, 'output'),
    reasoning: optNum(reader, source, path, 'reasoning'),
    totalTokens: optNum(reader, source, path, 'totalTokens'),
  }),
  outcome: (reader, source, path, base) => ({ ...base, kind: 'outcome', outcome: reader.str(source, path, 'outcome') }),
  other: (reader, source, path, base) => ({ ...base, kind: 'other', type: reader.optStr(source, path, 'type') ?? 'unknown' }),
};

function eventOf(reader: Reader, value: unknown, path: string): RunEvent {
  const source = reader.object(value, path);
  const base = { index: reader.num(source, path, 'index'), time: reader.optStr(source, path, 'time') };
  const kind = reader.str(source, path, 'kind');
  const parse = Object.hasOwn(PARSERS, kind) ? PARSERS[kind] : undefined;
  // A kind a newer CLI adds is listed quietly instead of failing the whole page.
  return parse === undefined ? { ...base, kind: 'other', type: kind } : parse(reader, source, path, base);
}

/** `worker events`: `{ runId, runner, events, nextCursor, hasMore, complete, outcome }`. */
export function parseRunEvents(data: unknown): Result<RunEventsPage> {
  const reader = createReader();
  const source = reader.object(data, 'data');
  const events = reader.list(source, 'data', 'events').map((item, index) => eventOf(reader, item, `data.events[${String(index)}]`));
  return finish(reader, {
    runId: reader.str(source, 'data', 'runId'),
    runner: reader.str(source, 'data', 'runner'),
    events,
    nextCursor: reader.num(source, 'data', 'nextCursor'),
    hasMore: reader.bool(source, 'data', 'hasMore'),
    complete: reader.bool(source, 'data', 'complete'),
    outcome: reader.optStr(source, 'data', 'outcome'),
  });
}

