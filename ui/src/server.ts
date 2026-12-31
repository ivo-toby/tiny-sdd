import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hostAllowed, isStateChanging, originAllowed, type HostPolicy } from './api/guards.js';
import { readJsonBody, retryAfterHeader, SECURITY_HEADERS, sendError, sendFailure, sendJson } from './api/respond.js';
import { createRoutes, type ApiServices } from './api/routes.js';
import { matchRoute, type Route } from './api/router.js';
import { serveStatic } from './api/static.js';
import { createAuthService, type AuthService } from './auth/service.js';
import { createConversationManager, type ConversationManager } from './conversations/manager.js';
import type { SettingsService } from './settings/service.js';
import type { ReviewEngine } from './review/engine.js';
import { createReviewService } from './review/wiring.js';
import type { FeatureEngine } from './features/engine.js';
import { createFeatureService } from './features/wiring.js';
import type { ProjectHub } from './projects/hub.js';
import { describeError, errnoCode, fail, ok, type Result } from './result.js';

export interface ServerOptions {
  readonly version: string;
  readonly tinysdd: { readonly version: string; readonly path: string };
  readonly host: string;
  readonly allowedHosts: readonly string[];
  readonly trustProxy: boolean;
  readonly accessKey: string;
  readonly hub: ProjectHub;
  /** The registry's folder, where the page registers projects. */
  readonly dataDir: string;
  /** Folders the page may create, initialise or register projects in. */
  readonly projectRoots: readonly string[];
  /** Folder of the built page, `ui/dist/web`. */
  readonly staticRoot: string;
  readonly heartbeatMs?: number;
  readonly runPoll?: ApiServices['runPoll'];
  readonly piAgentDir?: string;
  readonly auth?: AuthService;
  /** The conversations with the controlling agent. Without it the daemon has no controller configured: conversations can be listed but not started. */
  readonly conversations?: ConversationManager;
  /** The review loop. Without it the project routes report the loop as off. */
  readonly review?: ReviewEngine;
  /** The document loop. Without it the routes use an engine with no writer or reviewer configured. */
  readonly features?: FeatureEngine;
  /** The settings routes. Without it the daemon does not serve them. */
  readonly settings?: SettingsService;
  /** The GitHub profile list for the workers page; default local only until the daemon names the repository URL. */
  readonly profileCatalogUrl?: string | null;
  /** Injected fetch for the profile list, for tests with a fake repository. */
  readonly profileCatalogFetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Gets the error behind a 500; the message never holds request headers. */
  readonly onError?: (message: string) => void;
}

interface Target {
  readonly path: string;
  readonly query: URLSearchParams;
}

const HTTP_OK = 200;

function parseTarget(request: IncomingMessage): Target | undefined {
  const raw = request.url ?? '';
  if (!raw.startsWith('/')) {
    return undefined;
  }
  const [path = '', query = ''] = raw.split('?', 2);
  return { path, query: new URLSearchParams(query) };
}

function isApi(path: string): boolean {
  return path === '/api' || path.startsWith('/api/');
}

function profileOptions(options: ServerOptions): Pick<ApiServices, 'profileCatalogUrl' | 'profileCatalogFetch'> {
  return {
    ...(options.profileCatalogUrl === undefined ? {} : { profileCatalogUrl: options.profileCatalogUrl }),
    ...(options.profileCatalogFetch === undefined ? {} : { profileCatalogFetch: options.profileCatalogFetch }),
  };
}

class App {
  private readonly auth: AuthService;
  private readonly routes: Route[];
  private readonly policy: HostPolicy;

