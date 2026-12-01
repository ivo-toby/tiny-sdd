import type { IncomingMessage } from 'node:http';

export interface HostPolicy {
  /** `host` of the config. */
  readonly host: string;
  readonly allowedHosts: readonly string[];
}

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

function authority(host: string, port: number): string {
  const bracketed = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `${bracketed}:${String(port)}`.toLowerCase();
}

function headerValue(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/** DNS rebinding defence: the request must name this server, not a host that merely resolves to it. */
export function hostAllowed(request: IncomingMessage, policy: HostPolicy): boolean {
  const received = headerValue(request, 'host')?.toLowerCase();
  const port = request.socket.localPort;
  if (received === undefined || port === undefined) {
    return false;
  }
  const own = [policy.host, ...LOOPBACK].map((host) => authority(host, port));
  return own.includes(received) || policy.allowedHosts.some((entry) => entry.toLowerCase() === received);
}

export function isStateChanging(method: string): boolean {
  return method !== 'GET' && method !== 'HEAD';
}

/** A state-changing request must come from a page served by this same host. */
export function originAllowed(request: IncomingMessage): boolean {
  const origin = headerValue(request, 'origin');
  const host = headerValue(request, 'host')?.toLowerCase();
  if (origin === undefined || host === undefined) {
    return false;
  }
  try {
    return new URL(origin).host.toLowerCase() === host;
  } catch {
    return false;
  }
}
