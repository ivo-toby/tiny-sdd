import type { ServerResponse } from 'node:http';
import type { DiffScopeName } from '../diff/contract.js';
import { runOfTask, diffOfFeature } from '../diff/feature-diff.js';
import { readLines, MAX_LINES_PER_REQUEST } from '../diff/lines.js';
import { diffOfRun } from '../diff/run-diff.js';
import type { ProjectHub } from '../projects/hub.js';
import { fail, type Result } from '../result.js';
import { isRunId } from '../tinysdd/client.js';
import { availableProject } from './project-routes.js';
import { sendData, sendError, sendFailure } from './respond.js';
import type { Handler, Route } from './router.js';

const DIGITS = /^\d{1,9}$/u;
const BAD_RUN_ID = 'A run id looks like worker-2026-01-01T00-00-00-000Z-0a1b2c3d.';

function scopeOf(query: URLSearchParams, fallback: DiffScopeName): DiffScopeName | null {
  const value = query.get('scope');
  if (value === null) {
    return fallback;
  }
  return value === 'run' || value === 'task' ? value : null;
}

function send<T extends object>(response: ServerResponse, result: Result<T>): void {
  if (result.ok) {
    sendData(response, result.value);
  } else {
    sendFailure(response, result.error);
  }
}

function badScope(response: ServerResponse): void {
  sendError(response, 'INVALID_QUERY', 'scope must be run or task.');
}

function runDiffHandler(hub: ProjectHub): Handler {
  return async ({ response, params, query }) => {
    const runId = params['runId'] ?? '';
    if (!isRunId(runId)) {
      sendError(response, 'INVALID_RUN_ID', BAD_RUN_ID);
      return;
    }
    const scope = scopeOf(query, 'run');
    const project = availableProject(hub, params['id'], response);
    if (scope === null) {
      badScope(response);
    } else if (project !== undefined) {
      send(response, await diffOfRun(project.ref.path, runId, scope));
    }
  };
}

function taskDiffHandler(hub: ProjectHub): Handler {
  return async ({ response, params, query }) => {
    const scope = scopeOf(query, 'task');
    const project = availableProject(hub, params['id'], response);
    if (project === undefined) {
      return;
    }
    const task = project.state.snapshot().tasks.find((item) => item.id === params['taskId']);
    const runId = task === undefined ? null : runOfTask(task);
    if (scope === null) {
      badScope(response);
    } else if (task === undefined) {
      sendError(response, 'TASK_NOT_FOUND', 'The project has no task with that id.');
    } else if (runId === null || !isRunId(runId)) {
      sendError(response, 'RUN_NOT_FOUND', 'This task has no applied or accepted run, so there is no change to show yet.');
    } else {
      send(response, await diffOfRun(project.ref.path, runId, scope));
    }
  };
}

function featureDiffHandler(hub: ProjectHub): Handler {
  return async ({ response, params }) => {
    const project = availableProject(hub, params['id'], response);
    if (project === undefined) {
      return;
    }
    const feature = params['feature'] ?? '';
    const tasks = project.state.snapshot().tasks;
    if (!tasks.some((task) => task.feature === feature)) {
      sendError(response, 'NOT_FOUND', 'The project has no feature with that name.');
      return;
    }
    send(response, await diffOfFeature(project.ref.path, feature, tasks));
  };
}

function number(value: string | null, fallback: number): number | null {
  if (value === null) {
    return fallback;
  }
  return DIGITS.test(value) ? Number(value) : null;
}

function linesHandler(hub: ProjectHub): Handler {
  return async ({ response, params, query }) => {
    const runId = params['runId'] ?? '';
    const path = query.get('path');
    const from = number(query.get('from'), 1);
    const count = number(query.get('count'), MAX_LINES_PER_REQUEST);
    if (!isRunId(runId)) {
      sendError(response, 'INVALID_RUN_ID', BAD_RUN_ID);
      return;
    }
    const project = availableProject(hub, params['id'], response);
    if (path === null || from === null || from < 1 || count === null || count < 1) {
      sendFailure(response, fail('INVALID_QUERY', `path is required; from and count must be whole numbers from 1 (count at most ${String(MAX_LINES_PER_REQUEST)}).`).error);
    } else if (project !== undefined) {
      send(response, await readLines(project.ref.path, { runId, path, from, count }));
    }
  };
}

/** The read-only diff routes: a run, a task (its applied or accepted run), a feature, and lines around a hunk. */
export function diffRoutes(hub: ProjectHub): Route[] {
  return [
    { method: 'GET', pattern: '/api/projects/:id/runs/:runId/diff', access: 'session', handler: runDiffHandler(hub) },
    { method: 'GET', pattern: '/api/projects/:id/runs/:runId/lines', access: 'session', handler: linesHandler(hub) },
    { method: 'GET', pattern: '/api/projects/:id/tasks/:taskId/diff', access: 'session', handler: taskDiffHandler(hub) },
    { method: 'GET', pattern: '/api/projects/:id/features/:feature/diff', access: 'session', handler: featureDiffHandler(hub) },
  ];
}
