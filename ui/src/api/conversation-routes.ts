import type { ServerResponse } from 'node:http';
import type { ConversationCreateData, ConversationDeleteData, ConversationListData } from './conversation-contract.js';
import { isConversationStep } from '../conversations/index-store.js';
import { isFeatureId } from '../features/core.js';
import type { ConversationLink, ConversationManager, ProjectInfo } from '../conversations/manager.js';
import type { StreamMessage } from '../conversations/live-conversation.js';
import { MAX_MESSAGE_CHARS, MAX_TITLE_CHARS } from '../conversations/limits.js';
import type { ProjectHub } from '../projects/hub.js';
import { fail, isRecord, ok, type Result } from '../result.js';
import { availableProject } from './project-routes.js';
import { HTTP_OK, sendData, sendFailure } from './respond.js';
import type { Handler, Route } from './router.js';

const DEFAULT_HEARTBEAT_MS = 20_000;
const DIGITS = /^\d+$/u;
const BASE = '/api/projects/:id/conversations';
const ONE = `${BASE}/:cid`;

function reply<T>(response: ServerResponse, result: Result<T>): void {
  if (result.ok) {
    sendData(response, result.value);
  } else {
    sendFailure(response, result.error);
  }
}

/** The project when it is readable (otherwise the error is already sent), in the shape the manager takes. */
function projectOf(hub: ProjectHub, id: string | undefined, response: ServerResponse): ProjectInfo | undefined {
  const project = availableProject(hub, id, response);
  if (project === undefined) {
    return undefined;
  }
  const { ref } = project;
  return ref.controller === undefined ? { id: ref.id, path: ref.path } : { id: ref.id, path: ref.path, controller: ref.controller };
}

interface CreateBody {
  readonly title: string | undefined;
  readonly link: ConversationLink | undefined;
}

const BAD_CREATE = `Send {"title": "<at most ${String(MAX_TITLE_CHARS)} characters>", "feature": "<change id>", "step": "<idea|brief|design|slices|build|accepted>"}, every key optional; "feature" and "step" go together.`;

function parseLink(body: Record<string, unknown>): Result<ConversationLink | undefined> {
  const { feature, step } = body;
  if (feature === undefined && step === undefined) {
    return ok(undefined);
  }
  return typeof feature === 'string' && isFeatureId(feature) && isConversationStep(step) ? ok({ feature, step }) : fail('INVALID_BODY', BAD_CREATE);
}

function parseCreate(body: unknown): Result<CreateBody> {
  if (body === undefined) {
    return ok({ title: undefined, link: undefined });
  }
  if (!isRecord(body)) {
    return fail('INVALID_BODY', BAD_CREATE);
  }
  const { title } = body;
  const link = parseLink(body);
  if (!link.ok) {
    return link;
  }
  if (title !== undefined && (typeof title !== 'string' || title.length > MAX_TITLE_CHARS)) {
    return fail('INVALID_BODY', BAD_CREATE);
  }
  return ok({ title, link: link.value });
}

function parseText(body: unknown): Result<string> {
  const text = isRecord(body) ? body['text'] : undefined;
  const valid = typeof text === 'string' && text.trim() !== '' && text.length <= MAX_MESSAGE_CHARS;
  return valid ? ok(text) : fail('INVALID_BODY', `Send {"text": "<a message of at most ${String(MAX_MESSAGE_CHARS)} characters>"}.`);
}

/** A handler that needs the project and the conversation id from the path. */
function withConversation(hub: ProjectHub, run: (project: ProjectInfo, id: string, context: Parameters<Handler>[0]) => void | Promise<void>): Handler {
  return async (context) => {
    const project = projectOf(hub, context.params['id'], context.response);
    if (project !== undefined) {
      await run(project, context.params['cid'] ?? '', context);
    }
  };
}

function frameText(message: StreamMessage): string {
  switch (message.kind) {
    case 'frame':
      return `id: ${String(message.frame.seq)}\nevent: conversation\ndata: ${JSON.stringify(message.frame)}\n\n`;
    case 'resync':
      return 'event: resync\ndata: {}\n\n';
    case 'closed':
      return `event: closed\ndata: ${JSON.stringify({ reason: message.reason })}\n\n`;
  }
}

