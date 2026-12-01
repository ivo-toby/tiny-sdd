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
  | 'STOP_TIMEOUT'
  | 'GIT_NOT_FOUND'
  | 'PROJECT_PATH_MISSING'
  | 'PROJECT_NOT_A_DIRECTORY'
  | 'PROJECT_NOT_A_GIT_REPO'
  | 'PROJECT_NOT_INITIALISED'
  | 'PROJECT_CONFIG_INVALID'
  | 'PROJECT_ALREADY_REGISTERED'
  | 'PROJECT_NOT_FOUND'
  | 'REGISTRY_IO'
  | 'REGISTRY_INVALID'
  | 'REGISTRY_UNSUPPORTED_VERSION';

export interface Failure {
  readonly code: ErrorCode;
  readonly message: string;
  readonly details?: unknown;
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

export function fail(code: ErrorCode, message: string, details?: unknown): Err {
  return { ok: false, error: details === undefined ? { code, message } : { code, message, details } };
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
