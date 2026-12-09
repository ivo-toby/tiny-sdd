import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ErrorCode, Failure, Result } from '../result.js';
import { fail, isRecord, ok } from '../result.js';

export const MAX_BODY_BYTES = 65_536;
export const HTTP_OK = 200;
const HTTP_INTERNAL_ERROR = 500;
const JSON_TYPE = 'application/json';

const STATUS: Readonly<Partial<Record<ErrorCode, number>>> = {
  INVALID_BODY: 400,
  INVALID_RUN_ID: 400,
  INVALID_QUERY: 400,
  SETTINGS_UNKNOWN_FIELD: 400,
  SETTINGS_CONTROLLER_INVALID: 400,
  SETTINGS_REVIEWER_INVALID: 400,
  SETTINGS_REVIEW_INVALID: 400,
  SETTINGS_DOCUMENT_REVIEWER_INVALID: 400,
  SETTINGS_PROJECT_ROOTS_INVALID: 400,
  SETTINGS_HOST_INVALID: 400,
  SETTINGS_PORT_INVALID: 400,
  MCP_INVALID: 400,
  MCP_NOT_FOUND: 404,
  MCP_EXISTS: 409,
  MCP_FILE_INVALID: 409,
  MCP_IO: 500,
  MCP_CHECK_FAILED: 502,
  CONFIG_INVALID: 409,
  UNAUTHENTICATED: 401,
  INVALID_KEY: 401,
  ORIGIN_NOT_ALLOWED: 403,
  NOT_FOUND: 404,
  PROJECT_NOT_FOUND: 404,
  TASK_NOT_FOUND: 404,
  FILE_OUTSIDE_PROJECT: 404,
  FILE_NOT_FOUND: 404,
  RUN_NOT_FOUND: 404,
  RUN_OUTPUT_MISSING: 404,
  METHOD_NOT_ALLOWED: 405,
  PROJECT_UNAVAILABLE: 409,
  PROJECT_PATH_MISSING: 409,
  PROJECT_NOT_A_DIRECTORY: 409,
  PROJECT_NOT_A_GIT_REPO: 409,
  PROJECT_NOT_INITIALISED: 409,
  PROJECT_CONFIG_INVALID: 409,
  PROJECT_ALREADY_REGISTERED: 409,
  PROJECT_ALREADY_INITIALISED: 409,
  PROJECT_CREATE_FAILED: 409,
  PATH_OUTSIDE_ROOTS: 403,
  PI_MODELS_UNAVAILABLE: 404,
  CONTROLLER_NOT_CONFIGURED: 409,
  CONTROLLER_BINARY_NOT_FOUND: 409,
  CONTROLLER_SKILL_MISSING: 409,
  CONTROLLER_START_FAILED: 502,
  CONTROLLER_EXITED: 502,
  CONTROLLER_COMMAND_FAILED: 502,
  CONVERSATION_NOT_FOUND: 404,
  REVIEW_NOT_FOUND: 404,
  REVIEW_BUSY: 409,
  REVIEW_NOT_POSSIBLE: 409,
  REVIEWER_NOT_CONFIGURED: 409,
  DOCUMENT_REVIEWER_NOT_CONFIGURED: 409,
  REVIEW_OPERATOR_MISSING: 409,
  REVIEW_DISABLED: 409,
  CONVERSATION_LIMIT: 429,
  FEATURE_NOT_FOUND: 404,
  FEATURE_DOC_UNKNOWN: 404,
  FEATURE_THREAD_NOT_FOUND: 404,
  FEATURE_FINDING_NOT_FOUND: 404,
  FEATURE_BUSY: 409,
  FEATURE_NOT_RUNNING: 409,
  FEATURE_WAITING: 409,
  FEATURE_NO_LOOP: 409,
  FEATURE_DOC_LOCKED: 409,
  FEATURE_SAME_MODEL: 409,
  FEATURE_OUTSIDE_WRITE: 409,
  FEATURE_GUARD_UNAVAILABLE: 409,
  FEATURE_PROPOSAL_MISSING: 409,
  FEATURE_PROPOSAL_STALE: 409,
  FEATURE_PROPOSAL_INVALID: 409,
  FEATURE_QUOTE_NOT_FOUND: 409,
  FEATURE_QUOTE_AMBIGUOUS: 409,
  FEATURE_FILE_INVALID: 400,
  FEATURE_NOT_POSSIBLE: 409,
  FEATURE_INVALID_ID: 400,
  INTERVIEW_NOT_FOUND: 404,
  INTERVIEW_NOT_POSSIBLE: 409,
  TINYSDD_ERROR: 422,
  APPROVED_NOT_STARTED: 422,
  APPLIED_NOT_ACCEPTED: 422,
  SENT_BACK_NOT_STARTED: 422,
  NO_EVIDENCE: 409,
  TINYSDD_CHANGE_UNSUPPORTED: 409,
  TINYSDD_WORKER_UNSUPPORTED: 409,
  BODY_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  HOST_NOT_ALLOWED: 421,
  RATE_LIMITED: 429,
};

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};

