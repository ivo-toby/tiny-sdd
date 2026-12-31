import type { AuthService } from '../auth/service.js';
import type { ProjectHub } from '../projects/hub.js';
import { actionRoutes } from './action-routes.js';
import { loginHandler, logoutHandler, sessionHandler } from './auth-routes.js';
import type { ConversationManager } from '../conversations/manager.js';
import { conversationRoutes } from './conversation-routes.js';
import { eventsHandler } from './events-route.js';
import { createTinysddClient } from '../tinysdd/client.js';
import { listHandler, snapshotHandler, taskHandler } from './project-routes.js';
import type { Route } from './router.js';
import { runEventsHandler, runInfoHandler, runStreamHandler } from './run-routes.js';
import { diffRoutes } from './diff-routes.js';
import { fileRoutes } from './file-routes.js';
import { createHandler, initHandler, inspectHandler, optionsHandler, claudeModelsHandler, piModelsHandler, registerHandler } from './setup-routes.js';
import type { SettingsService } from '../settings/service.js';
import { settingsRoutes } from './settings-routes.js';
import { mcpRoutes } from './mcp-routes.js';
import { createMcpService } from '../mcp/service.js';
import { piAgentDir } from '../projects/pi-models.js';
import { workerRoutes } from './worker-routes.js';
import type { ReviewEngine } from '../review/engine.js';
import { reviewRoutes } from './review-routes.js';
import type { FeatureEngine } from '../features/engine.js';
import { featureRoutes } from './feature-routes.js';
import { createRunStreams, RUN_EVENTS_PAGE } from './run-stream.js';

export interface ApiServices {
  readonly auth: AuthService;
  readonly hub: ProjectHub;
  readonly heartbeatMs?: number;
  /** The tinysdd binary the run routes call. */
  readonly binaryPath: string;
  /** Its version, for the sentence that says what to upgrade when it lacks a command. */
  readonly binaryVersion?: string;
  /** The registry's folder; the setup routes register projects there. */
  readonly dataDir: string;
  /** The folders the setup routes may create, initialise or register projects in. */
  readonly projectRoots: readonly string[];
  /** Pi's agent directory, where `models.json` is read; default `$PI_CODING_AGENT_DIR`, else `~/.config/pi/agent`. */
  readonly piAgentDir?: string;
  /** Polling of a followed run; the defaults are 1500 ms, growing to 8000 ms while nothing is new. */
  readonly runPoll?: { readonly pollMs: number; readonly maxPollMs: number };
  /** The conversations with the controlling agent. */
  readonly conversations: ConversationManager;
  /** The review loop. */
  readonly review: ReviewEngine;
  /** The document loop. */
  readonly features: FeatureEngine;
  /** The settings routes are served only when this is present. */
  readonly settings?: SettingsService;
  /** The GitHub profile list read by the Settings worker page; absent leaves it local only. */
  readonly profileCatalogUrl?: string | null;
  /** Injected fetch for the profile list, for tests with a fake repository. */
  readonly profileCatalogFetch?: (input: string, init?: RequestInit) => Promise<Response>;
}

const RUN_CLIENT_TIMEOUT_MS = 30_000;

export function createRoutes(services: ApiServices): Route[] {
  const { auth, hub } = services;
  const client = createTinysddClient({ binary: services.binaryPath, timeoutMs: RUN_CLIENT_TIMEOUT_MS });
  const streams = createRunStreams({ read: (path, runId, after) => client.workerEvents(path, runId, { after, limit: RUN_EVENTS_PAGE }), ...services.runPoll });
  const setup = { dataDir: services.dataDir, binaryPath: services.binaryPath, roots: services.projectRoots, client };
  return [
    { method: 'POST', pattern: '/api/login', access: 'public', handler: loginHandler(auth) },
    { method: 'POST', pattern: '/api/logout', access: 'public', handler: logoutHandler(auth) },
    { method: 'GET', pattern: '/api/session', access: 'public', handler: sessionHandler(auth) },
    { method: 'GET', pattern: '/api/projects', access: 'session', handler: listHandler(hub) },
    { method: 'GET', pattern: '/api/projects/:id', access: 'session', handler: snapshotHandler(hub, services.review, services.features) },
    { method: 'GET', pattern: '/api/projects/:id/tasks/:taskId', access: 'session', handler: taskHandler(hub) },
    { method: 'GET', pattern: '/api/projects/:id/events', access: 'session', handler: eventsHandler(hub, services.heartbeatMs) },
    { method: 'GET', pattern: '/api/projects/:id/runs/:runId', access: 'session', handler: runInfoHandler(hub) },
    { method: 'GET', pattern: '/api/projects/:id/runs/:runId/events', access: 'session', handler: runEventsHandler(hub, client) },
    { method: 'GET', pattern: '/api/projects/:id/runs/:runId/stream', access: 'session', handler: runStreamHandler(hub, streams, services.heartbeatMs) },
    { method: 'POST', pattern: '/api/setup/inspect', access: 'session', handler: inspectHandler(setup, hub) },
    { method: 'POST', pattern: '/api/setup/options', access: 'session', handler: optionsHandler(setup) },
    { method: 'GET', pattern: '/api/setup/pi-models', access: 'session', handler: piModelsHandler(services.piAgentDir) },
    { method: 'GET', pattern: '/api/setup/claude-models', access: 'session', handler: claudeModelsHandler() },
    { method: 'POST', pattern: '/api/setup/create', access: 'session', handler: createHandler(setup) },
    { method: 'POST', pattern: '/api/setup/init', access: 'session', handler: initHandler(setup, hub) },
    { method: 'POST', pattern: '/api/setup/register', access: 'session', handler: registerHandler(setup, hub) },
    ...actionRoutes(hub, client),
    ...diffRoutes(hub),
    ...fileRoutes(hub),
    ...conversationRoutes(hub, services.conversations, services.heartbeatMs),
    ...reviewRoutes(hub, services.review, services.heartbeatMs),
    ...featureRoutes(hub, services.features, services.heartbeatMs),
    ...(services.settings === undefined ? [] : [...settingsRoutes(hub, services.settings), ...mcpRoutes(createMcpService({ agentDir: services.piAgentDir ?? piAgentDir(process.env), settings: services.settings }))]),
    ...workerRoutes(hub, client, { path: services.binaryPath, version: services.binaryVersion ?? 'unknown' }, { ...(services.profileCatalogUrl === undefined ? {} : { remoteUrl: services.profileCatalogUrl }), ...(services.profileCatalogFetch === undefined ? {} : { fetchImpl: services.profileCatalogFetch }) }),
  ];
}
