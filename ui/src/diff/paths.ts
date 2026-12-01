import { TextDecoder, TextEncoder } from 'node:util';

// Path handling for unified diffs: git quotes unusual names, and TinySDD's patch.diff names both
// sides `workspace-before/...` and `workspace-after/...` (`git diff --no-index --no-prefix`).

const MAX_PATH_CHARS = 4096;
const MAX_HEADER_CHARS = 2 * MAX_PATH_CHARS + 2;
const OCTAL_DIGITS = 3;
const OCTAL_BASE = 8;
const BYTE_RANGE = 256;
const OCTAL_DIGIT = /^[0-7]$/u;
const QUOTE = '"';
const BACKSLASH = '\\';
const SIMPLE_ESCAPES: ReadonlyMap<string, string> = new Map([
  ['n', '\n'],
  ['t', '\t'],
  ['r', '\r'],
  ['a', '\u0007'],
  ['b', '\b'],
  ['f', '\f'],
  ['v', '\v'],
  [QUOTE, QUOTE],
  [BACKSLASH, BACKSLASH],
]);
const WORKSPACE_BEFORE = 'workspace-before/';
const WORKSPACE_AFTER = 'workspace-after/';
const OLD_PREFIXES = [WORKSPACE_BEFORE, 'a/'];
const NEW_PREFIXES = [WORKSPACE_AFTER, 'b/'];

export const UNKNOWN_PATH = '(unknown path)';

function octalRun(chars: readonly string[], from: number): string {
  let digits = '';
  while (digits.length < OCTAL_DIGITS && OCTAL_DIGIT.test(chars[from + digits.length] ?? '')) {
    digits += chars[from + digits.length] ?? '';
  }
  return digits;
}

interface Escape {
  readonly bytes: readonly number[];
  /** Index of the last character the escape used. */
  readonly last: number;
}

/** The bytes of the escape whose backslash is at `at`: an octal byte or a one-character escape. */
function escapeAt(chars: readonly string[], at: number, encoder: TextEncoder): Escape {
  const digits = octalRun(chars, at + 1);
  if (digits !== '') {
    return { bytes: [Number.parseInt(digits, OCTAL_BASE) % BYTE_RANGE], last: at + digits.length };
  }
  const escaped = chars[at + 1] ?? '';
  return { bytes: [...encoder.encode(SIMPLE_ESCAPES.get(escaped) ?? escaped)], last: at + 1 };
}

/** The bytes of a git C-style quoted name (`"a\tb"`, octal escapes for UTF-8 bytes), decoded as UTF-8. */
export function unquote(text: string): string {
  if (text.length < 2 || !text.startsWith(QUOTE) || !text.endsWith(QUOTE)) {
    return text;
  }
  const chars = Array.from(text.slice(1, -1));
  const encoder = new TextEncoder();
  const bytes: number[] = [];
  for (let at = 0; at < chars.length; at += 1) {
    const char = chars[at] ?? '';
    if (char === BACKSLASH) {
      const escape = escapeAt(chars, at, encoder);
      bytes.push(...escape.bytes);
      at = escape.last;
    } else {
      bytes.push(...encoder.encode(char));
    }
  }
  return new TextDecoder().decode(Uint8Array.from(bytes));
}

/** The end index (exclusive) of a quoted token that starts at `from`, or -1. */
function quotedEnd(text: string, from: number): number {
  for (let at = from + 1; at < text.length; at += 1) {
    if (text.charAt(at) === BACKSLASH) {
      at += 1;
    } else if (text.charAt(at) === QUOTE) {
      return at + 1;
    }
  }
  return -1;
}

/** The name from a `---` or `+++` line: quotes undone, a trailing tab and timestamp dropped; null for /dev/null. */
export function headerName(raw: string): string | null {
  const text = raw.length > MAX_PATH_CHARS * 2 ? raw.slice(0, MAX_PATH_CHARS * 2) : raw;
  const name = text.startsWith(QUOTE) ? unquote(text.slice(0, Math.max(quotedEnd(text, 0), 0))) : (text.split('\t', 1)[0] ?? '');
  return name === '/dev/null' ? null : name;
}

function prefixOf(name: string | null, prefixes: readonly string[]): string {
  return name === null ? '' : (prefixes.find((prefix) => name.startsWith(prefix)) ?? '');
}

interface Pair {
  readonly old: string | null;
  readonly new: string | null;
}

function isWorkspacePair(oldPrefix: string, newPrefix: string): boolean {
  return oldPrefix === WORKSPACE_BEFORE || newPrefix === WORKSPACE_AFTER;
}

function isGitPair(oldName: string | null, newName: string | null, prefixes: readonly [string, string]): boolean {
  return (oldName === null || prefixes[0] === 'a/') && (newName === null || prefixes[1] === 'b/');
}

/** Removes the side prefix when the pair of names shows one (workspace-before/after, or git's a/ and b/). */
export function stripPrefixes(oldName: string | null, newName: string | null): Pair {
  const oldPrefix = prefixOf(oldName, OLD_PREFIXES);
  const newPrefix = prefixOf(newName, NEW_PREFIXES);
  if (!isWorkspacePair(oldPrefix, newPrefix) && !isGitPair(oldName, newName, [oldPrefix, newPrefix])) {
    return { old: oldName, new: newName };
  }
  return { old: oldName?.slice(oldPrefix.length) ?? null, new: newName?.slice(newPrefix.length) ?? null };
}

/** A name that carries only the side prefix of a new or deleted file (both header lines name the same side). */
export function stripSidePrefix(name: string): string {
  return name.slice(prefixOf(name, [...OLD_PREFIXES, ...NEW_PREFIXES]).length);
}

/** The `workspace-before/` or `workspace-after/` prefix of a rename or copy name; git's own a/ and b/ never appear there. */
export function stripWorkspacePrefix(name: string): string {
  return name.slice(prefixOf(name, [WORKSPACE_BEFORE, WORKSPACE_AFTER]).length);
}

function splitUnquoted(rest: string): readonly [string, string] | null {
  let fallback: readonly [string, string] | null = null;
  for (let at = rest.indexOf(' '); at !== -1; at = rest.indexOf(' ', at + 1)) {
    const left = rest.slice(0, at);
    const right = rest.slice(at + 1);
    fallback ??= [left, right];
    const pair = stripPrefixes(left, right);
    if (pair.old === pair.new) {
      return [left, right];
    }
  }
  return fallback;
}

/** The two names of a `diff --git A B` line; null when they cannot be told apart. */
export function gitHeaderNames(rest: string): readonly [string, string] | null {
  if (rest.length > MAX_HEADER_CHARS) {
    return null;
  }
  if (rest.startsWith(QUOTE)) {
    const end = quotedEnd(rest, 0);
    return end === -1 || rest.charAt(end) !== ' ' ? null : [unquote(rest.slice(0, end)), unquote(rest.slice(end + 1))];
  }
  const quoted = rest.endsWith(QUOTE) ? rest.lastIndexOf(' "') : -1;
  if (quoted !== -1) {
    return [rest.slice(0, quoted), unquote(rest.slice(quoted + 1))];
  }
  return splitUnquoted(rest);
}