function afterOf(header: string | string[] | undefined, query: string | null): number | undefined {
  const raw = (Array.isArray(header) ? header[0] : header) ?? query ?? '';
  return DIGITS.test(raw) ? Number(raw) : undefined;
}

function streamHandler(hub: ProjectHub, manager: ConversationManager, heartbeatMs: number): Handler {
  return withConversation(hub, (project, id, { request, response, query }) => {
    const after = afterOf(request.headers['last-event-id'], query.get('after'));
    let heartbeat: NodeJS.Timeout | undefined;
    const following = manager.follow(project, id, after, (message) => {
      response.write(frameText(message));
      if (message.kind === 'closed') {
        response.end();
      }
    });
    if (!following.ok) {
      sendFailure(response, following.error);
      return;
    }
    response.writeHead(HTTP_OK, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    response.write(': connected\n\n');
    const { replay } = following.value;
    response.write(replay.kind === 'resync' ? frameText({ kind: 'resync' }) : replay.frames.map((frame) => frameText({ kind: 'frame', frame })).join(''));
    heartbeat = setInterval(() => {
      // The response may have ended while the connection is still open; a write then would take the daemon down.
      if (!response.writableEnded) {
        response.write(': heartbeat\n\n');
      }
    }, heartbeatMs);
    response.once('close', () => {
      clearInterval(heartbeat);
      heartbeat = undefined;
      following.value.unsubscribe();
    });
  });
}

function listRoute(hub: ProjectHub, manager: ConversationManager): Route {
  return {
    method: 'GET',
    pattern: BASE,
    access: 'session',
    handler: ({ response, params }) => {
      const project = projectOf(hub, params['id'], response);
      if (project !== undefined) {
        const listed = manager.list(project);
        reply(response, listed.ok ? ok<ConversationListData>({ conversations: listed.value }) : listed);
      }
    },
  };
}

function createRoute(hub: ProjectHub, manager: ConversationManager): Route {
  return {
    method: 'POST',
    pattern: BASE,
    access: 'session',
    handler: ({ response, params, body }) => {
      const project = projectOf(hub, params['id'], response);
      const parsed = parseCreate(body);
      if (project !== undefined) {
        const created = parsed.ok ? manager.create(project, parsed.value.title, parsed.value.link) : parsed;
        reply(response, created.ok ? ok<ConversationCreateData>({ conversation: created.value }) : created);
      }
    },
  };
}

function deleteRoute(hub: ProjectHub, manager: ConversationManager): Route {
  return {
    method: 'DELETE',
    pattern: ONE,
    access: 'session',
    handler: withConversation(hub, async (project, id, { response }) => {
      const removed = await manager.remove(project, id);
      reply(response, removed.ok ? ok<ConversationDeleteData>({ deleted: true }) : removed);
    }),
  };
}

function actionRoutes(hub: ProjectHub, manager: ConversationManager): Route[] {
  return [
    {
      method: 'POST',
      pattern: `${ONE}/messages`,
      access: 'session',
      handler: withConversation(hub, async (project, id, { response, body }) => {
        const text = parseText(body);
        reply(response, text.ok ? await manager.send(project, id, text.value) : text);
      }),
    },
    {
      method: 'POST',
      pattern: `${ONE}/abort`,
      access: 'session',
      handler: withConversation(hub, async (project, id, { response }) => {
        reply(response, await manager.abort(project, id));
      }),
    },
  ];
}

export function conversationRoutes(hub: ProjectHub, manager: ConversationManager, heartbeatMs: number = DEFAULT_HEARTBEAT_MS): Route[] {
  const open: Handler = withConversation(hub, async (project, id, { response }) => {
    reply(response, await manager.open(project, id));
  });
  return [
    listRoute(hub, manager),
    createRoute(hub, manager),
    { method: 'GET', pattern: ONE, access: 'session', handler: open },
    ...actionRoutes(hub, manager),
    deleteRoute(hub, manager),
    { method: 'GET', pattern: `${ONE}/stream`, access: 'session', handler: streamHandler(hub, manager, heartbeatMs) },
  ];
}
