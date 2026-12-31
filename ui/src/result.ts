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
  | 'STOP_UNVERIFIED'
  | 'GIT_NOT_FOUND'
  | 'PROJECT_PATH_MISSING'
  | 'PROJECT_NOT_A_DIRECTORY'
  | 'PROJECT_NOT_A_GIT_REPO'
  | 'PROJECT_NOT_INITIALISED'
  | 'PROJECT_CONFIG_INVALID'
  | 'PROJECT_ALREADY_REGISTERED'
  | 'PROJECT_NOT_FOUND'
  | 'PROJECT_ALREADY_INITIALISED'
  | 'PROJECT_CREATE_FAILED'
  | 'GIT_INIT_FAILED'
  | 'PATH_OUTSIDE_ROOTS'
  | 'PI_MODELS_UNAVAILABLE'
  | 'PROFILE_CATALOG_FAILED'
  | 'CONTROLLER_NOT_CONFIGURED'
  | 'CONTROLLER_BINARY_NOT_FOUND'
  | 'CONTROLLER_SKILL_MISSING'
  | 'CONTROLLER_START_FAILED'
  | 'CLAUDE_MODELS_UNAVAILABLE'
  | 'CONTROLLER_EXITED'
  | 'CONTROLLER_COMMAND_FAILED'
  | 'CONVERSATION_NOT_FOUND'
  | 'CONVERSATION_LIMIT'
  | 'CONVERSATION_IO'
  | 'REVIEWER_NOT_CONFIGURED'
  | 'DOCUMENT_REVIEWER_NOT_CONFIGURED'
  | 'REVIEW_OPERATOR_MISSING'
  | 'REVIEW_DISABLED'
  | 'REVIEW_NOT_FOUND'
  | 'REVIEW_BUSY'
  | 'REVIEW_IO'
  | 'REVIEW_REPORT_PATH'
  | 'REVIEW_OUTPUT_INVALID'
  | 'REVIEW_RUN_FAILED'
  | 'REVIEW_NOT_POSSIBLE'
  | 'FEATURE_IO'
  | 'FEATURE_NOT_FOUND'
  | 'FEATURE_DOC_UNKNOWN'
  | 'FEATURE_THREAD_NOT_FOUND'
  | 'FEATURE_FINDING_NOT_FOUND'
  | 'FEATURE_BUSY'
  | 'FEATURE_NOT_RUNNING'
  | 'FEATURE_WAITING'
  | 'FEATURE_NO_LOOP'
  | 'FEATURE_DOC_LOCKED'
  | 'FEATURE_SAME_MODEL'
  | 'FEATURE_OUTSIDE_WRITE'
  | 'FEATURE_GUARD_UNAVAILABLE'
  | 'FEATURE_PROPOSAL_MISSING'
  | 'FEATURE_PROPOSAL_STALE'
  | 'FEATURE_PROPOSAL_INVALID'
  | 'FEATURE_QUOTE_NOT_FOUND'
  | 'FEATURE_QUOTE_AMBIGUOUS'
  | 'FEATURE_FILE_INVALID'
  | 'FEATURE_NOT_POSSIBLE'
  | 'FEATURE_INVALID_ID'
  | 'INTERVIEW_NOT_FOUND'
  | 'INTERVIEW_NOT_POSSIBLE'
  | 'REGISTRY_IO'
  | 'REGISTRY_INVALID'
  | 'REGISTRY_UNSUPPORTED_VERSION'
  | 'APPROVED_NOT_STARTED'
  | 'APPLIED_NOT_ACCEPTED'
  | 'SENT_BACK_NOT_STARTED'
  | 'NO_EVIDENCE'
  | 'TINYSDD_TIMEOUT'
  | 'TINYSDD_SPAWN_FAILED'
  | 'TINYSDD_INVALID_OUTPUT'
  | 'TINYSDD_ERROR'
  | 'TINYSDD_SCHEMA_UNSUPPORTED'
  | 'TINYSDD_CHANGE_UNSUPPORTED'
  | 'TINYSDD_WORKER_UNSUPPORTED'
  | 'TINYSDD_READ_FAILED'
  | 'UNAUTHENTICATED'
  | 'INVALID_KEY'
  | 'RATE_LIMITED'
  | 'HOST_NOT_ALLOWED'
  | 'ORIGIN_NOT_ALLOWED'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'BODY_TOO_LARGE'
  | 'INVALID_BODY'
  | 'NOT_FOUND'
  | 'METHOD_NOT_ALLOWED'
  | 'PROJECT_UNAVAILABLE'
  | 'TASK_NOT_FOUND'
  | 'FILE_OUTSIDE_PROJECT'
  | 'FILE_NOT_FOUND'
  | 'INVALID_RUN_ID'
  | 'INVALID_QUERY'
  | 'RUN_NOT_FOUND'
  | 'RUN_OUTPUT_MISSING'
  | 'SETTINGS_UNKNOWN_FIELD'
  | 'SETTINGS_CONTROLLER_INVALID'
  | 'SETTINGS_REVIEWER_INVALID'
  | 'SETTINGS_REVIEW_INVALID'
  | 'SETTINGS_DOCUMENT_REVIEWER_INVALID'
  | 'SETTINGS_PROJECT_ROOTS_INVALID'
  | 'SETTINGS_HOST_INVALID'
  | 'SETTINGS_PORT_INVALID'
  | 'MCP_INVALID'
  | 'MCP_NOT_FOUND'
  | 'MCP_EXISTS'
  | 'MCP_FILE_INVALID'
  | 'MCP_IO'
  | 'MCP_CHECK_FAILED'
  | 'INTERNAL_ERROR';

/** The CLI's own `{ ok: false, error }`, kept as printed. */
export interface CliError {
  readonly code: string;
  readonly message: string;
  readonly details?: unknown;
  /** The envelope's own `data`, which a failed worker outcome prints beside the error. */
  readonly data?: unknown;
}

export interface Failure {
  readonly code: ErrorCode;
  readonly message: string;
  readonly details?: unknown;
  /** Present only for TINYSDD_ERROR. */
  readonly cli?: CliError;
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

export function cliFailure(cli: CliError): Err {
  return { ok: false, error: { code: 'TINYSDD_ERROR', message: `tinysdd failed with ${cli.code}: ${cli.message}`, cli } };
}

export function parseCliError(value: unknown): CliError | undefined {
  if (!isRecord(value) || typeof value['code'] !== 'string' || typeof value['message'] !== 'string') {
    return undefined;
  }
  const base = { code: value['code'], message: value['message'] };
  return Object.hasOwn(value, 'details') ? { ...base, details: value['details'] } : base;
}
