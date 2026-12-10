import { fail, isRecord, ok, type Result } from '../result.js';
import { hasControlCharacter } from './text.js';

export const SEVERITIES = ['P0', 'P1', 'P2', 'P3', 'P4'] as const;
export type Severity = (typeof SEVERITIES)[number];

export function isSeverity(value: unknown): value is Severity {
  return SEVERITIES.some((severity) => severity === value);
}

/** One obligation for the implementing model. */
export interface Finding {
  readonly id: string;
  readonly severity: Severity;
  /** Project-relative path, or null for a finding about the change as a whole. */
  readonly file: string | null;
  readonly line: number | null;
  readonly title: string;
  readonly wrong: string;
  readonly expected: string;
  readonly why: string;
  /** Given only by a confirming check. */
  readonly about?: FindingAbout;
}

export type Verdict = 'clean' | 'findings';

export interface ParsedReview {
  readonly verdict: Verdict;
  readonly summary: string;
  readonly findings: readonly Finding[];
  /** What the reviewer wrote before the machine-readable block. */
  readonly prose: string;
}

/** The block format the reviewer prompt asks for; bumped when the shape changes. */
export const BLOCK_VERSION = 1;
export const MAX_ANSWER_CHARS = 1_048_576;
const MAX_FINDINGS = 100;
const MAX_ID = 40;
const MAX_TITLE = 200;
const MAX_FILE = 500;
const MAX_FIELD = 4000;
const MAX_SUMMARY = 2000;
const MAX_LINE = 10_000_000;
const FENCE_OPEN = '```json';
const FENCE_CLOSE = '```';
const BLOCK_KEYS = ['tinysddReview', 'verdict', 'summary', 'findings'];
const FINDING_KEYS = ['id', 'class', 'file', 'line', 'title', 'wrong', 'expected', 'why', 'about'];
const ABOUT = ['earlier', 'fix', 'new'] as const;

/** In a confirming check: a finding of an earlier check that is still there, a defect the fix brought in, or anything else. */
export type FindingAbout = (typeof ABOUT)[number];

function aboutOf(value: unknown): FindingAbout | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }
  return ABOUT.find((known) => known === value);
}

function invalid(reason: string): Result<never> {
  return fail('REVIEW_OUTPUT_INVALID', `The reviewer's answer cannot be used: ${reason}`);
}

function text(raw: Record<string, unknown>, key: string, max: number): string | undefined {
  const value = raw[key];
  return typeof value === 'string' && value.trim() !== '' && value.length <= max && !hasControlCharacter(value, true) ? value : undefined;
}

function plainFile(value: unknown): string | null | undefined {
  if (value === null) {
    return null;
  }
  const clean = typeof value === 'string' && value !== '' && value.length <= MAX_FILE && !hasControlCharacter(value, true) && !value.startsWith('/') && !value.split(/[\\/]/u).includes('..');
  return clean ? value : undefined;
}

function lineNumber(value: unknown): number | null | undefined {
  if (value === null) {
    return null;
  }
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_LINE ? value : undefined;
}

function unknownKey(raw: Record<string, unknown>, known: readonly string[]): string | undefined {
  return Object.keys(raw).find((key) => !known.includes(key));
}

function findingText(raw: Record<string, unknown>): { id: string; title: string; wrong: string; expected: string; why: string } | undefined {
  const [id, title, wrong, expected, why] = [text(raw, 'id', MAX_ID), text(raw, 'title', MAX_TITLE), text(raw, 'wrong', MAX_FIELD), text(raw, 'expected', MAX_FIELD), text(raw, 'why', MAX_FIELD)];
  return id === undefined || title === undefined || wrong === undefined || expected === undefined || why === undefined ? undefined : { id, title, wrong, expected, why };
}

function parseFinding(raw: unknown, index: number): Result<Finding> {
  const where = `finding ${String(index + 1)}`;
  if (!isRecord(raw)) {
    return invalid(`${where} is not an object`);
  }
  const extra = unknownKey(raw, FINDING_KEYS);
  if (extra !== undefined) {
    return invalid(`${where} has the unknown field "${extra}"`);
  }
  const severity = raw['class'];
  const file = plainFile(raw['file']);
  const line = lineNumber(raw['line']);
  if (!isSeverity(severity) || file === undefined || line === undefined) {
    return invalid(`${where} needs "class" (P0 to P4), "file" (a relative path or null) and "line" (a positive whole number or null)`);
  }
  const words = findingText(raw);
  if (words === undefined) {
    return invalid(`${where} needs non-empty "id", "title", "wrong", "expected" and "why" within their size limits`);
  }
  const about = aboutOf(raw['about']);
  if (about === undefined) {
    return invalid(`${where} has an "about" that is not "earlier", "fix" or "new"`);
  }
  return ok({ ...words, severity, file, line: file === null ? null : line, ...(about === null ? {} : { about }) });
}