export const HTML_CSP =
  "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

export function sendJson(response: ServerResponse, status: number, body: object, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': `${JSON_TYPE}; charset=utf-8`,
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    ...headers,
  });
  response.end(payload);
}

export function retryAfterHeader(seconds: number): Record<string, string> {
  return { 'retry-after': String(seconds) };
}

export function sendData(response: ServerResponse, data: unknown, headers: Record<string, string> = {}): void {
  sendJson(response, HTTP_OK, { ok: true, data }, headers);
}

export function sendFailure(response: ServerResponse, failure: Pick<Failure, 'code' | 'message' | 'cli'>, headers: Record<string, string> = {}): void {
  const status = STATUS[failure.code] ?? HTTP_INTERNAL_ERROR;
  // The CLI's own code and message travel beside ours so the page can show what the CLI said.
  const cli = failure.cli === undefined ? {} : { cli: { code: failure.cli.code, message: failure.cli.message } };
  sendJson(response, status, { ok: false, error: { code: failure.code, message: failure.message, ...cli } }, headers);
}

export function sendError(response: ServerResponse, code: ErrorCode, message: string, headers: Record<string, string> = {}): void {
  sendFailure(response, { code, message }, headers);
}

function mediaType(request: IncomingMessage): string {
  const raw = request.headers['content-type'] ?? '';
  return (raw.split(';')[0] ?? '').trim().toLowerCase();
}

function hasBody(request: IncomingMessage): boolean {
  const length = request.headers['content-length'];
  return (length !== undefined && length !== '0') || request.headers['transfer-encoding'] !== undefined;
}

function parseBody(chunks: readonly Buffer[]): Result<unknown> {
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return ok(parsed);
  } catch {
    return fail('INVALID_BODY', 'The request body is not valid JSON.');
  }
}

function collect(request: IncomingMessage): Promise<Result<unknown>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (result: Result<unknown>): void => {
      if (!done) {
        done = true;
        resolve(result);
      }
    };
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        finish(fail('BODY_TOO_LARGE', `The request body is larger than ${String(MAX_BODY_BYTES)} bytes.`));
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      finish(parseBody(chunks));
    });
    request.on('error', () => {
      finish(fail('INVALID_BODY', 'The request body could not be read.'));
    });
  });
}

/** An absent body is ok(undefined); a body needs `content-type: application/json` and at most 64 KiB. */
export async function readJsonBody(request: IncomingMessage): Promise<Result<unknown>> {
  if (!hasBody(request)) {
    return ok(undefined);
  }
  if (mediaType(request) !== JSON_TYPE) {
    return fail('UNSUPPORTED_MEDIA_TYPE', 'Send the body as application/json.');
  }
  if (Number(request.headers['content-length'] ?? 0) > MAX_BODY_BYTES) {
    return fail('BODY_TOO_LARGE', `The request body is larger than ${String(MAX_BODY_BYTES)} bytes.`);
  }
  return collect(request);
}

export function jsonField(body: unknown, key: string): unknown {
  return isRecord(body) ? body[key] : undefined;
}
