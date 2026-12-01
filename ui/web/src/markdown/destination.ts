/** The `(url "title")` part of an inline link, read in a window of at most MAX_DESTINATION characters. */
export const MAX_DESTINATION = 2000;
const ESCAPED = /\\([!-/:-@[-`{-~])/gu;

export interface Destination {
  readonly href: string;
  /** Index just after the closing parenthesis. */
  readonly end: number;
}

interface Read {
  readonly text: string;
  readonly end: number;
}

/** `indexOf` that gives up at `limit`, so a text full of unmatched openers never rescans to its end. */
export function findBounded(src: string, char: string, from: number, limit: number): number {
  for (let at = from; at < limit && at < src.length; at += 1) {
    if (src[at] === char) {
      return at;
    }
  }
  return -1;
}

function skipSpace(src: string, from: number, limit: number): number {
  let at = from;
  while (at < limit && (src[at] === ' ' || src[at] === '\n')) {
    at += 1;
  }
  return at;
}

function readAngle(src: string, at: number, limit: number): Read | null {
  const close = findBounded(src, '>', at, limit);
  return close === -1 ? null : { text: src.slice(at + 1, close), end: close + 1 };
}

function parenDelta(char: string | undefined): number {
  if (char === '(') {
    return 1;
  }
  return char === ')' ? -1 : 0;
}

function readPlain(src: string, start: number, limit: number): Read {
  let depth = 0;
  let at = start;
  while (at < limit && src[at] !== ' ' && src[at] !== '\n') {
    if (src[at] === '\\') {
      at += 2;
      continue;
    }
    depth += parenDelta(src[at]);
    if (depth < 0) {
      break;
    }
    at += 1;
  }
  return { text: src.slice(start, at).replaceAll(ESCAPED, '$1'), end: at };
}

/** The index after an optional quoted title; null when a quote is never closed. */
function skipTitle(src: string, at: number, limit: number): number | null {
  const quote = src[at];
  if (quote !== '"' && quote !== "'") {
    return at;
  }
  const close = findBounded(src, quote, at + 1, limit);
  return close === -1 ? null : skipSpace(src, close + 1, limit);
}

/** `from` is the index of the `(`. */
export function destinationAt(src: string, from: number): Destination | null {
  const limit = Math.min(src.length, from + MAX_DESTINATION);
  const start = skipSpace(src, from + 1, limit);
  const read = src[start] === '<' ? readAngle(src, start, limit) : readPlain(src, start, limit);
  if (read === null) {
    return null;
  }
  const titled = skipTitle(src, skipSpace(src, read.end, limit), limit);
  return titled !== null && titled < limit && src[titled] === ')' ? { href: read.text, end: titled + 1 } : null;
}