  constructor(private readonly options: ServerOptions) {
    this.auth = options.auth ?? createAuthService({ accessKey: options.accessKey, trustProxy: options.trustProxy });
    const services: ApiServices = {
      auth: this.auth,
      hub: options.hub,
      binaryPath: options.tinysdd.path,
      binaryVersion: options.tinysdd.version,
      dataDir: options.dataDir,
      projectRoots: options.projectRoots,
      ...(options.heartbeatMs === undefined ? {} : { heartbeatMs: options.heartbeatMs }),
      ...(options.runPoll === undefined ? {} : { runPoll: options.runPoll }),
      ...(options.piAgentDir === undefined ? {} : { piAgentDir: options.piAgentDir }),
      review: options.review ?? createReviewService({ hub: options.hub, dataDir: options.dataDir, binaryPath: options.tinysdd.path, promptFile: '' }),
      features: options.features ?? createFeatureService({ hub: options.hub, dataDir: options.dataDir, binary: options.tinysdd, config: { controller: () => undefined, documentReviewer: {}, review: {} }, writerPromptFile: '', reviewerPromptFile: '' }),
      ...(options.settings === undefined ? {} : { settings: options.settings }),
      ...profileOptions(options),
      conversations: options.conversations ?? createConversationManager({ dataDir: options.dataDir, controller: undefined, promptFile: '' }),
    };
    this.routes = createRoutes(services);
    this.policy = { host: options.host, allowedHosts: options.allowedHosts };
  }

  async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      response.setHeader(name, value);
    }
    const target = parseTarget(request);
    if (target === undefined) {
      sendError(response, 'NOT_FOUND', 'Not found');
    } else if (target.path === '/health') {
      this.health(request, response);
    } else if (!hostAllowed(request, this.policy)) {
      sendError(response, 'HOST_NOT_ALLOWED', 'The Host header does not name this server.');
    } else if (isStateChanging(request.method ?? 'GET') && !originAllowed(request)) {
      sendError(response, 'ORIGIN_NOT_ALLOWED', 'The Origin header is missing or foreign.');
    } else if (isApi(target.path)) {
      await this.api(request, response, target);
    } else {
      await this.page(request, response, target);
    }
  }

  private health(request: IncomingMessage, response: ServerResponse): void {
    if (request.method !== 'GET') {
      sendError(response, 'METHOD_NOT_ALLOWED', 'Use GET', { allow: 'GET' });
      return;
    }
    const { version, tinysdd } = this.options;
    sendJson(response, HTTP_OK, { ok: true, version, pid: process.pid, tinysdd });
  }

  private async page(request: IncomingMessage, response: ServerResponse, target: Target): Promise<void> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      sendError(response, 'METHOD_NOT_ALLOWED', 'Use GET', { allow: 'GET, HEAD' });
      return;
    }
    await serveStatic(request, response, this.options.staticRoot, target.path);
  }

  private async api(request: IncomingMessage, response: ServerResponse, target: Target): Promise<void> {
    const match = matchRoute(this.routes, request.method ?? 'GET', target.path);
    if (match.kind === 'none') {
      sendError(response, 'NOT_FOUND', 'Not found');
      return;
    }
    if (match.kind === 'method') {
      sendError(response, 'METHOD_NOT_ALLOWED', `Use ${match.allow.join(', ')}`, { allow: match.allow.join(', ') });
      return;
    }
    if (match.route.access === 'session' && !this.permit(request, response)) {
      return;
    }
    const body = request.method === 'POST' || request.method === 'PUT' ? await readJsonBody(request) : ok(undefined);
    if (!body.ok) {
      request.resume();
      sendFailure(response, body.error, { connection: 'close' });
      return;
    }
    await match.route.handler({ request, response, params: match.params, query: target.query, body: body.value });
  }

  /** True when the caller may proceed; otherwise the refusal is already sent. */
  private permit(request: IncomingMessage, response: ServerResponse): boolean {
    const outcome = this.auth.authenticate(request);
    if (outcome.kind === 'authenticated') {
      return true;
    }
    if (outcome.kind === 'limited') {
      sendError(response, 'RATE_LIMITED', 'Too many failed attempts. Try again later.', retryAfterHeader(outcome.retryAfterSeconds));
    } else {
      sendError(response, 'UNAUTHENTICATED', 'Log in with the access key first.');
    }
    return false;
  }
}

export function createServer(options: ServerOptions): Server {
  const app = new App(options);
  return createHttpServer((request, response) => {
    app.handle(request, response).catch((error: unknown) => {
      options.onError?.(`request failed: ${describeError(error)}`);
      if (!response.headersSent) {
        sendError(response, 'INTERNAL_ERROR', 'Internal error');
      } else {
        response.destroy();
      }
    });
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
