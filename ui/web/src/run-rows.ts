import type { LaunchState, RunCompleteData, RunEvent, RunInfoData } from '../../src/api/contract.js';
import { formatClock } from './format.js';
import { outcomePill, type Pill, RUNNING_PILL } from './rows.js';

const LINE_CHARS = 160;
const TOKEN_FORMAT = 'en-US';

export type FilterGroup = 'text' | 'tools' | 'checks';

export const FILTERS: readonly { readonly group: FilterGroup; readonly label: string }[] = [
  { group: 'text', label: 'Text' },
  { group: 'tools', label: 'Tools' },
  { group: 'checks', label: 'Checks' },
];

export type RowTone = 'text' | 'quiet' | 'tool' | 'result' | 'check' | 'outcome';

/** One line of the event list. The model never holds markup; the view sets every string as text. */
export interface EventRow {
  readonly index: number;
  /** `14:15:00` in the viewer's time zone, or null when the event has no time. */
  readonly time: string | null;
  readonly label: string;
  readonly tone: RowTone;
  /** The filter that hides it; null for rows that always show (the outcome). */
  readonly group: FilterGroup | null;
  /** The one line: the first line of a text, a tool name, a check id. */
  readonly summary: string;
  /** Muted words after the summary: a path, an exit code. */
  readonly detail: string | null;
  readonly pill: Pill | null;
  /** The whole text, when the line shows only part of it. */
  readonly full: string | null;
}

function clip(line: string): { text: string; clipped: boolean } {
  return line.length > LINE_CHARS ? { text: `${line.slice(0, LINE_CHARS)}…`, clipped: true } : { text: line, clipped: false };
}

function firstTextLine(text: string): string {
  return text.split('\n').map((line) => line.trim()).find((line) => line !== '') ?? '';
}

interface Shown {
  readonly summary: string;
  readonly full: string | null;
}

/** The first line of a text, and the whole text when there is more than that line. */
function shownText(text: string, truncated: boolean): Shown {
  const trimmed = text.trim();
  const line = clip(firstTextLine(trimmed));
  const more = line.clipped || trimmed.includes('\n') || truncated;
  const note = truncated ? '\n\n[The worker log keeps only the first 4,000 characters of this text.]' : '';
  return { summary: line.text, full: more ? `${trimmed}${note}` : null };
}

function timeOf(event: RunEvent): string | null {
  return event.time === null ? null : formatClock(event.time);
}

type RowBody = Omit<EventRow, 'index' | 'time'>;

const OK_PILL: Pill = { tone: 'ok', label: 'ok' };
const FAILED_PILL: Pill = { tone: 'blocked', label: 'failed' };

function textRow(event: Extract<RunEvent, { kind: 'assistant_text' | 'reasoning' }>): RowBody | null {
  if (event.kind === 'reasoning') {
    return event.text.trim() === '' ? null : { label: 'Thinks', tone: 'quiet', group: 'text', detail: null, pill: null, ...shownText(event.text, event.truncated) };
  }
  return { label: 'Says', tone: 'text', group: 'text', detail: null, pill: null, ...shownText(event.text, event.truncated) };
}

function resultRow(event: Extract<RunEvent, { kind: 'tool_result' }>): RowBody {
  const shown = shownText(event.text, event.truncated);
  return { label: 'Result', tone: 'result', group: 'tools', detail: event.tool, pill: event.ok ? OK_PILL : FAILED_PILL, summary: shown.summary === '' ? '(no text)' : shown.summary, full: shown.full };
}

function exitText(event: Extract<RunEvent, { kind: 'check_run' }>): string {
  if (event.timedOut) {
    return 'timed out';
  }
  return event.exitCode === null ? 'no exit code' : `exit ${String(event.exitCode)}`;
}

function checkRow(event: Extract<RunEvent, { kind: 'check_run' }>): RowBody {
  const shown = shownText(event.text, event.truncated);
  const run = event.run === null ? '' : ` #${String(event.run)}`;
  const tail = shown.full ?? (shown.summary === '' ? null : shown.summary);
  const pill: Pill = event.passed ? { tone: 'ok', label: 'passed' } : FAILED_PILL;
  return { label: 'Check', tone: 'check', group: 'checks', summary: `${event.checkId ?? 'check'}${run}`, detail: exitText(event), pill, full: tail };
}

function bodyOf(event: RunEvent): RowBody | null {
  switch (event.kind) {
    case 'assistant_text':
    case 'reasoning':
      return textRow(event);
    case 'tool_call':
      return { label: 'Tool', tone: 'tool', group: 'tools', summary: event.tool, detail: event.path, pill: null, full: null };
    case 'tool_result':
      return resultRow(event);
    case 'check_run':
      return checkRow(event);
    case 'outcome':
      return { label: 'Ended', tone: 'outcome', group: null, summary: 'The worker ended', detail: null, pill: outcomePill(event.outcome), full: null };
    case 'other':
      return { label: 'Event', tone: 'quiet', group: 'tools', summary: event.type, detail: null, pill: null, full: null };
    case 'usage':
      return null;
  }
}

/** The row of an event; null for `usage`, which only feeds the header, and for reasoning without text. */
export function rowOf(event: RunEvent): EventRow | null {
  const body = bodyOf(event);
  return body === null ? null : { index: event.index, time: timeOf(event), ...body };
}

