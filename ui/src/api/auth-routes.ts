import type { AuthService } from '../auth/service.js';
import { jsonField, retryAfterHeader, sendData, sendError } from './respond.js';
import type { Handler } from './router.js';

export function loginHandler(auth: AuthService): Handler {
  return ({ request, response, body }) => {
    const key = jsonField(body, 'key');
    if (typeof key !== 'string' || key === '') {
      sendError(response, 'INVALID_BODY', 'Send {"key": "<access key>"}.');
      return;
    }
    const outcome = auth.login(request, key);
    if (outcome.kind === 'limited') {
      sendError(response, 'RATE_LIMITED', 'Too many failed attempts. Try again later.', retryAfterHeader(outcome.retryAfterSeconds));
    } else if (outcome.kind === 'invalid') {
      sendError(response, 'INVALID_KEY', 'The access key is not correct.');
    } else {
      sendData(response, { authenticated: true }, { 'set-cookie': auth.cookie(request, outcome.sessionId) });
    }
  };
}

export function logoutHandler(auth: AuthService): Handler {
  return ({ request, response }) => {
    auth.logout(request);
    sendData(response, { authenticated: false }, { 'set-cookie': auth.cookie(request, undefined) });
  };
}

const STARTED_AT = new Date().toISOString();

export function sessionHandler(auth: AuthService): Handler {
  return ({ request, response }) => {
    const outcome = auth.authenticate(request);
    if (outcome.kind === 'limited') {
      sendError(response, 'RATE_LIMITED', 'Too many failed attempts. Try again later.', retryAfterHeader(outcome.retryAfterSeconds));
      return;
    }
    sendData(response, { authenticated: outcome.kind === 'authenticated', startedAt: STARTED_AT });
  };
}
