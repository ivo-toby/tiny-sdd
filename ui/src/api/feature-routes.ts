import type { ServerResponse } from 'node:http';
import type { ProjectHub } from '../projects/hub.js';
import type { FeatureEngine } from '../features/engine.js';
import { approve, createFeature, register, skipDesign } from '../features/action-ops.js';
import { anotherRound, decideFinding, startRun, stopRun, type Target } from '../features/run-ops.js';
import { documentView, featureDetail, listFeatures, parseDoc } from '../features/queries.js';
import { answerInterview, createFromFile, discardInterview, enoughInterview, retryInterview, startInterview } from '../features/interview-ops.js';
import { addComment, rejectProposal, replyThread, resolveThread, takeProposal, type ThreadTarget } from '../features/thread-ops.js';
import type { DocName } from './feature-contract.js';
import { type Result } from '../result.js';
import { objectOf } from './action-body.js';
import { parseApprove, parseComment, parseCreate, parseDecision, parseFromFile, parseInterviewAnswer, parseReply, parseRunBody, parseSentence, parseSkip } from './feature-body.js';
import { availableProject } from './project-routes.js';
import { HTTP_OK, sendData, sendFailure } from './respond.js';
import { afterOf, frameText, follow } from './review-routes.js';
import type { Handler, Route } from './router.js';

const BASE = '/api/projects/:id/features';
const ONE = `${BASE}/:feature`;
const INTERVIEWS = '/api/projects/:id/interviews';
const DOC = `${ONE}/documents/:doc`;
const DEFAULT_HEARTBEAT_MS = 20_000;
const DIGITS = /^\d+$/u;

function reply<T>(response: ServerResponse, result: Result<T>): void {
  if (result.ok) {
    sendData(response, result.value);
  } else {
    sendFailure(response, result.error);
  }
}

interface Scope {
  readonly projectId: string;
  readonly featureId: string;
  readonly params: Readonly<Record<string, string>>;
}

type Action = (engine: FeatureEngine, scope: Scope, body: unknown) => Promise<Result<unknown>> | Result<unknown>;

/** A route on a registered, readable project; the action runs once the project is known. */
function on(hub: ProjectHub, engine: FeatureEngine, action: Action): Handler {
  return async ({ response, params, body }) => {
    const project = availableProject(hub, params['id'], response);
    if (project !== undefined) {
      reply(response, await action(engine, { projectId: project.ref.id, featureId: params['feature'] ?? '', params }, body));
    }
  };
}

function withDoc<T>(scope: Scope, make: (doc: DocName) => Promise<Result<T>>): Promise<Result<T>> {
  const doc = parseDoc(scope.params['doc'] ?? '');
  return doc.ok ? make(doc.value) : Promise.resolve(doc);
}

