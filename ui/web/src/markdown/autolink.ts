import { findBounded, MAX_DESTINATION } from './destination.js';
import { safeHref } from './url.js';

export interface Found {
  readonly url: string;
  /** Index just after what was consumed. */
  readonly end: number;
}

const URL_START = /^https?:\/\//iu;
const SCHEME_WIDTH = 'https://'.length;
const TRAILING = '.,:;!?\'")]*_~';
const STOPS = /[\s<]/u;
const WORD_CHAR = /[\p{L}\p{N}]/u;

/** `<https://example.test>` at `at`, which must be the `<`. */
export function angleLink(src: string, at: number): Found | null {
  const close = findBounded(src, '>', at + 1, at + MAX_DESTINATION);
  const inside = close === -1 ? '' : src.slice(at + 1, close);
  return URL_START.test(inside) && !STOPS.test(inside) && safeHref(inside) !== null ? { url: inside, end: close + 1 } : null;
}

function trimmedEnd(src: string, from: number): number {
  let end = from;
  while (end < src.length && !STOPS.test(src[end] ?? '')) {
    end += 1;
  }
  while (end > from && TRAILING.includes(src[end - 1] ?? '')) {
    end -= 1;
  }
  return end;
}

/** A bare `http://` or `https://` address at `at`, not in the middle of a word. */
export function bareLink(src: string, at: number): Found | null {
  const previous = at === 0 ? '' : (src[at - 1] ?? '');
  if (WORD_CHAR.test(previous) || !URL_START.test(src.slice(at, at + SCHEME_WIDTH))) {
    return null;
  }
  const end = trimmedEnd(src, at);
  return end - at > SCHEME_WIDTH ? { url: src.slice(at, end), end } : null;
}
