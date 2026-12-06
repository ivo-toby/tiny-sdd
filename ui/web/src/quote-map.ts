// Maps a selection in the rendered document back to exact source text. The daemon accepts a quote only when it occurs exactly once
// in the file, so the page never sends what the reader saw (rendered text differs from its source) but a slice of the source itself.
// All of it is plain string work, without a DOM, so it can be tested directly.

/** A run of source text with its place in the file. `start` and `end` index the file text; `text` is `source.slice(start, end)`. */
export interface Segment {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** The longest quote the daemon takes (`MAX_QUOTE` of its body check). */
export const MAX_QUOTE = 4000;
/** Source characters that may be skipped in a row while looking for the next rendered character (a link destination is the longest run). */
const MAX_SKIP = 600;

const FENCE = /^ {0,3}(`{3,}|~{3,})/u;
const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/u;

function endsFence(content: string, open: string): boolean {
  const mark = content.trim();
  return mark.length >= open.length && mark.replaceAll(open.charAt(0), '') === '';
}

function lineParts(source: string): { readonly content: string; readonly at: number }[] {
  const lines: { content: string; at: number }[] = [];
  let at = 0;
  for (const raw of source.split(/(?<=\n)/u)) {
    lines.push({ content: raw.replace(/\r?\n$/u, ''), at });
    at += raw.length;
  }
  return lines;
}

/** Reads a source line by line and cuts it into blocks. */
class Blocks {
  readonly segments: Segment[] = [];
  private first = -1;
  private last = -1;
  private fence: string | null = null;

  constructor(private readonly source: string) {}

  private flush(): void {
    if (this.first >= 0) {
      this.segments.push({ start: this.first, end: this.last, text: this.source.slice(this.first, this.last) });
      this.first = -1;
    }
  }

  private track(content: string): void {
    if (this.fence !== null) {
      this.fence = endsFence(content, this.fence) ? null : this.fence;
    } else {
      this.fence = FENCE.exec(content)?.[1] ?? null;
    }
  }

  add(content: string, at: number): void {
    const outside = this.fence === null;
    if (outside && content.trim() === '') {
      this.flush();
      return;
    }
    const heading = outside && HEADING.test(content);
    if (heading) {
      this.flush();
    }
    this.first = this.first < 0 ? at : this.first;
    this.last = at + content.length;
    this.track(content);
    if (heading) {
      this.flush();
    }
  }

  done(): Segment[] {
    this.flush();
    return this.segments;
  }
}

/** Markdown blocks as the reader sees them: separated by blank lines, a heading on its own, a fenced code block whole. */
export function markdownSegments(source: string): Segment[] {
  const blocks = new Blocks(source);
  for (const { content, at } of lineParts(source)) {
    blocks.add(content, at);
  }
  return blocks.done();
}

/** One segment per line, blank lines included, so the line numbers of a source view are the file's own. */
export function lineSegments(source: string): Segment[] {
  return lineParts(source).map(({ content, at }) => ({ start: at, end: at + content.length, text: content }));
}

function sameChar(a: string, b: string): boolean {
  return a === b || (/\s/u.test(a) && /\s/u.test(b));
}

/**
 * For each character of the rendered text, the index of the source character it came from, or -1.
 * The rendered text is the source without its markup, so it is a subsequence of it: a greedy match finds each character at the first
 * source position that has it. A markup character that equals the next text character can be taken by mistake (in a link destination,
 * say); the slice built from the result is still real source text, only its edge can be a little off.
 */
export function alignRendered(source: string, rendered: string): number[] {
  const map: number[] = [];
  let at = 0;
  for (const char of rendered) {
    let found = -1;
    const limit = Math.min(source.length, at + MAX_SKIP);
    for (let index = at; index < limit; index += 1) {
      if (sameChar(source.charAt(index), char)) {
        found = index;
        break;
      }
    }
    for (let unit = 0; unit < char.length; unit += 1) {
      map.push(found < 0 ? -1 : found + unit);
    }
    at = found < 0 ? at : found + char.length;
  }
  return map;
}

function countOf(text: string, mark: string): number {
  return text.split(mark).length - 1;
}

const PAIRS = ['**', '__', '~~', '*', '_', '`'] as const;

function closePairs(source: string, from: number, to: number): { start: number; end: number } {
  let start = from;
  let end = to;
  for (const mark of PAIRS) {
    const inside = source.slice(start, end);
    const text = mark.length === 1 ? inside.replaceAll('**', '').replaceAll('__', '') : inside;
    if (countOf(text, mark) % 2 === 1) {
      if (source.startsWith(mark, end)) {
        end += mark.length;
      } else if (source.slice(0, start).endsWith(mark)) {
        start -= mark.length;
      }
    }
  }
  return { start, end };
}

/** A slice that opens a `**`, a `_`, a code span or a link without closing it (or the reverse) takes the missing half. */
function closeMarkup(source: string, from: number, to: number): { start: number; end: number } {
  const pairs = closePairs(source, from, to);
  let { start, end } = pairs;
  const inside = source.slice(start, end);
  if (countOf(inside, '[') > countOf(inside, ']')) {
    end += /^\]\([^)\n]*\)/u.exec(source.slice(end))?.[0].length ?? 0;
  } else if (inside.includes('](') && source.slice(0, start).endsWith('[')) {
    start -= 1;
  }
  return { start, end };
}

