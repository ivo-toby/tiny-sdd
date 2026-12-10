// The run limits of a worker as the page edits them: the time in whole minutes (the CLI counts milliseconds) and the tool calls.
// Empty means the default, and a saved value is removed by emptying the field.
import type { WorkerEntry, WorkerLimit } from '../../src/api/settings-contract.js';

export const DEFAULT_MINUTES = 10;
export const MAX_MINUTES = 60;
export const DEFAULT_TOOL_CALLS = 100;
const MS_PER_MINUTE = 60_000;
const ROUND_TO = 2;
export const DEFAULT_TIMEOUT_MS = DEFAULT_MINUTES * MS_PER_MINUTE;

export const TIME_HELP = `How long one run may take before it is stopped. Default ${String(DEFAULT_MINUTES)}, at most ${String(MAX_MINUTES)}.`;
export const CALLS_HELP = `How many tool calls one run may make. Default ${String(DEFAULT_TOOL_CALLS)}.`;

/** The text of the two fields; empty means the default applies. */
export interface LimitsDraft {
  readonly timeoutMinutes: string;
  readonly maxToolCalls: string;
}

export type LimitField = 'timeoutMinutes' | 'maxToolCalls';

/** A value for `PUT .../workers/:name`: a number, null to remove the saved value, or the text as typed when it is not a whole number (the page refuses that before sending). */
export type LimitValue = number | string | null;

export function minutesText(ms: number): string {
  return String(Number((ms / MS_PER_MINUTE).toFixed(ROUND_TO)));
}

function own(limit: WorkerLimit | undefined): number | null {
  return limit?.source === 'worker' ? limit.value : null;
}

/** What the fields start with: the worker's own values, and nothing where a default or a profile applies. */
export function limitsDraftOf(entry: WorkerEntry | null): LimitsDraft {
  const time = own(entry?.limits.timeoutMs);
  const calls = own(entry?.limits.maxToolCalls);
  return { timeoutMinutes: time === null ? '' : minutesText(time), maxToolCalls: calls === null ? '' : String(calls) };
}

const WHOLE = /^[0-9]+$/u;

function valueOf(text: string, unit: number): LimitValue {
  return WHOLE.test(text) ? Number(text) * unit : text;
}

/** Only the limits that differ from the saved worker; an emptied field asks for the default. */
export function limitsBody(saved: WorkerEntry | null, draft: LimitsDraft): Record<string, LimitValue> {
  const before = limitsDraftOf(saved);
  const body: Record<string, LimitValue> = {};
  const time = draft.timeoutMinutes.trim();
  if (time !== before.timeoutMinutes) {
    body['timeoutMs'] = time === '' ? null : valueOf(time, MS_PER_MINUTE);
  }
  const calls = draft.maxToolCalls.trim();
  if (calls !== before.maxToolCalls) {
    body['maxToolCalls'] = calls === '' ? null : valueOf(calls, 1);
  }
  return body;
}

export interface LimitProblem {
  readonly field: LimitField;
  readonly message: string;
}

/** What is wrong with a changed field, found before the CLI is asked; the CLI still decides the rest. */
export function limitsProblem(saved: WorkerEntry | null, draft: LimitsDraft): LimitProblem | null {
  const before = limitsDraftOf(saved);
  const time = draft.timeoutMinutes.trim();
  if (time !== before.timeoutMinutes && time !== '' && (!WHOLE.test(time) || Number(time) < 1 || Number(time) > MAX_MINUTES)) {
    return { field: 'timeoutMinutes', message: `Whole minutes from 1 to ${String(MAX_MINUTES)}. Leave it empty for the default of ${String(DEFAULT_MINUTES)}.` };
  }
  const calls = draft.maxToolCalls.trim();
  if (calls !== before.maxToolCalls && calls !== '' && (!WHOLE.test(calls) || Number(calls) < 1)) {
    return { field: 'maxToolCalls', message: `A whole number of at least 1. Leave it empty for the default of ${String(DEFAULT_TOOL_CALLS)}.` };
  }
  return null;
}

/** What the field shows while empty: the limit that applies then (a profile's), else the default. */
export function placeholderOf(limit: WorkerLimit | undefined, fallback: number, toText: (value: number) => string): string {
  return limit?.source === 'profile' && limit.value !== null ? toText(limit.value) : toText(fallback);
}

function sourceNote(limit: WorkerLimit | undefined): string {
  if (limit === undefined || limit.source === 'worker') {
    return '';
  }
  return limit.source === 'profile' ? ' (from the profile)' : ' (default)';
}

/** The closed line of the limits group: what applies now. */
export function limitsSummary(entry: WorkerEntry | null): string {
  if (entry === null) {
    return `${String(DEFAULT_MINUTES)} minutes, ${String(DEFAULT_TOOL_CALLS)} tool calls (defaults)`;
  }
  const { timeoutMs, maxToolCalls } = entry.limits;
  const time = `${timeoutMs.value === null ? String(DEFAULT_MINUTES) : minutesText(timeoutMs.value)} min${sourceNote(timeoutMs)}`;
  const calls = `${maxToolCalls.value === null ? String(DEFAULT_TOOL_CALLS) : String(maxToolCalls.value)} tool calls${sourceNote(maxToolCalls)}`;
  return `${time}, ${calls}`;
}
