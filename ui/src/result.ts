export type ErrorCode =
  | 'USAGE'
  | 'CONFIG_INVALID'
  | 'CONFIG_IO'
  | 'BINARY_NOT_FOUND'
  | 'BINARY_UNUSABLE'
  | 'BINARY_TOO_OLD'
  | 'ALREADY_RUNNING'
  | 'PIDFILE_IO'
  | 'LISTEN_FAILED'
  | 'START_FAILED'
  | 'STOP_TIMEOUT';

export interface Failure {
  readonly code: ErrorCode;
  readonly message: string;
}

export interface Ok<T> {
  readonly ok: true;
  readonly value: T;
}

export interface Err {
  readonly ok: false;
  readonly error: Failure;
}

export type Result<T> = Ok<T> | Err;

export function ok<T>(value: T): Ok<T> {
  return { ok: true, value };
}

export function fail(code: ErrorCode, message: string): Err {
  return { ok: false, error: { code, message } };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function errnoCode(error: unknown): string | undefined {
  if (isRecord(error) && typeof error['code'] === 'string') {
    return error['code'];
  }
  return undefined;
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
