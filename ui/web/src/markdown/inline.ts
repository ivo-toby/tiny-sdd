import type { Inline } from './ast.js';
import { angleLink, bareLink, type Found } from './autolink.js';
import { CodeSpans, codeText } from './code-spans.js';
import { destinationAt, type Destination } from './destination.js';
import { Delim, Emphasis, flanking } from './emphasis.js';
import { buildInline, LinkOpen, type Tok } from './inline-tree.js';
import { safeHref } from './url.js';

/**
 * Inline Markdown in one left-to-right pass. Emphasis matches a closer only against the newest opener of the
 * same character, links look for their destination in a bounded window, and code spans find their closing
 * run through a table built once, so the work stays linear however hostile the text is.
 */

const ESCAPABLE = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';

class Bracket {
  innerLink = false;

  constructor(
    readonly at: number,
    readonly link: LinkOpen,
  ) {}
}

class Scanner {
  private readonly toks: Tok[] = [];
  private readonly emphasis = new Emphasis();
  private readonly brackets: Bracket[] = [];
  private readonly spans: CodeSpans;
  private readonly handlers = new Map<string, () => void>([
    ['\\', () => { this.escape(); }],
    ['\n', () => { this.newline(); }],
    ['`', () => { this.codeSpan(); }],
    ['*', () => { this.delimiter(); }],
    ['_', () => { this.delimiter(); }],
    ['[', () => { this.openBracket(false); }],
    ['!', () => { this.bang(); }],
    [']', () => { this.closeBracket(); }],
    ['<', () => { this.angle(); }],
    ['h', () => { this.bare(); }],
    ['H', () => { this.bare(); }],
  ]);
  private start = 0;
  private i = 0;

  constructor(private readonly src: string) {
    this.spans = new CodeSpans(src);
  }

  run(): Inline[] {
    while (this.i < this.src.length) {
      const handler = this.handlers.get(this.src[this.i] ?? '');
      if (handler === undefined) {
        this.i += 1;
      } else {
        handler();
      }
    }
    this.flush(this.src.length);
    return buildInline(this.toks);
  }

  private flush(end: number): void {
    if (end > this.start) {
      this.toks.push({ k: 'text', v: this.src.slice(this.start, end) });
    }
  }

  /** Emits `toks` for the source up to `this.i`, then continues at `next`. */
  private emit(next: number, ...toks: Tok[]): void {
    this.flush(this.i);
    this.toks.push(...toks);
    this.i = next;
    this.start = next;
  }

  private escape(): void {
    const next = this.src[this.i + 1] ?? '';
    if (next === '\n') {
      this.emit(this.afterIndent(this.i + 2), { k: 'br' });
    } else if (next !== '' && ESCAPABLE.includes(next)) {
      this.emit(this.i + 2, { k: 'text', v: next });
    } else {
      this.i += 1;
    }
  }

  private afterIndent(from: number): number {
    let at = from;
    while (this.src[at] === ' ') {
      at += 1;
    }
    return at;
  }

  private newline(): void {
    let end = this.i;
    while (end > this.start && this.src[end - 1] === ' ') {
      end -= 1;
    }
    const hard = this.i - end >= 2;
    this.flush(end);
    this.start = this.i;
    this.emit(this.afterIndent(this.i + 1), hard ? { k: 'br' } : { k: 'text', v: '\n' });
  }

  private codeSpan(): void {
    let end = this.i;
    while (this.src[end] === '`') {
      end += 1;
    }
    const size = end - this.i;
    const close = this.spans.closeOf(size, end);
    if (close === undefined) {
      this.i = end;
    } else {
      this.emit(close + size, { k: 'code', v: codeText(this.src.slice(end, close)) });
    }
  }

  private delimiter(): void {
    const ch = this.src[this.i] ?? '';
    let end = this.i;
    while (this.src[end] === ch) {
      end += 1;
    }
    const { canOpen, canClose } = flanking(ch, this.i === 0 ? '' : (this.src[this.i - 1] ?? ''), this.src[end] ?? '');
    const delim = new Delim({ ch, canOpen, canClose, at: this.toks.length + (this.i > this.start ? 1 : 0), count: end - this.i });
    this.emit(end, { k: 'delim', d: delim });
    this.emphasis.add(delim);
  }

  private bang(): void {
    if (this.src[this.i + 1] === '[') {
      this.openBracket(true);
    } else {
      this.i += 1;
    }
  }

  private openBracket(image: boolean): void {
    const link = new LinkOpen(image);
    this.flush(this.i);
    this.brackets.push(new Bracket(this.toks.length, link));
    this.toks.push({ k: 'lopen', l: link });
    this.i += image ? 2 : 1;
    this.start = this.i;
  }

  private destinationAfter(open: Bracket): Destination | null {
    const usable = open.link.image || !open.innerLink;
    return usable && this.src[this.i + 1] === '(' ? destinationAt(this.src, this.i + 1) : null;
  }

  private closeBracket(): void {
    const open = this.brackets.pop();
    if (open === undefined) {
      this.i += 1;
      return;
    }
    const destination = this.destinationAfter(open);
    const parent = this.brackets.at(-1);
    if (parent !== undefined && (open.innerLink || destination !== null)) {
      parent.innerLink = true;
    }
    if (destination === null) {
      this.i += 1;
      return;
    }
    this.flush(this.i);
    if (open.link.image) {
      this.finishImage(open, destination);
    } else {
      this.finishLink(open, destination);
    }
    this.i = destination.end;
    this.start = this.i;
  }

  private finishLink(open: Bracket, destination: Destination): void {
    const href = safeHref(destination.href);
    open.link.resolve(href);
    this.toks.push({ k: 'lend' });
    if (href === null) {
      this.toks.push({ k: 'text', v: ` (${destination.href})` });
    }
    this.emphasis.dropAbove(open.at);
  }

  private finishImage(open: Bracket, destination: Destination): void {
    const alt = this.toks
      .slice(open.at + 1)
      .map((tok) => (tok.k === 'text' || tok.k === 'code' ? tok.v : ''))
      .join('');
    this.toks.length = open.at;
    this.toks.push({ k: 'image', alt, src: destination.href });
    this.emphasis.dropAbove(open.at - 1);
  }

  private link(found: Found | null): void {
    if (found === null) {
      this.i += 1;
      return;
    }
    const link = new LinkOpen(false);
    link.resolve(found.url);
    this.emit(found.end, { k: 'lopen', l: link }, { k: 'text', v: found.url }, { k: 'lend' });
  }

  private angle(): void {
    this.link(angleLink(this.src, this.i));
  }

  private bare(): void {
    this.link(bareLink(this.src, this.i));
  }
}

export function parseInline(src: string): Inline[] {
  return new Scanner(src).run();
}