export interface RunCounts {
  readonly toolCalls: number;
  /** Executed checks: one `check_run` event per check, which is what the check budget counts. */
  readonly checkRuns: number;
  /** Null until the first `usage` event. */
  readonly tokens: { readonly input: number; readonly output: number; readonly total: number } | null;
}

export const NO_COUNTS: RunCounts = { toolCalls: 0, checkRuns: 0, tokens: null };

function addUsage(counts: RunCounts, event: Extract<RunEvent, { kind: 'usage' }>): RunCounts {
  const before = counts.tokens ?? { input: 0, output: 0, total: 0 };
  const input = event.input ?? 0;
  const output = event.output ?? 0;
  return { ...counts, tokens: { input: before.input + input, output: before.output + output, total: before.total + (event.totalTokens ?? input + output) } };
}

/** Counts are kept as events arrive, so they stay right when old rows are dropped. */
export function addToCounts(counts: RunCounts, event: RunEvent): RunCounts {
  if (event.kind === 'tool_call') {
    return { ...counts, toolCalls: counts.toolCalls + 1 };
  }
  if (event.kind === 'check_run') {
    return { ...counts, checkRuns: counts.checkRuns + 1 };
  }
  return event.kind === 'usage' ? addUsage(counts, event) : counts;
}

/** `12 / 40`, or `12` when the run did not record a limit. */
export function usedOfLimit(used: number, limit: number | null): string {
  return limit === null ? String(used) : `${String(used)} / ${String(limit)}`;
}

export function formatTokenCount(value: number): string {
  return value.toLocaleString(TOKEN_FORMAT);
}

/** `total 22,624 · in 7,620 · out 844`: every number named. */
export function tokenLine(tokens: { readonly total: number; readonly input: number; readonly output: number }): string {
  return `total ${formatTokenCount(tokens.total)} · in ${formatTokenCount(tokens.input)} · out ${formatTokenCount(tokens.output)}`;
}

export type RunStatus =
  | { readonly kind: 'running'; readonly since: string | null; readonly pill: Pill }
  | { readonly kind: 'finished'; readonly pill: Pill; readonly outcome: string | null; readonly durationMs: number | null }
  | { readonly kind: 'interrupted'; readonly pill: Pill };

function durationOf(info: RunInfoData | null): number | null {
  return info === null ? null : info.durationMs;
}

function startOf(info: RunInfoData | null): string | null {
  return info === null ? null : info.startedAt;
}

const INTERRUPTED_PILL: Pill = { tone: 'blocked', label: 'interrupted' };

export interface RunStatusInput {
  readonly info: RunInfoData | null;
  readonly complete: RunCompleteData | null;
  /** The state of the launch that started this run, when the snapshot has it. */
  readonly launchState: LaunchState | null;
}

/** An outcome (from the stream or result.json) ends the run; a launcher that died without one makes it interrupted. */
export function runStatus(input: RunStatusInput): RunStatus {
  const outcome = input.complete?.outcome ?? input.info?.outcome ?? null;
  if (input.complete !== null || outcome !== null) {
    return { kind: 'finished', pill: outcomePill(outcome), outcome, durationMs: durationOf(input.info) };
  }
  if (input.launchState === 'interrupted') {
    return { kind: 'interrupted', pill: INTERRUPTED_PILL };
  }
  return { kind: 'running', since: startOf(input.info), pill: RUNNING_PILL };
}

/** Rows kept in the document: the newest ones; older ones wait behind "Show earlier events". */
export const ROW_CAP = 3000;
export const ROW_STEP = 500;
export const ROW_MAX = 5000;

export interface RowWindow {
  /** Positions of the rows in the document, counted over every row of the run: start is included, end is not. */
  readonly start: number;
  readonly end: number;
}

/** The window after rows were added: the end follows the total and the start moves up so that at most `cap` rows stay. */
export function growWindow(window: RowWindow, total: number, cap: number): RowWindow {
  return { start: Math.max(window.start, total - cap, 0), end: total };
}

/** The window of "Show earlier events": the cap grows by a step, never beyond the maximum. */
export function widerCap(cap: number): number {
  return Math.min(ROW_MAX, cap + ROW_STEP);
}

export function windowFor(total: number, cap: number): RowWindow {
  return { start: Math.max(0, total - cap), end: total };
}

export interface Viewport {
  /** Scroll position of the top, the height of the visible part and the height of everything. */
  readonly top: number;
  readonly height: number;
  readonly content: number;
}

export const BOTTOM_SLACK_PX = 48;

export function atBottom(viewport: Viewport): boolean {
  return viewport.content - (viewport.top + viewport.height) <= BOTTOM_SLACK_PX;
}

export interface FollowStep {
  /** Move to the newest row now. */
  readonly scrollToEnd: boolean;
  /** Offer "Jump to latest". */
  readonly showJump: boolean;
}

/** Following is on while the reader is at the bottom (see `atBottom` on each scroll); rows that arrive then keep it there. */
export function followStep(following: boolean, rowsAdded: number, rowCount: number): FollowStep {
  return { scrollToEnd: following && rowsAdded > 0, showJump: !following && rowCount > 0 };
}
