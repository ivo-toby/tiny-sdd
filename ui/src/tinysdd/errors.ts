import { isRecord } from '../result.js';

export type TinysddErrorCode =
  | 'TINYSDD_TIMEOUT'
  | 'TINYSDD_SPAWN_FAILED'
  | 'TINYSDD_INVALID_OUTPUT'
  | 'TINYSDD_ERROR'
  | 'TINYSDD_SCHEMA_UNSUPPORTED'
  | 'TINYSDD_READ_FAILED';

/** The CLI's own `{ ok: false, error }`, kept as printed. */
export interface CliError {
  readonly code: string;
  readonly message: string;
  readonly details?: unknown;
}

export interface TinysddFailure {
  readonly code: TinysddErrorCode;
  readonly message: string;
  /** Present only for TINYSDD_ERROR. */
  readonly cli?: CliError;
}

export interface TinysddOk<T> {
  readonly ok: true;
  readonly value: T;
}

export interface TinysddErr {
  readonly ok: false;
  readonly error: TinysddFailure;
}

export type TinysddResult<T> = TinysddOk<T> | TinysddErr;

export function tinysddOk<T>(value: T): TinysddOk<T> {
  return { ok: true, value };
}

export function tinysddFail(code: TinysddErrorCode, message: string): TinysddErr {
  return { ok: false, error: { code, message } };
}

export function cliFailure(cli: CliError): TinysddErr {
  return { ok: false, error: { code: 'TINYSDD_ERROR', message: `tinysdd failed with ${cli.code}: ${cli.message}`, cli } };
}

export function parseCliError(value: unknown): CliError | undefined {
  if (!isRecord(value) || typeof value['code'] !== 'string' || typeof value['message'] !== 'string') {
    return undefined;
  }
  const base = { code: value['code'], message: value['message'] };
  return Object.hasOwn(value, 'details') ? { ...base, details: value['details'] } : base;
}
