import type { AuthService } from '../auth/service.js';
import type { ProjectHub } from '../projects/hub.js';
import { loginHandler, logoutHandler, sessionHandler } from './auth-routes.js';
import { eventsHandler } from './events-route.js';
import { listHandler, snapshotHandler, taskHandler } from './project-routes.js';
import type { Route } from './router.js';

export interface ApiServices {
  readonly auth: AuthService;
  readonly hub: ProjectHub;
  readonly heartbeatMs?: number;
}

export function createRoutes(services: ApiServices): Route[] {
  const { auth, hub } = services;
  return [
    { method: 'POST', pattern: '/api/login', access: 'public', handler: loginHandler(auth) },
    { method: 'POST', pattern: '/api/logout', access: 'public', handler: logoutHandler(auth) },
    { method: 'GET', pattern: '/api/session', access: 'public', handler: sessionHandler(auth) },
    { method: 'GET', pattern: '/api/projects', access: 'session', handler: listHandler(hub) },
    { method: 'GET', pattern: '/api/projects/:id', access: 'session', handler: snapshotHandler(hub) },
    { method: 'GET', pattern: '/api/projects/:id/tasks/:taskId', access: 'session', handler: taskHandler(hub) },
    { method: 'GET', pattern: '/api/projects/:id/events', access: 'session', handler: eventsHandler(hub, services.heartbeatMs) },
  ];
}
