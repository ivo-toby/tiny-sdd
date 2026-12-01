import { isRecord } from '../result.js';
import { tinysddFail, tinysddOk, type TinysddErr, type TinysddResult } from './errors.js';

export type Json = Record<string, unknown>;

function describe(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  return Array.isArray(value) ? 'array' : typeof value;
}

function absent(source: Json, key: string): boolean {
  return !Object.hasOwn(source, key) || source[key] === null;
}

/**
 * Collects every problem of one parse instead of stopping at the first, so a
 * changed CLI output is reported in full. Each reader returns a harmless
 * default after recording a problem; the caller checks `problems` at the end.
 */
export class Reader {
  readonly problems: string[] = [];

  private wrong(path: string, key: string, expected: string, value: unknown): void {
    this.problems.push(`${path}.${key} must be ${expected}, got ${describe(value)}`);
  }

  object(value: unknown, path: string): Json {
    if (isRecord(value)) {
      return value;
    }
    this.problems.push(`${path} must be an object, got ${describe(value)}`);
    return {};
  }

  str(source: Json, path: string, key: string): string {
    const value = source[key];
    if (typeof value === 'string') {
      return value;
    }
    this.wrong(path, key, 'a string', value);
    return '';
  }

  optStr(source: Json, path: string, key: string): string | null {
    return absent(source, key) ? null : this.str(source, path, key);
  }

  num(source: Json, path: string, key: string): number {
    const value = source[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
    this.wrong(path, key, 'a number', value);
    return 0;
  }

  bool(source: Json, path: string, key: string): boolean {
    const value = source[key];
    if (typeof value === 'boolean') {
      return value;
    }
    this.wrong(path, key, 'a boolean', value);
    return false;
  }

  optBool(source: Json, path: string, key: string): boolean | null {
    return absent(source, key) ? null : this.bool(source, path, key);
  }

  list(source: Json, path: string, key: string): unknown[] {
    const value = source[key];
    if (Array.isArray(value)) {
      const items: unknown[] = value;
      return items;
    }
    this.wrong(path, key, 'an array', value);
    return [];
  }

  strList(source: Json, path: string, key: string): string[] {
    const items = this.list(source, path, key);
    const strings = items.filter((item): item is string => typeof item === 'string');
    if (strings.length !== items.length) {
      this.wrong(path, key, 'an array of strings', items);
    }
    return strings;
  }

  optStrList(source: Json, path: string, key: string): string[] | null {
    return absent(source, key) ? null : this.strList(source, path, key);
  }
}

export function createReader(): Reader {
  return new Reader();
}

export function problemsFailure(reader: Reader): TinysddErr {
  return tinysddFail('TINYSDD_INVALID_OUTPUT', `Unexpected tinysdd output: ${reader.problems.join('; ')}`);
}

export function finish<T>(reader: Reader, value: T): TinysddResult<T> {
  return reader.problems.length === 0 ? tinysddOk(value) : problemsFailure(reader);
}

/** `schemaVersion` is exact: any other value is an explicit, separate error. */
export function checkSchemaVersion(source: Json, key: string, path: string): TinysddResult<undefined> {
  const version = source[key];
  if (version === 1) {
    return tinysddOk(undefined);
  }
  if (version === undefined) {
    return tinysddFail('TINYSDD_INVALID_OUTPUT', `Unexpected tinysdd output: ${path}.${key} is missing`);
  }
  return tinysddFail(
    'TINYSDD_SCHEMA_UNSUPPORTED',
    `tinysdd reports ${path}.${key} ${JSON.stringify(version)}; this tiny-sdd-ui understands 1 only.`,
  );
}
