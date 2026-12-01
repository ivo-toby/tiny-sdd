import type { ServerResponse } from 'node:http';
import type { HubProject, ProjectHub } from '../projects/hub.js';
import type { Task } from '../tinysdd/types.js';
import { readTaskFile, type TaskFile } from './task-files.js';
import { sendData, sendError, sendFailure } from './respond.js';
import type { Handler } from './router.js';

type Available = Extract<HubProject, { available: true }>;

type FileView = TaskFile | { readonly path: string; readonly error: { readonly code: string; readonly message: string } };

function countByStatus(tasks: readonly Task[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const task of tasks) {
    counts[task.status] = (counts[task.status] ?? 0) + 1;
  }
  return counts;
}

function describeProject(project: HubProject): object {
  const { id, name, path } = project.ref;
  if (!project.available) {
    return { id, name, path, available: false, reason: { code: project.reason.code, message: project.reason.message }, counts: {}, refreshedAt: null };
  }
  const snapshot = project.state.snapshot();
  return { id, name, path, available: true, counts: countByStatus(snapshot.tasks), refreshedAt: snapshot.refreshedAt };
}

/** The project when it exists and is readable; otherwise the error is already sent. */
function availableProject(hub: ProjectHub, id: string | undefined, response: ServerResponse): Available | undefined {
  const project = id === undefined ? undefined : hub.get(id);
  if (project === undefined) {
    sendError(response, 'PROJECT_NOT_FOUND', 'No registered project has that id.');
    return undefined;
  }
  if (!project.available) {
    sendError(response, 'PROJECT_UNAVAILABLE', `${project.ref.name} is unavailable: ${project.reason.message}`);
    return undefined;
  }
  return project;
}

export function listHandler(hub: ProjectHub): Handler {
  return ({ response }) => {
    sendData(response, { projects: hub.list().map(describeProject) });
  };
}

export function snapshotHandler(hub: ProjectHub): Handler {
  return ({ response, params }) => {
    const project = availableProject(hub, params['id'], response);
    if (project !== undefined) {
      const { id, name, path } = project.ref;
      sendData(response, { id, name, path, ...project.state.snapshot(), eventId: project.events.latestId() });
    }
  };
}

function namedFile(task: Task, key: string): string | undefined {
  const value = key === 'brief' ? task.brief : task.raw[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

async function viewOf(projectPath: string, named: string | undefined): Promise<FileView | undefined | 'outside'> {
  if (named === undefined) {
    return undefined;
  }
  const read = await readTaskFile(projectPath, named);
  if (read.ok) {
    return read.value;
  }
  return read.error.code === 'FILE_OUTSIDE_PROJECT' ? 'outside' : { path: named, error: { code: read.error.code, message: read.error.message } };
}

export function taskHandler(hub: ProjectHub): Handler {
  return async ({ response, params }) => {
    const project = availableProject(hub, params['id'], response);
    if (project === undefined) {
      return;
    }
    const task = project.state.snapshot().tasks.find((item) => item.id === params['taskId']);
    if (task === undefined) {
      sendError(response, 'TASK_NOT_FOUND', 'The project has no task with that id.');
      return;
    }
    const keys = ['brief', 'context', 'checks'] as const;
    const views = await Promise.all(keys.map((key) => viewOf(project.ref.path, namedFile(task, key))));
    if (views.includes('outside')) {
      sendFailure(response, { code: 'FILE_OUTSIDE_PROJECT', message: 'A file this task names is not a regular file inside the project.' });
      return;
    }
    sendData(response, { task, files: Object.fromEntries(keys.map((key, index) => [key, views[index] ?? null])) });
  };
}
