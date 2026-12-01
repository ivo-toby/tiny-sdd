import type { Align, Block, Inline } from './ast.js';
import { parseInline } from './inline.js';
import { closesFence, CODE_INDENT, expandTabs, fenceOf, headingOf, indentOf, isBlank, isHr, isQuote, markerOf, MAX_DEPTH, setextLevel, startsBlock, type Fence, type Marker } from './lines.js';
import { splitRow, tableAlign } from './table.js';

export { MAX_DEPTH } from './lines.js';

/**
 * Block Markdown by lines. Containers (quotes, list items) re-parse their stripped lines one level deeper,
 * and nesting stops at MAX_DEPTH, so the work is at most MAX_DEPTH passes over the text.
 */
const LANGUAGE = /^[\w+.#-]{1,30}/u;

function inlineCells(cells: readonly string[], count: number): Inline[][] {
  return Array.from({ length: count }, (_, index) => parseInline(cells[index] ?? ''));
}

function sameList(marker: Marker | null, first: Marker): boolean {
  return marker !== null && marker.ordered === first.ordered && marker.delimiter === first.delimiter;
}

/** A blank line between an item's own top-level blocks makes the list loose. */
function isLoose(lines: readonly string[]): boolean {
  let blank = false;
  for (const line of lines.slice(1)) {
    if (line === '') {
      blank = true;
    } else if (blank && indentOf(line) === 0 && markerOf(line) === null) {
      return true;
    } else {
      blank = false;
    }
  }
  return false;
}

class Parser {
  private at = 0;
  private readonly out: Block[] = [];

  constructor(
    private readonly lines: readonly string[],
    private readonly depth: number,
  ) {}

  private line(offset = 0): string {
    return this.lines[this.at + offset] ?? '';
  }

  private more(): boolean {
    return this.at < this.lines.length;
  }

  run(): Block[] {
    while (this.more()) {
      const line = this.line();
      if (isBlank(line)) {
        this.at += 1;
      } else if (indentOf(line) >= CODE_INDENT) {
        this.indentedCode();
      } else {
        this.block(line);
      }
    }
    return this.out;
  }

  private block(line: string): void {
    const heading = headingOf(line);
    const fence = fenceOf(line);
    const marker = this.depth < MAX_DEPTH ? markerOf(line) : null;
    const align = tableAlign(line, this.line(1));
    if (fence !== null) {
      this.fenced(fence);
    } else if (heading !== null) {
      this.out.push({ t: 'heading', level: heading.level, c: parseInline(heading.text) });
      this.at += 1;
    } else if (isHr(line)) {
      this.out.push({ t: 'hr' });
      this.at += 1;
    } else if (this.depth < MAX_DEPTH && isQuote(line)) {
      this.quote();
    } else if (marker !== null) {
      this.list(marker);
    } else if (align !== null) {
      this.table(align);
    } else {
      this.paragraph();
    }
  }

  private fenced(fence: Fence): void {
    const body: string[] = [];
    this.at += 1;
    while (this.more() && !closesFence(this.line(), fence)) {
      const line = this.line();
      body.push(line.slice(Math.min(indentOf(line), fence.indent)));
      this.at += 1;
    }
    this.at += 1;
    this.out.push({ t: 'code', lang: LANGUAGE.exec(fence.info)?.[0] ?? '', text: body.join('\n') });
  }

  private indentedCode(): void {
    const body: string[] = [];
    while (this.more() && (isBlank(this.line()) || indentOf(this.line()) >= CODE_INDENT)) {
      body.push(this.line().slice(CODE_INDENT));
      this.at += 1;
    }
    while (isBlank(body.at(-1) ?? 'x')) {
      body.pop();
    }
    this.out.push({ t: 'code', lang: '', text: body.join('\n') });
  }

  private quote(): void {
    const inner: string[] = [];
    while (this.more() && this.quoteLine(inner)) {
      this.at += 1;
    }
    this.out.push({ t: 'quote', c: parseLines(inner, this.depth + 1) });
  }

  /** Adds the current line to a quote's content; false when the quote ends here. */
  private quoteLine(inner: string[]): boolean {
    const line = this.line();
    if (isQuote(line)) {
      const text = line.trimStart().slice(1);
      inner.push(text.startsWith(' ') ? text.slice(1) : text);
      return true;
    }
    const lazy = !isBlank(line) && !isBlank(inner.at(-1) ?? '') && !startsBlock(line, this.depth);
    if (lazy) {
      inner.push(line);
    }
    return lazy;
  }

  private list(first: Marker): void {
    const items: Block[][] = [];
    let tight = true;
    while (this.more() && sameList(markerOf(this.line()), first)) {
      const item = this.itemLines(markerOf(this.line()) ?? first);
      items.push(parseLines(item.lines, this.depth + 1));
      tight = tight && !item.loose && !this.blankBeforeNextItem(first);
    }
    this.out.push({ t: 'list', ordered: first.ordered, start: first.start, tight, items });
  }

  /** True when blank lines separate the item just read from another item of the same list. */
  private blankBeforeNextItem(first: Marker): boolean {
    const ahead = this.blanksAhead(0);
    return ahead > 0 && sameList(markerOf(this.line(ahead)), first);
  }

  private blanksAhead(from: number): number {
    let ahead = from;
    while (this.at + ahead < this.lines.length && isBlank(this.line(ahead))) {
      ahead += 1;
    }
    return ahead;
  }

  private itemLines(marker: Marker): { lines: string[]; loose: boolean } {
    const lines = [marker.first];
    this.at += 1;
    let taken = this.itemLine(marker, lines);
    while (this.more() && taken > 0) {
      this.at += taken;
      taken = this.more() ? this.itemLine(marker, lines) : 0;
    }
    return { lines, loose: isLoose(lines) };
  }

  /** Adds what the current line (and the blank lines before it) contribute to an item; the count of lines used, 0 at its end. */
  private itemLine(marker: Marker, lines: string[]): number {
    const line = this.line();
    if (isBlank(line)) {
      const ahead = this.blanksAhead(0);
      if (this.at + ahead >= this.lines.length || indentOf(this.line(ahead)) < marker.contentIndent) {
        return 0;
      }
      lines.push(...Array.from({ length: ahead }, () => ''));
      return ahead;
    }
    if (indentOf(line) >= marker.contentIndent) {
      lines.push(line.slice(marker.contentIndent));
      return 1;
    }
    const lazy = !isBlank(lines.at(-1) ?? '') && !startsBlock(line, this.depth) && markerOf(line) === null;
    if (lazy) {
      lines.push(line.trimStart());
    }
    return lazy ? 1 : 0;
  }

  private table(align: Align[]): void {
    const head = inlineCells(splitRow(this.line()), align.length);
    this.at += 2;
    const rows: Inline[][][] = [];
    while (this.more() && !isBlank(this.line()) && !startsBlock(this.line(), this.depth)) {
      rows.push(inlineCells(splitRow(this.line()), align.length));
      this.at += 1;
    }
    this.out.push({ t: 'table', align, head, rows });
  }

  private paragraph(): void {
    const body = [this.line().trim()];
    this.at += 1;
    while (this.more() && !isBlank(this.line())) {
      const level = setextLevel(this.line());
      if (level > 0) {
        this.at += 1;
        this.out.push({ t: 'heading', level, c: parseInline(body.join('\n')) });
        return;
      }
      if (startsBlock(this.line(), this.depth)) {
        break;
      }
      body.push(this.line().trim());
      this.at += 1;
    }
    this.out.push({ t: 'p', c: parseInline(body.join('\n')) });
  }
}

function parseLines(lines: readonly string[], depth: number): Block[] {
  return new Parser(lines, depth).run();
}

/** Markdown text to a tree. Never throws and never reads past the text; raw HTML stays text. */
export function parseMarkdown(text: string): Block[] {
  const lines = text.split(/\r\n?|\n/u);
  if (lines.at(-1) === '') {
    lines.pop();
  }
  return parseLines(lines.map(expandTabs), 0);
}
