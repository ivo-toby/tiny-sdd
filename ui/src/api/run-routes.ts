import type { ServerResponse } from 'node:http';
import type { ProjectHub } from '../projects/hub.js';
import { isRunId, type TinysddClient } from '../tinysdd/client.js';
import { availableProject } from './project-routes.js';
import { HTTP_OK, sendData, sendError, sendFailure } from './respond.js';
import type { Handler } from './router.js';
import { readRunInfo } from './run-info.js';
import { RUN_EVENTS_PAGE, type RunSink, type RunStreams } from './run-stream.js';

const DEFAULT_HEARTBEAT_MS = 15_000;
const RETRY_MS = 2000;
const DIGITS = /^\d+$/;
const BAD_RUN_ID = 'A run id looks like worker-2026-01-01T00-00-00-000Z-0a1b2c3d.';

function frame(name: string, data: object, id?: number): string {
  return `${id === undefined ? '' : `id: ${String(id)}\n`}event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** A count from the query, undefined when absent, null when it is not a whole number. */
function count(value: string | null): number | undefined | null {
  if (value === null) {
    return undefined;
  }
  return DIGITS.test(value) ? Number(value) : null;
}

interface RunTarget {
  readonly path: string;
  readonly runId: string;
}

/** The project's path and a valid run id, or the error is already sent. */
function targetOf(hub: ProjectHub, params: Readonly<Record<string, string>>, response: ServerResponse): RunTarget | undefined {
  const runId = params['runId'] ?? '';
  if (!isRunId(runId)) {
    sendError(response, 'INVALID_RUN_ID', BAD_RUN_ID);
    return undefined;
  }
  const project = availableProject(hub, params['id'], response);
  return project === undefined ? undefined : { path: project.ref.path, runId };
}

export function runInfoHandler(hub: ProjectHub): Handler {
  return async ({ response, params }) => {
    const target = targetOf(hub, params, response);
    if (target === undefined) {
      return;
    }
    const info = await readRunInfo(target.path, target.runId);
    if (info.ok) {
      sendData(response, info.value);
    } else {
      sendFailure(response, info.error);
    }
  };
}

export function runEventsHandler(hub: ProjectHub, client: TinysddClient): Handler {
  return async ({ response, params, query }) => {
    const target = targetOf(hub, params, response);
    if (target === undefined) {
      return;
    }
    const after = count(query.get('after'));
    const limit = count(query.get('limit'));
    if (after === null || limit === null || (limit !== undefined && (limit < 1 || limit > RUN_EVENTS_PAGE))) {
      sendError(response, 'INVALID_QUERY', `after must be a whole number and limit a whole number from 1 to ${String(RUN_EVENTS_PAGE)}.`);
      return;
    }
    const page = await client.workerEvents(target.path, target.runId, { after: after ?? 0, ...(limit === undefined ? {} : { limit }) });
    if (page.ok) {
      sendData(response, page.value);
    } else {
      sendFailure(response, page.error);
    }
  };
}

function resumePoint(header: string | string[] | undefined, query: string | null): number | null {
  const fromQuery = count(query);
  if (fromQuery !== undefined) {
    return fromQuery;
  }
  const raw = (Array.isArray(header) ? header[0] : header) ?? '';
  return DIGITS.test(raw) ? Number(raw) : 0;
}

/** Frames that wait until the response is open, so the catch-up of a subscriber can start before it. */
class Outbox {
  private readonly waiting: string[] = [];
  private open = false;
  private over = false;

  constructor(private readonly response: ServerResponse) {}

  write(text: string, last = false): void {
    if (this.open) {
      this.response.write(text);
    } else {
      this.waiting.push(text);
    }
    if (last) {
      this.over = true;
      if (this.open) {
        this.response.end();
      }
    }
  }

  /** Sends the headers and what waited; ends the response when the last frame was among it. */
  release(): void {
    this.response.writeHead(HTTP_OK, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    this.response.write(`retry: ${String(RETRY_MS)}\n: connected\n\n`);
    this.open = true;
    for (const text of this.waiting.splice(0)) {
      this.response.write(text);
    }
    if (this.over) {
      this.response.end();
    }
  }

  finished(): boolean {
    return this.over;
  }
}

function sinkOf(outbox: Outbox): RunSink {
  return {
    event: (event) => {
      outbox.write(frame('run-event', event, event.index));
    },
    problem: (data) => {
      outbox.write(frame('problem', data));
    },
    complete: (data) => {
      outbox.write(frame('complete', data), true);
    },
    gone: (failure) => {
      outbox.write(frame('gone', { code: failure.code, message: failure.message }), true);
    },
  };
}

export function runStreamHandler(hub: ProjectHub, streams: RunStreams, heartbeatMs: number = DEFAULT_HEARTBEAT_MS): Handler {
  return async ({ request, response, params, query }) => {
    const target = targetOf(hub, params, response);
    if (target === undefined) {
      return;
    }
    const after = resumePoint(request.headers['last-event-id'], query.get('lastEventId'));
    if (after === null) {
      sendError(response, 'INVALID_QUERY', 'lastEventId must be a whole number.');
      return;
    }
    const gone = { closed: false };
    response.once('close', () => {
      gone.closed = true;
    });
    const outbox = new Outbox(response);
    const subscription = await streams.subscribe(target.path, target.runId, after, sinkOf(outbox));
    if (!subscription.ok) {
      sendFailure(response, subscription.error);
      return;
    }
    if (gone.closed) {
      subscription.value.close();
      return;
    }
    outbox.release();
    if (outbox.finished()) {
      return;
    }
    const heartbeat = setInterval(() => {
      // The response may have ended while the connection is still open; a write then would take the daemon down.
      if (!response.writableEnded) {
        response.write(': heartbeat\n\n');
      }
    }, heartbeatMs);
    response.once('close', () => {
      clearInterval(heartbeat);
      subscription.value.close();
    });
  };
}
