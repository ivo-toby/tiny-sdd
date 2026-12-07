import type { TaskSummary } from '../api/contract.js';

/** No part of a summary is longer than this; it is a teaser, and the whole brief is one click away. */
export const MAX_SUMMARY_CHARS = 1200;

const FENCE = /^\s*(```|~~~)/u;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/u;
const OPERATOR_SECTION = /^for the operator\b/iu;
const OUTCOME_SECTION = /^(?:\d+[.)]\s*)?outcome\b/iu;
const STATUS_LINE = /^status\s*:/iu;
const BUILT_LABEL = /^(?:#{1,6}\s*)?(?:\*\*|__)?\s*what gets built\s*:?\s*(?:\*\*|__)?\s*:?\s*(.*)$/iu;
const DONE_LABEL = /^(?:#{1,6}\s*)?(?:\*\*|__)?\s*done when\s*:?\s*(?:\*\*|__)?\s*:?\s*(.*)$/iu;
const ELLIPSIS = '…';

function clip(text: string): string {
  return text.length > MAX_SUMMARY_CHARS ? `${text.slice(0, MAX_SUMMARY_CHARS - 1).trimEnd()}${ELLIPSIS}` : text;
}

interface Section {
  readonly title: string;
  readonly level: number;
  readonly lines: readonly string[];
}

/** The title and level of a `#` or `##` heading line outside a code fence, otherwise null. */
function headingOf(raw: string, fenced: boolean): { title: string; level: number } | null {
  const heading = fenced ? null : HEADING.exec(raw);
  const level = heading?.[1]?.length ?? 0;
  return heading !== null && level <= 2 ? { title: heading[2] ?? '', level } : null;
}

/** The `##` sections of a brief; lines in a code fence are text, never a heading. */
function sectionsOf(text: string): Section[] {
  const sections: { title: string; level: number; lines: string[] }[] = [];
  let fenced = false;
  for (const raw of text.split(/\r?\n/u)) {
    if (FENCE.test(raw)) {
      fenced = !fenced;
    }
    const heading = headingOf(raw, fenced);
    if (heading !== null) {
      sections.push({ ...heading, lines: [] });
    } else {
      sections.at(-1)?.lines.push(raw);
    }
  }
  return sections;
}

function trimmed(lines: readonly string[]): string {
  return lines.join('\n').trim();
}

/** The text after a label line: what follows on the label's own line, then the lines up to the next label. */
function labelled(lines: readonly string[], label: RegExp, stops: readonly RegExp[]): string | null {
  const start = lines.findIndex((line) => label.test(line.trim()));
  if (start < 0) {
    return null;
  }
  const own = label.exec((lines[start] ?? '').trim())?.[1] ?? '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => stops.some((stop) => stop.test(line.trim())));
  const body = trimmed([own, ...(end < 0 ? rest : rest.slice(0, end))]);
  return body === '' ? null : body;
}

/**
 * The "For the operator" section: "What gets built:" and "Done when:" with their bullets. Text before the first
 * label is guidance for the brief's writer and is not shown. A section without the labels is shown whole as what gets built.
 */
function operatorSummary(lines: readonly string[]): TaskSummary | null {
  const built = labelled(lines, BUILT_LABEL, [DONE_LABEL]);
  const done = labelled(lines, DONE_LABEL, [BUILT_LABEL]);
  if (built === null && done === null) {
    const whole = trimmed(lines);
    return whole === '' ? null : { source: 'operator', built: clip(whole), doneWhen: null };
  }
  return { source: 'operator', built: clip(built ?? ''), doneWhen: done === null ? null : clip(done) };
}

/** The first paragraph of the section: its lines up to the first blank line, leading blank lines skipped. */
function firstParagraph(lines: readonly string[]): string {
  const start = lines.findIndex((line) => line.trim() !== '');
  if (start < 0) {
    return '';
  }
  const rest = lines.slice(start);
  const end = rest.findIndex((line) => line.trim() === '');
  return trimmed(end < 0 ? rest : rest.slice(0, end));
}

/**
 * What the page shows as "what gets built" and "done when", without a model: the brief's "For the operator" section
 * as written, else the first paragraph of "Outcome and boundaries" (or, without that section, the text under the title
 * after the `Status:` line); null when the brief has neither.
 */
export function briefSummary(text: string): TaskSummary | null {
  const sections = sectionsOf(text);
  const operator = sections.find((section) => OPERATOR_SECTION.test(section.title));
  const fromOperator = operator === undefined ? null : operatorSummary(operator.lines);
  if (fromOperator !== null) {
    return fromOperator;
  }
  const outcome = sections.find((section) => OUTCOME_SECTION.test(section.title));
  const title = sections.find((section) => section.level === 1);
  const intro = title === undefined ? [] : title.lines.filter((line) => !STATUS_LINE.test(line.trim()));
  const paragraph = firstParagraph(outcome === undefined ? intro : outcome.lines);
  return paragraph === '' ? null : { source: 'outcome', built: clip(paragraph), doneWhen: null };
}
