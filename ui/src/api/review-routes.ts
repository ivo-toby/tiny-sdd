import type { ServerResponse } from 'node:http';
import type { ProjectHub } from '../projects/hub.js';
import type { ReviewEngine } from '../review/engine.js';
import type { ReviewRun, ReviewStream } from '../review/reviewer.js';
import { fail, ok, type Result } from '../result.js';
import { isRunId } from '../tinysdd/client.js';
import { objectOf } from './action-body.js';
import type { ReviewReportError, ReviewReportText, TaskReviewData } from './review-contract.js';
import { availableProject } from './project-routes.js';
import { HTTP_OK, sendData, sendError, sendFailure } from './respond.js';
import type { Handler, Route } from './router.js';
import { MAX_TASK_FILE_BYTES, readProjectFile } from './task-files.js';

const BASE = '/api/projects/:id/tasks/:taskId/review-loop';
const DEFAULT_HEARTBEAT_MS = 20_000;
const DIGITS = /^\d+$/u;

function reply<T>(response: ServerResponse, result: Result<T>): void {
  if (result.ok) {
    sendData(response, result.value);
  } else {
    sendFailure(response, result.error);
  }
}

async function reportOf(projectPath: string, path: string): Promise<ReviewReportText | ReviewReportError> {
  const read = await readProjectFile(projectPath, path, MAX_TASK_FILE_BYTES, 'docs/reviews');
  return read.ok ? { path, text: read.value.text, truncated: read.value.truncated } : { path, error: { code: read.error.code, message: read.error.message } };
}

function parseStart(raw: unknown): Result<string> {
  const body = objectOf(raw, ['runId']);
  if (!body.ok) {
    return body;
  }
  const runId = body.value['runId'];
  return typeof runId !== 'string' || !isRunId(runId) ? fail('INVALID_BODY', 'Send "runId": the id of a finished run of this task.') : ok(runId);
}

function readHandler(hub: ProjectHub, review: ReviewEngine): Handler {
  return async ({ response, params }) => {
    const project = availableProject(hub, params['id'], response);
    const taskId = params['taskId'] ?? '';
    if (project === undefined) {
      return;
    }
    const snapshot = review.snapshotData(project.ref.id);
    const loop = review.loopOf(project.ref.id, taskId);
    if (snapshot === undefined) {
      sendError(response, 'PROJECT_NOT_FOUND', 'No registered project has that id.');
      return;
    }
    const paths = (loop?.rounds ?? []).flatMap((round) => (round.reportPath === null ? [] : [[String(round.n), round.reportPath] as const]));
    const reports = Object.fromEntries(await Promise.all(paths.map(async ([n, path]) => [n, await reportOf(project.ref.path, path)] as const)));
    const data: TaskReviewData = { settings: snapshot.settings, loop, reports };
    sendData(response, data);
  };
}

export function frameText(message: ReviewStream): string {
  return message.kind === 'frame' ? `id: ${String(message.frame.seq)}\nevent: conversation\ndata: ${JSON.stringify(message.frame)}\n\n` : 'event: closed\ndata: {"reason":"finished"}\n\n';
}

export function afterOf(header: string | string[] | undefined, query: string | null): number | undefined {
  const raw = (Array.isArray(header) ? header[0] : header) ?? query ?? '';
  return DIGITS.test(raw) ? Number(raw) : undefined;
}

/** A run whose transcript can be followed. */
export interface Followable {
  readonly run: Pick<ReviewRun, 'transcript' | 'listeners'>;
}

export function follow(response: ServerResponse, live: Followable, after: number | undefined, heartbeatMs: number): void {
  const replay = live.run.transcript.replay(after);
  response.write(replay.kind === 'resync' ? 'event: resync\ndata: {}\n\n' : replay.frames.map((frame) => frameText({ kind: 'frame', frame })).join(''));
  const listener = (message: ReviewStream): void => {
    if (response.writableEnded) {
      return;
    }
    response.write(frameText(message));
    if (message.kind === 'closed') {
      response.end();
    }
  };
  live.run.listeners.add(listener);
  const heartbeat = setInterval(() => {
    // The response may have ended while the connection is still open; a write then would take the daemon down.
    if (!response.writableEnded) {
      response.write(': heartbeat\n\n');
    }
  }, heartbeatMs);
  response.once('close', () => {
    clearInterval(heartbeat);
    live.run.listeners.delete(listener);
  });
}

function streamHandler(hub: ProjectHub, review: ReviewEngine, heartbeatMs: number): Handler {
  return ({ request, response, params, query }) => {
    const project = availableProject(hub, params['id'], response);
    if (project === undefined) {
      return;
    }
    const round = DIGITS.test(params['n'] ?? '') ? Number(params['n']) : -1;
    const live = review.liveRun(project.ref.id, params['taskId'] ?? '');
    response.writeHead(HTTP_OK, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    response.write(': connected\n\n');
    if (live?.round === round) {
      follow(response, live, afterOf(request.headers['last-event-id'], query.get('after')), heartbeatMs);
    } else {
      response.end(frameText({ kind: 'closed' }));
    }
  };
}

export function reviewRoutes(hub: ProjectHub, review: ReviewEngine, heartbeatMs: number = DEFAULT_HEARTBEAT_MS): Route[] {
  return [
    { method: 'GET', pattern: BASE, access: 'session', handler: readHandler(hub, review) },
    { method: 'GET', pattern: `${BASE}/rounds/:n/stream`, access: 'session', handler: streamHandler(hub, review, heartbeatMs) },
    {
      method: 'POST',
      pattern: `${BASE}/stop`,
      access: 'session',
      handler: async ({ response, params, body }) => {
        const project = availableProject(hub, params['id'], response);
        const parsed = objectOf(body, [], true);
        if (project !== undefined) {
          reply(response, parsed.ok ? await review.stop(project.ref.id, params['taskId'] ?? '') : parsed);
        }
      },
    },
    {
      method: 'POST',
      pattern: `${BASE}/start`,
      access: 'session',
      handler: async ({ response, params, body }) => {
        const project = availableProject(hub, params['id'], response);
        const runId = parseStart(body);
        if (project !== undefined) {
          const started = runId.ok ? await review.startManual(project.ref.id, params['taskId'] ?? '', runId.value) : runId;
          reply(response, started.ok ? ok({ loop: started.value }) : started);
        }
      },
    },
  ];
}
