import { realpath } from 'node:fs/promises';
import { suggestFiles } from '../projects/file-search.js';
import type { ProjectHub } from '../projects/hub.js';
import { describeError } from '../result.js';
import { availableProject } from './project-routes.js';
import { sendData, sendError, sendFailure } from './respond.js';
import type { Handler, Route } from './router.js';

function filesHandler(hub: ProjectHub): Handler {
  return async ({ response, params, query }) => {
    const project = availableProject(hub, params['id'], response);
    if (project === undefined) {
      return;
    }
    let root: string;
    try {
      root = await realpath(project.ref.path);
    } catch (error) {
      sendError(response, 'FILE_NOT_FOUND', `The project folder cannot be read: ${describeError(error)}`);
      return;
    }
    const result = await suggestFiles(root, query.get('q') ?? '', query.get('task'));
    if (result.ok) {
      sendData(response, result.value);
    } else {
      sendFailure(response, result.error);
    }
  };
}

/** The read-only list of project files behind the review form's suggestions. */
export function fileRoutes(hub: ProjectHub): Route[] {
  return [{ method: 'GET', pattern: '/api/projects/:id/files', access: 'session', handler: filesHandler(hub) }];
}
