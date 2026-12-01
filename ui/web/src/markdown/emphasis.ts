export type Mark = 'em' | 'strong';

/** A run of `*` or `_`. Matches are recorded on the two runs; the tree is built afterwards in one pass. */
export class Delim {
  readonly opens: Mark[] = [];
  readonly closes: Mark[] = [];
  remaining: number;

  readonly ch: string;
  readonly canOpen: boolean;
  readonly canClose: boolean;
  /** Index of its token, which orders runs. */
  readonly at: number;

  constructor(run: { readonly ch: string; readonly canOpen: boolean; readonly canClose: boolean; readonly at: number; readonly count: number }) {
    ({ ch: this.ch, canOpen: this.canOpen, canClose: this.canClose, at: this.at } = run);
    this.remaining = run.count;
  }

  take(count: number): void {
    this.remaining -= count;
  }
}

const WHITESPACE = /\s/u;
const PUNCTUATION = /[\p{P}\p{S}]/u;

function isSpace(char: string): boolean {
  return char === '' || WHITESPACE.test(char);
}

function isPunct(char: string): boolean {
  return char !== '' && PUNCTUATION.test(char);
}

function leftFlanking(before: string, after: string): boolean {
  return !isSpace(after) && (!isPunct(after) || isSpace(before) || isPunct(before));
}

function rightFlanking(before: string, after: string): boolean {
  return !isSpace(before) && (!isPunct(before) || isSpace(after) || isPunct(after));
}

/** Whether a run between the characters `before` and `after` can open and/or close emphasis. */
export function flanking(ch: string, before: string, after: string): { canOpen: boolean; canClose: boolean } {
  const left = leftFlanking(before, after);
  const right = rightFlanking(before, after);
  if (ch === '*') {
    return { canOpen: left, canClose: right };
  }
  return { canOpen: left && (!right || isPunct(before)), canClose: right && (!left || isPunct(after)) };
}

/**
 * A closer only looks at the newest opener of its own character, and runs that start inside a matched pair
 * are dropped, so every run is touched a bounded number of times however hostile the text is.
 */
export class Emphasis {
  private readonly stacks = new Map<string, Delim[]>();

  add(delim: Delim): void {
    if (delim.canClose) {
      this.close(delim);
    }
    if (delim.remaining > 0 && delim.canOpen) {
      this.stackOf(delim.ch).push(delim);
    }
  }

  /** Openers that start after `position` can no longer match anything before it. */
  dropAbove(position: number): void {
    for (const stack of this.stacks.values()) {
      while ((stack.at(-1)?.at ?? -1) > position) {
        stack.pop();
      }
    }
  }

  private stackOf(ch: string): Delim[] {
    const stack = this.stacks.get(ch) ?? [];
    this.stacks.set(ch, stack);
    return stack;
  }

  private close(closer: Delim): void {
    const stack = this.stackOf(closer.ch);
    let opener = stack.at(-1);
    while (opener !== undefined && closer.remaining > 0) {
      const use = opener.remaining >= 2 && closer.remaining >= 2 ? 2 : 1;
      const mark: Mark = use === 2 ? 'strong' : 'em';
      opener.opens.push(mark);
      closer.closes.push(mark);
      opener.take(use);
      closer.take(use);
      this.dropAbove(opener.at);
      if (opener.remaining === 0) {
        stack.pop();
      }
      opener = stack.at(-1);
    }
  }
}
