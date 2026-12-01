import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describeError, errnoCode, fail, ok, type Result } from './result.js';

export interface HealthInfo {
  readonly version: string;
  readonly tinysdd: { readonly version: string; readonly path: string };
}

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const HTTP_METHOD_NOT_ALLOWED = 405;
const PLACEHOLDER_ORIGIN = 'http://localhost';

function sendJson(response: ServerResponse, status: number, body: object, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    ...headers,
  });
  response.end(payload);
}

function requestPath(request: IncomingMessage): string {
  try {
    return new URL(request.url ?? '/', PLACEHOLDER_ORIGIN).pathname;
  } catch {
    return '';
  }
}

export function createServer(health: HealthInfo): Server {
  return createHttpServer((request, response) => {
    if (requestPath(request) !== '/health') {
      sendJson(response, HTTP_NOT_FOUND, { ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } });
      return;
    }
    if (request.method !== 'GET') {
      sendJson(
        response,
        HTTP_METHOD_NOT_ALLOWED,
        { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET' } },
        { allow: 'GET' },
      );
      return;
    }
    sendJson(response, HTTP_OK, { ok: true, version: health.version, tinysdd: health.tinysdd });
  });
}

export function listen(server: Server, host: string, port: number): Promise<Result<AddressInfo>> {
  return new Promise((resolve) => {
    server.once('error', (error: Error) => {
      const reason = errnoCode(error) === 'EADDRINUSE' ? 'the address is already in use' : describeError(error);
      resolve(fail('LISTEN_FAILED', `Cannot listen on ${host}:${String(port)}: ${reason}`));
    });
    server.listen(port, host, () => {
      const address = server.address();
      resolve(
        address !== null && typeof address === 'object'
          ? ok(address)
          : fail('LISTEN_FAILED', 'The server did not report a TCP address.'),
      );
    });
  });
}

export function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => {
      resolve();
    });
    server.closeAllConnections();
  });
}
