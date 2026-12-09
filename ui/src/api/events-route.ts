import type { ServerResponse } from 'node:http';
import type { ProjectHub } from '../projects/hub.js';
import type { ProjectEvent, Replay } from '../projects/event-log.js';
import { HTTP_OK, sendError } from './respond.js';
import type { Handler } from './router.js';

const DEFAULT_HEARTBEAT_MS = 20_000;
const DIGITS = /^\d+$/;

function frame(id: number, name: string, data: object): string {
  return `id: ${String(id)}\nevent: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
}

function snapshotFrame(event: ProjectEvent): string {
  return frame(event.id, 'snapshot', { id: event.id, parts: event.parts, at: event.at });
}

function replayFrames(replay: Replay): string[] {
  return replay.kind === 'resync' ? [frame(replay.id, 'resync', { id: replay.id })] : replay.events.map(snapshotFrame);
}

function lastEventId(header: string | string[] | undefined, query: string | null): number | undefined {
  const raw = (Array.isArray(header) ? header[0] : header) ?? query ?? '';
  return DIGITS.test(raw) ? Number(raw) : undefined;
}

function openStream(response: ServerResponse): void {
  response.writeHead(HTTP_OK, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  response.write(': connected\n\n');
}

export function eventsHandler(hub: ProjectHub, heartbeatMs: number = DEFAULT_HEARTBEAT_MS): Handler {
  return ({ request, response, params, query }) => {
    const project = params['id'] === undefined ? undefined : hub.get(params['id']);
    if (project?.available !== true) {
      sendError(response, project === undefined ? 'PROJECT_NOT_FOUND' : 'PROJECT_UNAVAILABLE', 'The project has no event stream.');
      return;
    }
    const { events } = project;
    openStream(response);
    const since = lastEventId(request.headers['last-event-id'], query.get('lastEventId'));
    for (const text of since === undefined ? [] : replayFrames(events.replayFrom(since))) {
      response.write(text);
    }
    const unsubscribe = events.subscribe((message) => {
      if (message.kind === 'event') {
        response.write(snapshotFrame(message.event));
      } else {
        response.end();
      }
    });
    const heartbeat = setInterval(() => {
      // The response may have ended while the connection is still open; a write then would take the daemon down.
      if (!response.writableEnded) {
        response.write(': heartbeat\n\n');
      }
    }, heartbeatMs);
    response.once('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  };
}