/**
 * The source range for the rendered range `[from, to)` of one segment, in file offsets; null when none of its characters has a source.
 * `map` is `alignRendered` of the segment's text.
 */
export function sourceRange(segment: Segment, map: readonly number[], from: number, to: number): { start: number; end: number } | null {
  let first = -1;
  let last = -1;
  for (let index = Math.max(0, from); index < Math.min(to, map.length); index += 1) {
    const at = map[index] ?? -1;
    if (at >= 0) {
      first = first < 0 ? at : first;
      last = at;
    }
  }
  if (first < 0) {
    return null;
  }
  const widened = closeMarkup(segment.text, first, last + 1);
  return { start: segment.start + widened.start, end: segment.start + widened.end };
}

/** How often `quote` occurs in `source`, overlaps included: two overlapping matches are already ambiguous for the daemon. */
export function occurrences(source: string, quote: string): number {
  let count = 0;
  let at = source.indexOf(quote);
  while (at >= 0 && quote !== '') {
    count += 1;
    at = source.indexOf(quote, at + 1);
  }
  return count;
}

export type QuoteChoice = { readonly ok: true; readonly quote: string } | { readonly ok: false; readonly reason: 'empty' | 'too-long' | 'ambiguous' };

function trimmed(source: string, start: number, end: number): { start: number; end: number } {
  const text = source.slice(start, end);
  const lead = text.length - text.trimStart().length;
  return { start: start + lead, end: end - (text.length - text.trimEnd().length) };
}

function lineBounds(source: string, start: number, end: number): { start: number; end: number } {
  const before = source.lastIndexOf('\n', start - 1);
  const after = source.indexOf('\n', end);
  return { start: before + 1, end: after < 0 ? source.length : after };
}

/**
 * The quote to send for the source range: the range itself when it occurs once in the file, else the lines it is in, else the whole
 * segment (a block) it starts in. Text that still occurs more than once is `ambiguous`; the reader must select more.
 */
export function chooseQuote(source: string, range: { readonly start: number; readonly end: number }, segment: Segment): QuoteChoice {
  const own = trimmed(source, range.start, range.end);
  if (own.end <= own.start) {
    return { ok: false, reason: 'empty' };
  }
  const rungs = [own, trimmed(source, lineBounds(source, own.start, own.end).start, lineBounds(source, own.start, own.end).end), trimmed(source, Math.min(segment.start, own.start), Math.max(segment.end, own.end))];
  let tooLong = false;
  for (const rung of rungs) {
    const quote = source.slice(rung.start, rung.end);
    if (quote.length > MAX_QUOTE) {
      tooLong = true;
    } else if (occurrences(source, quote) === 1) {
      return { ok: true, quote };
    }
  }
  return { ok: false, reason: tooLong ? 'too-long' : 'ambiguous' };
}

/** The quote of a whole block (its comment control): the block, cut at a line end when it is longer than the daemon takes. */
export function blockQuote(source: string, segment: Segment): QuoteChoice {
  const own = trimmed(source, segment.start, segment.end);
  let quote = source.slice(own.start, own.end);
  if (quote.length > MAX_QUOTE) {
    const cut = quote.lastIndexOf('\n', MAX_QUOTE);
    quote = quote.slice(0, cut > 0 ? cut : MAX_QUOTE);
  }
  if (quote === '') {
    return { ok: false, reason: 'empty' };
  }
  return occurrences(source, quote) === 1 ? { ok: true, quote } : { ok: false, reason: 'ambiguous' };
}

/** What to tell the reader when no quote could be made. */
export function refusalText(reason: 'empty' | 'too-long' | 'ambiguous'): string {
  switch (reason) {
    case 'empty':
      return 'Nothing in the selection is text of the file.';
    case 'too-long':
      return 'The selection is longer than a comment can quote. Select a shorter passage.';
    case 'ambiguous':
      return 'This text occurs more than once in the file. Select a longer passage, or switch to the source.';
  }
}