function parseFindings(raw: unknown): Result<Finding[]> {
  if (!Array.isArray(raw) || raw.length > MAX_FINDINGS) {
    return invalid(`"findings" must be a list of at most ${String(MAX_FINDINGS)} findings`);
  }
  const findings: Finding[] = [];
  for (const [index, item] of raw.entries()) {
    const parsed = parseFinding(item, index);
    if (!parsed.ok) {
      return parsed;
    }
    if (findings.some((known) => known.id === parsed.value.id)) {
      return invalid(`the finding id "${parsed.value.id}" is used twice`);
    }
    findings.push(parsed.value);
  }
  return ok(findings);
}

function parseBlock(json: string): Result<{ verdict: Verdict; summary: string; findings: Finding[] }> {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return invalid('the final JSON block is not valid JSON (the answer may have been cut off)');
  }
  if (!isRecord(raw)) {
    return invalid('the final JSON block is not an object');
  }
  const extra = unknownKey(raw, BLOCK_KEYS);
  if (extra !== undefined) {
    return invalid(`the final block has the unknown field "${extra}"`);
  }
  const { verdict } = raw;
  const summary = text(raw, 'summary', MAX_SUMMARY);
  if (raw['tinysddReview'] !== BLOCK_VERSION || (verdict !== 'clean' && verdict !== 'findings') || summary === undefined) {
    return invalid(`the final block needs "tinysddReview": ${String(BLOCK_VERSION)}, "verdict" ("clean" or "findings") and a non-empty "summary"`);
  }
  const findings = parseFindings(raw['findings']);
  if (!findings.ok) {
    return findings;
  }
  if ((verdict === 'clean') !== (findings.value.length === 0)) {
    return invalid('the verdict "clean" must come with no findings, and "findings" with at least one');
  }
  return ok({ verdict, summary, findings: findings.value });
}

/** The lines of the answer split at the last opening fence; the closing fence must be the last non-empty line. */
export function splitBlock(answer: string): { prose: string; json: string } | undefined {
  const lines = answer.split('\n').map((line) => line.replace(/\r$/u, ''));
  while (lines.length > 0 && (lines.at(-1) ?? '').trim() === '') {
    lines.pop();
  }
  if (lines.at(-1)?.trim() !== FENCE_CLOSE) {
    return undefined;
  }
  const open = lines.findLastIndex((line) => line.trim() === FENCE_OPEN);
  const close = lines.length - 1;
  return open === -1 || open >= close ? undefined : { prose: lines.slice(0, open).join('\n').trim(), json: lines.slice(open + 1, close).join('\n') };
}

/**
 * The answer must end with one fenced `json` block in the fixed format. Anything else (no block, text after it, a block that
 * does not parse, a field outside its limits, a finding of an unknown class) is an invalid review, never a clean one.
 */
export function parseReviewOutput(answer: string): Result<ParsedReview> {
  if (answer.length > MAX_ANSWER_CHARS) {
    return invalid(`it is longer than ${String(MAX_ANSWER_CHARS)} characters`);
  }
  const block = splitBlock(answer);
  if (block === undefined) {
    return invalid('it does not end with the fenced json block the reviewer was asked for (the answer may have been cut off)');
  }
  const parsed = parseBlock(block.json);
  return parsed.ok ? ok({ ...parsed.value, prose: block.prose }) : parsed;
}

/** True when a finding of this class goes back to the worker: P0 up to and including the threshold. */
export function atOrAbove(severity: Severity, threshold: Severity): boolean {
  return SEVERITIES.indexOf(severity) <= SEVERITIES.indexOf(threshold);
}

export function blockingFindings(findings: readonly Finding[], threshold: Severity): Finding[] {
  return findings.filter((finding) => atOrAbove(finding.severity, threshold));
}

export type SeverityCounts = Readonly<Record<Severity, number>>;

export function countBySeverity(findings: readonly Finding[]): SeverityCounts {
  const counts: Record<Severity, number> = { P0: 0, P1: 0, P2: 0, P3: 0, P4: 0 };
  for (const finding of findings) {
    counts[finding.severity] += 1;
  }
  return counts;
}
