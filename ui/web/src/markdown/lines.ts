/** Classifiers for single lines of Markdown. Nothing here looks at more than the line it is given. */
export const MAX_DEPTH = 10;
export const CODE_INDENT = 4;
const MAX_BLOCK_INDENT = 3;
const MAX_HEADING = 6;
const MAX_MARKER_DIGITS = 9;
const FENCE_MIN = 3;
const HR_MIN = 3;
const TAB_STOP = 4;

export function expandTabs(line: string): string {
  let width = 0;
  let at = 0;
  while (line[at] === ' ' || line[at] === '\t') {
    width = line[at] === '\t' ? width + TAB_STOP - (width % TAB_STOP) : width + 1;
    at += 1;
  }
  return at === 0 ? line : ' '.repeat(width) + line.slice(at);
}

export function indentOf(line: string): number {
  let at = 0;
  while (line[at] === ' ') {
    at += 1;
  }
  return at;
}

export function isBlank(line: string): boolean {
  return line.trim() === '';
}

/** True when `text` is one or more of `char` and nothing else. */
function onlyChar(text: string, char: string): boolean {
  for (const each of text) {
    if (each !== char) {
      return false;
    }
  }
  return text !== '';
}

export function isHr(line: string): boolean {
  const text = line.trim().replaceAll(' ', '');
  const mark = text[0];
  const marked = mark === '-' || mark === '*' || mark === '_';
  return indentOf(line) <= MAX_BLOCK_INDENT && marked && text.length >= HR_MIN && onlyChar(text, mark);
}

export interface Fence {
  readonly char: string;
  readonly size: number;
  readonly indent: number;
  readonly info: string;
}

export function fenceOf(line: string): Fence | null {
  const indent = indentOf(line);
  const char = line[indent];
  if (indent > MAX_BLOCK_INDENT || (char !== '`' && char !== '~')) {
    return null;
  }
  let end = indent;
  while (line[end] === char) {
    end += 1;
  }
  const info = line.slice(end).trim();
  const valid = end - indent >= FENCE_MIN && !(char === '`' && info.includes('`'));
  return valid ? { char, size: end - indent, indent, info } : null;
}

export function closesFence(line: string, fence: Fence): boolean {
  const text = line.trim();
  return indentOf(line) <= MAX_BLOCK_INDENT && text.length >= fence.size && onlyChar(text, fence.char);
}

function hashCount(line: string, from: number): number {
  let count = 0;
  while (line[from + count] === '#') {
    count += 1;
  }
  return count;
}

/** The text of an ATX heading without its closing hashes. */
function withoutClosing(content: string): string {
  let end = content.length;
  while (end > 0 && content[end - 1] === '#') {
    end -= 1;
  }
  return end === 0 || content[end - 1] === ' ' ? content.slice(0, end).trimEnd() : content;
}

export function headingOf(line: string): { level: number; text: string } | null {
  const indent = indentOf(line);
  const level = hashCount(line, indent);
  const next = line[indent + level];
  const valid = indent <= MAX_BLOCK_INDENT && level >= 1 && level <= MAX_HEADING && (next === undefined || next === ' ');
  return valid ? { level, text: withoutClosing(line.slice(indent + level).trim()) } : null;
}

/** 1 for a line of `=`, 2 for a line of `-`, else 0: the underline of a setext heading. */
export function setextLevel(line: string): number {
  const text = line.trim();
  if (indentOf(line) > MAX_BLOCK_INDENT) {
    return 0;
  }
  if (onlyChar(text, '=')) {
    return 1;
  }
  return onlyChar(text, '-') ? 2 : 0;
}

export interface Marker {
  readonly ordered: boolean;
  readonly delimiter: string;
  readonly start: number;
  readonly contentIndent: number;
  /** The first line of the item without its marker. */
  readonly first: string;
}

interface Head {
  readonly width: number;
  readonly ordered: boolean;
  readonly delimiter: string;
}

function orderedHead(rest: string): Head | null {
  let digits = 0;
  while (digits <= MAX_MARKER_DIGITS && /\d/u.test(rest[digits] ?? '')) {
    digits += 1;
  }
  const delimiter = rest[digits] ?? '';
  const valid = digits >= 1 && digits <= MAX_MARKER_DIGITS && (delimiter === '.' || delimiter === ')');
  return valid ? { width: digits + 1, ordered: true, delimiter } : null;
}

/** Width of the marker at the start of `rest` and its kind; null when it is not a list marker. */
function markerHead(rest: string): Head | null {
  const first = rest[0] ?? '';
  return '-*+'.includes(first) && first !== '' ? { width: 1, ordered: false, delimiter: first } : orderedHead(rest);
}

/** Where the item's content starts after the marker: one space, or the spaces given when they are 1 to 4. */
function gapAfter(after: string): number {
  const spaces = indentOf(after);
  return after.trim() === '' || spaces > CODE_INDENT ? 1 : spaces;
}

export function markerOf(line: string): Marker | null {
  const indent = indentOf(line);
  const rest = line.slice(indent);
  const head = indent <= MAX_BLOCK_INDENT && !isHr(line) ? markerHead(rest) : null;
  const after = head === null ? '' : rest.slice(head.width);
  if (head === null || (after !== '' && !after.startsWith(' '))) {
    return null;
  }
  const gap = gapAfter(after);
  const start = head.ordered ? Number(rest.slice(0, head.width - 1)) : 1;
  return { ordered: head.ordered, delimiter: head.delimiter, start, contentIndent: indent + head.width + gap, first: after.trim() === '' ? '' : after.slice(gap) };
}

export function isQuote(line: string): boolean {
  return indentOf(line) <= MAX_BLOCK_INDENT && line.trimStart().startsWith('>');
}

/** True when `line` starts something that ends a paragraph. */
export function startsBlock(line: string, depth: number): boolean {
  if (fenceOf(line) !== null || headingOf(line) !== null || isHr(line)) {
    return true;
  }
  const marker = markerOf(line);
  const interrupts = marker !== null && (!marker.ordered || marker.start === 1) && marker.first !== '';
  return depth < MAX_DEPTH && (isQuote(line) || interrupts);
}
