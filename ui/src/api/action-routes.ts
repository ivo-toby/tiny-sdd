import type { ProjectHub } from '../projects/hub.js';
import { ok, type Result } from '../result.js';
import type { TinysddClient } from '../tinysdd/client.js';
import type { ActionData } from './contract.js';
import { parseAcceptFeature, parseApply, parseApprove, parseGo, parseOk, parseReview, parseSendBack, parseStart, parseStop, parseVerify } from './action-body.js';
import { go, okAction, sendBack, serialized, type CombinedContext } from './combined-actions.js';
import { availableProject } from './project-routes.js';
import { sendData, sendFailure } from './respond.js';
import type { Handler, Route } from './router.js';

type Execute<R> = (path: string, request: R, project: Available) => Promise<Result<ActionData>>;
type Available = NonNullable<ReturnType<typeof availableProject>>;

/**
 * One state-changing action: the route has a session and passed the Origin, content-type and size guards before
 * it gets here. The request is checked, then the CLI runs the command and decides; a refusal goes to the page as it
 * was printed. Afterwards the snapshot is read again so the event stream announces the change at once.
 */
function actionHandler<R>(hub: ProjectHub, parse: (params: Readonly<Record<string, string>>, body: unknown) => Result<R>, execute: Execute<R>): Handler {
  return async ({ response, params, body }) => {
    const project = availableProject(hub, params['id'], response);
    if (project === undefined) {
      return;
    }
    const request = parse(params, body);
    if (!request.ok) {
      sendFailure(response, request.error);
      return;
    }
    const done = await execute(project.ref.path, request.value, project);
    if (done.ok) {
      await project.state.refresh();
      sendData(response, done.value);
    } else {
      sendFailure(response, done.error);
    }
  };
}

const BASE = '/api/projects/:id';

export function actionRoutes(hub: ProjectHub, client: TinysddClient, now: () => Date = () => new Date()): Route[] {
  const oneAtATime = serialized();
  const context = (project: Available): CombinedContext => ({ client, state: project.state, projectPath: project.ref.path, now });
  /** The combined buttons: one request at a time per task, so a repeat sees what the first did. */
  const combined = <R extends { readonly taskId: string }>(parse: (params: Readonly<Record<string, string>>, body: unknown) => Result<R>, run: (c: CombinedContext, request: R) => Promise<Result<ActionData>>): Handler =>
    actionHandler(hub, parse, (path, request, project) => oneAtATime(`${path}|${request.taskId}`, () => run(context(project), request)));
  const post = (pattern: string, handler: Handler): Route => ({ method: 'POST', pattern: `${BASE}/${pattern}`, access: 'session', handler });
  return [
    post('tasks/:taskId/approve', actionHandler(hub, parseApprove, (path, request) => client.approveTask(path, request))),
    post('tasks/:taskId/go', combined(parseGo, go)),
    post('tasks/:taskId/ok', combined(parseOk, okAction)),
    post('tasks/:taskId/send-back', combined(parseSendBack, sendBack)),
    post('tasks/:taskId/start', actionHandler(hub, parseStart, (path, request) => client.startWorker(path, request))),
    post('tasks/:taskId/apply', actionHandler(hub, parseApply, (path, request) => client.applyRun(path, request))),
    // A failing check is a recorded result, so the route answers ok; the page reads the verdict from the snapshot.
    post('tasks/:taskId/verify', actionHandler(hub, parseVerify, async (path, request) => {
      const done = await client.verifyRun(path, request);
      return done.ok ? ok({ action: 'verify', taskId: request.taskId, launchId: null, warnings: [] }) : done;
    })),
    post('tasks/:taskId/review', actionHandler(hub, parseReview, (path, request) => client.reviewTask(path, request))),
    post('launches/:launchId/stop', actionHandler(hub, parseStop, (path, request) => client.stopLaunch(path, request))),
    post('features/:feature/accept', actionHandler(hub, parseAcceptFeature, (path, request) => client.acceptFeature(path, request))),
  ];
}
