import { isRecord } from '../result.js';
import { splitBlock } from '../review/findings.js';
import { hasControlCharacter } from '../review/text.js';

export const INTERVIEW_VERSION = 1;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 4;
export const MAX_QUESTION_CHARS = 1000;
export const MAX_OPTION_CHARS = 200;
export const MAX_PLAIN_CHARS = 4000;
const MAX_ESTIMATE = 50;
const MAX_TITLE = 200;
const MAX_ID = 100;
const MAX_SUMMARY = 2000;
const MAX_OPEN_ITEMS = 10;
const MAX_OPEN_CHARS = 300;
const KEYS = ['tinysddInterview', 'status', 'question', 'options', 'estimate', 'title', 'id', 'summary', 'open'];

/** What the model's turn amounts to. A reply that does not parse is a plain question: its text, and only the free text field. */
export type InterviewTurn =
  | { readonly kind: 'question'; readonly question: string; readonly options: readonly string[]; readonly estimate: number | null }
  | { readonly kind: 'done'; readonly title: string; readonly id: string | null; readonly summary: string | null; readonly open: readonly string[] }
  | { readonly kind: 'plain'; readonly text: string };

function text(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.trim() !== '' && value.length <= max && !hasControlCharacter(value, true) ? value.trim() : undefined;
}

function optionsOf(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value) || value.length < MIN_OPTIONS || value.length > MAX_OPTIONS) {
    return undefined;
  }
  const options = value.map((item) => text(item, MAX_OPTION_CHARS));
  const clean = options.filter((item): item is string => item !== undefined);
  return clean.length === options.length && new Set(clean).size === clean.length ? clean : undefined;
}

function estimateOf(value: unknown): number | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_ESTIMATE ? value : undefined;
}

function openOf(value: unknown): readonly string[] | undefined {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value) || value.length > MAX_OPEN_ITEMS) {
    return undefined;
  }
  const items = value.map((item) => text(item, MAX_OPEN_CHARS));
  const clean = items.filter((item): item is string => item !== undefined);
  return clean.length === items.length ? clean : undefined;
}

function question(raw: Record<string, unknown>): InterviewTurn | undefined {
  const asked = text(raw['question'], MAX_QUESTION_CHARS);
  const options = optionsOf(raw['options']);
  const estimate = estimateOf(raw['estimate']);
  return asked === undefined || options === undefined || estimate === undefined ? undefined : { kind: 'question', question: asked, options, estimate };
}

/** Absent or null is `null`; a value is its text, or undefined when it does not fit. */
function optionalText(value: unknown, max: number): string | null | undefined {
  return value === undefined || value === null ? null : text(value, max);
}

function done(raw: Record<string, unknown>): InterviewTurn | undefined {
  const title = text(raw['title'], MAX_TITLE);
  const id = optionalText(raw['id'], MAX_ID);
  const summary = optionalText(raw['summary'], MAX_SUMMARY);
  const open = openOf(raw['open']);
  return title === undefined || id === undefined || summary === undefined || open === undefined ? undefined : { kind: 'done', title, id, summary, open };
}

function turnOf(raw: Record<string, unknown>): InterviewTurn | undefined {
  switch (raw['status']) {
    case 'question':
      return question(raw);
    case 'done':
      return done(raw);
    default:
      return undefined;
  }
}

function block(json: string): Record<string, unknown> | undefined {
  try {
    const raw: unknown = JSON.parse(json);
    return isRecord(raw) && Object.keys(raw).every((key) => KEYS.includes(key)) && raw['tinysddInterview'] === INTERVIEW_VERSION ? raw : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The reply must end with one fenced `json` block `{ tinysddInterview: 1, status: "question", question, options, estimate? }` or
 * `{ tinysddInterview: 1, status: "done", title, id?, summary?, open? }`. Anything else is shown as a plain question, whole and unchanged
 * (cut at 4000 characters): the daemon never guesses a structure from prose and never asks the model again by itself. Returns undefined
 * for an empty reply, which is a failed turn.
 */
export function parseInterviewTurn(reply: string): InterviewTurn | undefined {
  const trimmed = reply.trim();
  if (trimmed === '') {
    return undefined;
  }
  const split = splitBlock(reply);
  const raw = split === undefined ? undefined : block(split.json);
  const parsed = raw === undefined ? undefined : turnOf(raw);
  return parsed ?? { kind: 'plain', text: trimmed.length > MAX_PLAIN_CHARS ? `${trimmed.slice(0, MAX_PLAIN_CHARS)}…` : trimmed };
}
