import type { UsageValue } from '../../src/api/contract.js';

const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;
const PAD = 2;
const SAFE_ARGUMENT = /^[A-Za-z0-9_@%+=:,./-]+$/;

function two(value: number): string {
  return String(value).padStart(PAD, '0');
}

/** `42s`, `3m 05s`, `1h 02m`, `2d 3h`; never negative. */
export function formatElapsed(milliseconds: number): string {
  const total = Math.max(0, Math.floor(milliseconds / MS_PER_SECOND));
  const seconds = total % SECONDS_PER_MINUTE;
  const minutes = Math.floor(total / SECONDS_PER_MINUTE) % MINUTES_PER_HOUR;
  const hours = Math.floor(total / (SECONDS_PER_MINUTE * MINUTES_PER_HOUR));
  if (hours >= HOURS_PER_DAY) {
    return `${String(Math.floor(hours / HOURS_PER_DAY))}d ${String(hours % HOURS_PER_DAY)}h`;
  }
  if (hours > 0) {
    return `${String(hours)}h ${two(minutes)}m`;
  }
  return minutes > 0 ? `${String(minutes)}m ${two(seconds)}s` : `${String(seconds)}s`;
}

/** Elapsed time between two ISO timestamps; undefined when either is not a date. */
export function formatSpan(startIso: string, endIso: string): string | undefined {
  const span = Date.parse(endIso) - Date.parse(startIso);
  return Number.isNaN(span) ? undefined : formatElapsed(span);
}

export interface UsageText {
  /** The number with thousands separators, or `unknown`. */
  readonly text: string;
  readonly unknown: boolean;
  /** What is known when the value is unknown, for example `at least 1,200`. */
  readonly known: string | null;
}

/** TinySDD reports the literal UNKNOWN when not every source gave a number; that is never shown as zero. */
export function formatTokens(value: UsageValue, knownSubtotal: number | null | undefined = null): UsageText {
  if (value !== 'UNKNOWN') {
    return { text: value.toLocaleString('en-US'), unknown: false, known: null };
  }
  const known = typeof knownSubtotal === 'number' && knownSubtotal > 0 ? `at least ${knownSubtotal.toLocaleString('en-US')}` : null;
  return { text: 'unknown', unknown: true, known };
}

/** A shell word: left as is when it is plain, otherwise in single quotes. */
export function shellQuote(argument: string): string {
  if (SAFE_ARGUMENT.test(argument)) {
    return argument;
  }
  return `'${argument.replaceAll("'", "'\\''")}'`;
}

/** The first non-empty line of a text, trimmed. */
export function firstLine(text: string): string {
  return text.split('\n').map((line) => line.trim()).find((line) => line !== '') ?? '';
}

/** `2026-12-01 14:15:00` in the viewer's time zone; the input when it is not a date. */
export function formatTimestamp(iso: string): string {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? iso : new Date(time).toLocaleString('sv-SE');
}

/** `14:15:00` in the viewer's time zone. */
export function formatClock(iso: string): string {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? iso : new Date(time).toLocaleTimeString('sv-SE');
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}
