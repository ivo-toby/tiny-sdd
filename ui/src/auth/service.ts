import type { IncomingMessage } from 'node:http';
import { createKeyMatcher } from './access-key.js';
import { createFailureLimiter, type FailureLimiter } from './rate-limit.js';
import { createSessionStore, type SessionStore } from './sessions.js';

export const SESSION_COOKIE = 'tsui_session';
const BEARER = /^Bearer\s+(\S+)\s*$/i;

export type AuthOutcome =
  | { readonly kind: 'authenticated' }
  | { readonly kind: 'anonymous' }
  | { readonly kind: 'rejected' }
  | { readonly kind: 'limited'; readonly retryAfterSeconds: number };

export type LoginOutcome =
  | { readonly kind: 'ok'; readonly sessionId: string }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'limited'; readonly retryAfterSeconds: number };

export interface AuthService {
  /** Bearer key first, then the session cookie. A wrong bearer key counts as a failed attempt. */
  authenticate(request: IncomingMessage): AuthOutcome;
  login(request: IncomingMessage, key: string): LoginOutcome;
  logout(request: IncomingMessage): void;
  /** `Set-Cookie` value for a new session, or for clearing it when `id` is undefined. */
  cookie(request: IncomingMessage, id: string | undefined): string;
}

export interface AuthOptions {
  readonly accessKey: string;
  readonly trustProxy: boolean;
  readonly sessions?: SessionStore;
  readonly limiter?: FailureLimiter;
}

function header(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

export function readCookie(request: IncomingMessage, name: string): string | undefined {
  for (const part of (header(request, 'cookie') ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) {
      return rest.join('=');
    }
  }
  return undefined;
}

/** Behind a trusted proxy every socket address is the proxy's, so the last forwarded hop is the client. */
function clientAddress(request: IncomingMessage, trustProxy: boolean): string {
  const forwarded = trustProxy ? header(request, 'x-forwarded-for')?.split(',').at(-1)?.trim() : undefined;
  return forwarded === undefined || forwarded === '' ? (request.socket.remoteAddress ?? 'unknown') : forwarded;
}

export function createAuthService(options: AuthOptions): AuthService {
  const matches = createKeyMatcher(options.accessKey);
  const sessions = options.sessions ?? createSessionStore();
  const limiter = options.limiter ?? createFailureLimiter();
  const addressOf = (request: IncomingMessage): string => clientAddress(request, options.trustProxy);
  const secure = (request: IncomingMessage): boolean =>
    options.trustProxy && header(request, 'x-forwarded-proto')?.toLowerCase() === 'https';

  const checkKey = (request: IncomingMessage, key: string): AuthOutcome => {
    const address = addressOf(request);
    const retryAfterSeconds = limiter.retryAfterSeconds(address);
    if (retryAfterSeconds > 0) {
      return { kind: 'limited', retryAfterSeconds };
    }
    if (matches(key)) {
      return { kind: 'authenticated' };
    }
    limiter.recordFailure(address);
    return { kind: 'rejected' };
  };

  return {
    authenticate(request) {
      const bearer = BEARER.exec(header(request, 'authorization') ?? '')?.[1];
      if (bearer !== undefined) {
        return checkKey(request, bearer);
      }
      const session = readCookie(request, SESSION_COOKIE);
      return session !== undefined && sessions.touch(session) ? { kind: 'authenticated' } : { kind: 'anonymous' };
    },
    login(request, key) {
      const outcome = checkKey(request, key);
      if (outcome.kind === 'limited') {
        return outcome;
      }
      return outcome.kind === 'authenticated' ? { kind: 'ok', sessionId: sessions.create() } : { kind: 'invalid' };
    },
    logout(request) {
      const session = readCookie(request, SESSION_COOKIE);
      if (session !== undefined) {
        sessions.destroy(session);
      }
    },
    cookie(request, id) {
      const attributes = ['HttpOnly', 'SameSite=Strict', 'Path=/', ...(secure(request) ? ['Secure'] : [])];
      const value = id === undefined ? `${SESSION_COOKIE}=; Max-Age=0` : `${SESSION_COOKIE}=${id}`;
      return [value, ...attributes].join('; ');
    },
  };
}
