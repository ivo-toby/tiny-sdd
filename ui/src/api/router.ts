import type { IncomingMessage, ServerResponse } from 'node:http';

export interface RequestContext {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly params: Readonly<Record<string, string>>;
  readonly query: URLSearchParams;
  /** Parsed JSON for a POST, undefined when it had no body. */
  readonly body: unknown;
}

export type Handler = (context: RequestContext) => void | Promise<void>;

export interface Route {
  readonly method: string;
  /** Segments separated by `/`; `:name` captures one segment. */
  readonly pattern: string;
  /** `session`: needs the access key by cookie or bearer token. */
  readonly access: 'public' | 'session';
  readonly handler: Handler;
}

export type Match =
  | { readonly kind: 'found'; readonly route: Route; readonly params: Record<string, string> }
  | { readonly kind: 'method'; readonly allow: readonly string[] }
  | { readonly kind: 'none' };

function segments(path: string): string[] {
  return path.split('/').filter((part) => part !== '');
}

function decode(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

function capture(pattern: string, path: string): Record<string, string> | undefined {
  const wanted = segments(pattern);
  const actual = segments(path);
  if (wanted.length !== actual.length) {
    return undefined;
  }
  const params: Record<string, string> = {};
  for (const [index, part] of wanted.entries()) {
    const value = decode(actual[index] ?? '');
    if (value === undefined) {
      return undefined;
    }
    if (part.startsWith(':')) {
      params[part.slice(1)] = value;
    } else if (part !== value) {
      return undefined;
    }
  }
  return params;
}

export function matchRoute(routes: readonly Route[], method: string, path: string): Match {
  const allow: string[] = [];
  for (const route of routes) {
    const params = capture(route.pattern, path);
    if (params === undefined) {
      continue;
    }
    if (route.method === method) {
      return { kind: 'found', route, params };
    }
    allow.push(route.method);
  }
  return allow.length > 0 ? { kind: 'method', allow } : { kind: 'none' };
}
