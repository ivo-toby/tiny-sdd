import type { ServerResponse } from 'node:http';
import type { ProjectHub } from '../projects/hub.js';
import type { Result } from '../result.js';
import type { TinysddClient } from '../tinysdd/client.js';
import { readOpenCodeModels } from '../projects/opencode-models.js';
import { chooseDefaultWorker, removeWorker, setWorker } from '../workers/ops.js';
import { createWorkerSupport, type WorkerBinary } from '../workers/support.js';
import { profileOptions, workersView, type WorkerDeps } from '../workers/view.js';
import { objectOf } from './action-body.js';
import { availableProject } from './project-routes.js';
import { sendData, sendFailure } from './respond.js';
import type { Handler, RequestContext, Route } from './router.js';
import { parseDefaultWorker, parseModelQuery, parsePathQuery, parseWorkerSet, workerName } from './worker-body.js';

type Available = NonNullable<ReturnType<typeof availableProject>>;
type Action = (deps: WorkerDeps, project: Available, context: RequestContext) => Promise<Result<unknown>> | Result<unknown>;

function reply<T>(response: ServerResponse, result: Result<T>): void {
  if (result.ok) {
    sendData(response, result.value);
  } else {
    sendFailure(response, result.error);
  }
}

function on(hub: ProjectHub, deps: WorkerDeps, action: Action): Handler {
  return async (context) => {
    const project = availableProject(hub, context.params['id'], context.response);
    if (project !== undefined) {
      reply(context.response, await action(deps, project, context));
    }
  };
}

function withBody<T>(parsed: Result<T>, run: (value: T) => Promise<Result<unknown>>): Promise<Result<unknown>> {
  return parsed.ok ? run(parsed.value) : Promise.resolve(parsed);
}

/** The project's workers (#264). Reads need a session; every change also passes the Host and Origin checks, and goes through the CLI, which may refuse it. */
export function workerRoutes(hub: ProjectHub, client: TinysddClient, binary: WorkerBinary): Route[] {
  const deps: WorkerDeps = { client, support: createWorkerSupport({ client, binary }) };
  const base = '/api/projects/:id';
  const route = (method: string, pattern: string, action: Action): Route => ({ method, pattern: `${base}/${pattern}`, access: 'session', handler: on(hub, deps, action) });
  return [
    route('GET', 'workers', (d, project) => workersView(d, project)),
    route('GET', 'workers/profiles', (d, project, { query }) => withBody(parseModelQuery(query), (model) => profileOptions(d, project, model))),
    route('GET', 'workers/opencode-models', (_d, _project, { query }) => withBody(parsePathQuery(query), readOpenCodeModels)),
    route('PUT', 'workers/:name', (d, project, { params, body }) => withBody(workerName(params['name']), (name) => withBody(parseWorkerSet(name, body), (request) => setWorker(d, project, request)))),
    route('POST', 'workers/:name/remove', (d, project, { params, body }) => withBody(objectOf(body, [], true), () => withBody(workerName(params['name']), (name) => removeWorker(d, project, name)))),
    route('POST', 'default-worker', (d, project, { body }) => withBody(parseDefaultWorker(body), (name) => chooseDefaultWorker(d, project, name))),
  ];
}
