import type { ServerResponse } from 'node:http';
import type { ProjectHub } from '../projects/hub.js';
import type { Result } from '../result.js';
import type { SettingsService } from '../settings/service.js';
import { sendData, sendError, sendFailure } from './respond.js';
import type { Handler, Route } from './router.js';

function reply<T>(response: ServerResponse, result: Result<T>): void {
  if (result.ok) {
    sendData(response, result.value);
  } else {
    sendFailure(response, result.error);
  }
}

export function settingsRoutes(hub: ProjectHub, settings: SettingsService): Route[] {
  const projectGet: Handler = ({ response, params }) => {
    const project = params['id'] === undefined ? undefined : hub.get(params['id']);
    if (project === undefined) {
      sendError(response, 'PROJECT_NOT_FOUND', 'No registered project has that id.');
      return;
    }
    sendData(response, settings.project(project));
  };
  const projectPut: Handler = async ({ response, params, body }) => {
    reply(response, await settings.updateProject(params['id'] ?? '', body));
  };
  return [
    { method: 'GET', pattern: '/api/settings', access: 'session', handler: ({ response }) => { reply(response, settings.global()); } },
    { method: 'PUT', pattern: '/api/settings', access: 'session', handler: ({ response, body }) => { reply(response, settings.updateGlobal(body)); } },
    { method: 'GET', pattern: '/api/projects/:id/settings', access: 'session', handler: projectGet },
    { method: 'PUT', pattern: '/api/projects/:id/settings', access: 'session', handler: projectPut },
  ];
}
