const SPACE_CODE = 32;
const TAB = 9;
const LINE_FEED = 10;
const CARRIAGE_RETURN = 13;
const WHITESPACE_CODES: readonly number[] = [TAB, LINE_FEED, CARRIAGE_RETURN];

/** True when the text holds a control character; tab and line breaks are fine only when `allowLayout`. */
export function hasControlCharacter(value: string, allowLayout: boolean): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < SPACE_CODE && !(allowLayout && WHITESPACE_CODES.includes(code))) {
      return true;
    }
  }
  return false;
}

/** The first value that is set, else the fallback. */
export function pickOr<T>(fallback: T, ...values: readonly (T | undefined)[]): T {
  return values.find((value): value is T => value !== undefined) ?? fallback;
}

/** The first value that is set. */
export function pick<T>(...values: readonly (T | undefined)[]): T | undefined {
  return values.find((value): value is T => value !== undefined);
}