function streamHandler(hub: ProjectHub, engine: FeatureEngine, heartbeatMs: number): Handler {
  return ({ request, response, params, query }) => {
    const project = availableProject(hub, params['id'], response);
    const doc = parseDoc(params['doc'] ?? '');
    if (project === undefined) {
      return;
    }
    const round = DIGITS.test(params['n'] ?? '') ? Number(params['n']) : -1;
    const live = doc.ok ? engine.liveRun(project.ref.id, params['feature'] ?? '', doc.value) : undefined;
    response.writeHead(HTTP_OK, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    response.write(': connected\n\n');
    if (live?.round === round) {
      follow(response, live, afterOf(request.headers['last-event-id'], query.get('after')), heartbeatMs);
    } else {
      response.end(frameText({ kind: 'closed' }));
    }
  };
}

function documentActions(hub: ProjectHub, engine: FeatureEngine): Route[] {
  const post = (suffix: string, action: Action): Route => ({ method: 'POST', pattern: `${DOC}${suffix}`, access: 'session', handler: on(hub, engine, action) });
  const target = (scope: Scope, doc: DocName): Target => ({ projectId: scope.projectId, featureId: scope.featureId, doc });
  return [
    post('/start', (e, scope, body) => withDoc(scope, async (doc) => { const parsed = parseRunBody(body); return parsed.ok ? startRun(e, target(scope, doc), parsed.value) : parsed; })),
    post('/rounds', (e, scope, body) => withDoc(scope, async (doc) => { const parsed = parseRunBody(body); return parsed.ok ? anotherRound(e, target(scope, doc), parsed.value) : parsed; })),
    post('/stop', (e, scope, body) => withDoc(scope, async (doc) => { const parsed = objectOf(body, [], true); return parsed.ok ? stopRun(e, target(scope, doc)) : parsed; })),
    post('/approve', (e, scope, body) => withDoc(scope, async (doc) => { const parsed = parseApprove(body); return parsed.ok ? approve(e, { ...target(scope, doc), ...parsed.value }) : parsed; })),
    post('/findings/:findingId', (e, scope, body) => withDoc(scope, async (doc) => { const parsed = parseDecision(body); return parsed.ok ? decideFinding(e, target(scope, doc), { findingId: scope.params['findingId'] ?? '', decision: parsed.value.decision, reopen: parsed.value.reopen }) : parsed; })),
  ];
}

function threadActions(hub: ProjectHub, engine: FeatureEngine): Route[] {
  const post = (suffix: string, action: Action): Route => ({ method: 'POST', pattern: `${DOC}/threads${suffix}`, access: 'session', handler: on(hub, engine, action) });
  const thread = (scope: Scope, doc: DocName): ThreadTarget => ({ projectId: scope.projectId, featureId: scope.featureId, doc, threadId: scope.params['thread'] ?? '' });
  return [
    post('', (e, scope, body) => withDoc(scope, async (doc) => { const parsed = parseComment(body); return parsed.ok ? addComment(e, { projectId: scope.projectId, featureId: scope.featureId, doc, ...parsed.value }) : parsed; })),
    post('/:thread/replies', (e, scope, body) => withDoc(scope, async (doc) => { const parsed = parseReply(body); return parsed.ok ? replyThread(e, thread(scope, doc), parsed.value) : parsed; })),
    post('/:thread/resolve', (e, scope, body) => withDoc(scope, async (doc) => { const parsed = objectOf(body, [], true); return parsed.ok ? resolveThread(e, thread(scope, doc)) : parsed; })),
    post('/:thread/proposals/:proposal/take', (e, scope, body) => withDoc(scope, async (doc) => { const parsed = objectOf(body, [], true); return parsed.ok ? takeProposal(e, { ...thread(scope, doc), proposalId: scope.params['proposal'] ?? '' }) : parsed; })),
    post('/:thread/proposals/:proposal/reject', (e, scope, body) => withDoc(scope, async (doc) => { const parsed = objectOf(body, [], true); return parsed.ok ? rejectProposal(e, { ...thread(scope, doc), proposalId: scope.params['proposal'] ?? '' }) : parsed; })),
  ];
}

function interviewActions(hub: ProjectHub, engine: FeatureEngine): Route[] {
  const post = (pattern: string, action: Action): Route => ({ method: 'POST', pattern, access: 'session', handler: on(hub, engine, action) });
  const interview = (scope: Scope): { readonly projectId: string; readonly interviewId: string } => ({ projectId: scope.projectId, interviewId: scope.params['interview'] ?? '' });
  const empty = (body: unknown): Result<unknown> => objectOf(body, [], true);
  return [
    post(INTERVIEWS, (e, scope, body) => { const parsed = parseSentence(body); return parsed.ok ? startInterview(e, { projectId: scope.projectId, sentence: parsed.value.sentence }) : parsed; }),
    post(`${INTERVIEWS}/:interview/answer`, (e, scope, body) => { const parsed = parseInterviewAnswer(body); return parsed.ok ? answerInterview(e, interview(scope), parsed.value) : parsed; }),
    post(`${INTERVIEWS}/:interview/enough`, (e, scope, body) => { const parsed = empty(body); return parsed.ok ? enoughInterview(e, interview(scope)) : parsed; }),
    post(`${INTERVIEWS}/:interview/retry`, (e, scope, body) => { const parsed = empty(body); return parsed.ok ? retryInterview(e, interview(scope)) : parsed; }),
    post(`${INTERVIEWS}/:interview/discard`, (e, scope, body) => { const parsed = empty(body); return parsed.ok ? discardInterview(e, interview(scope)) : parsed; }),
    post(`${BASE}/from-file`, (e, scope, body) => { const parsed = parseFromFile(body); return parsed.ok ? createFromFile(e, { projectId: scope.projectId, ...parsed.value }) : parsed; }),
  ];
}

/** The document loop's routes (#257). All need a session; every POST also passes the Host and Origin checks of the server. */
export function featureRoutes(hub: ProjectHub, engine: FeatureEngine, heartbeatMs: number = DEFAULT_HEARTBEAT_MS): Route[] {
  const get = (pattern: string, action: Action): Route => ({ method: 'GET', pattern, access: 'session', handler: on(hub, engine, action) });
  const post = (pattern: string, action: Action): Route => ({ method: 'POST', pattern, access: 'session', handler: on(hub, engine, action) });
  return [
    get(BASE, (e, scope) => listFeatures(e, scope.projectId)),
    post(BASE, (e, scope, body) => { const parsed = parseCreate(body); return parsed.ok ? createFeature(e, { projectId: scope.projectId, ...parsed.value }) : parsed; }),
    get(ONE, (e, scope) => featureDetail(e, scope.projectId, scope.featureId)),
    get(DOC, (e, scope) => documentView(e, scope.projectId, scope.featureId, scope.params['doc'] ?? '')),
    { method: 'GET', pattern: `${DOC}/rounds/:n/stream`, access: 'session', handler: streamHandler(hub, engine, heartbeatMs) },
    post(`${ONE}/skip-design`, (e, scope, body) => { const parsed = parseSkip(body); return parsed.ok ? skipDesign(e, { projectId: scope.projectId, featureId: scope.featureId, ...parsed.value }) : parsed; }),
    post(`${ONE}/register`, (e, scope, body) => { const parsed = objectOf(body, [], true); return parsed.ok ? register(e, { projectId: scope.projectId, featureId: scope.featureId }) : parsed; }),
    ...interviewActions(hub, engine),
    ...documentActions(hub, engine),
    ...threadActions(hub, engine),
  ];
}

