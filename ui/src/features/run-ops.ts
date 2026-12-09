import { usageOf } from './usage-views.js';
import type { Allowed, DocName, FeatureLoopData, FeatureStopData } from '../api/feature-contract.js';
import type { LoopProject } from '../review/ports.js';
import { atOrAbove, type Finding } from '../review/findings.js';
import { fail, ok, type Err, type ErrorCode, type Failure, type Result } from '../result.js';
import type { Core, Prepared } from './core.js';
import { noProject } from './core.js';
import { isActive, judgedFindings, judgedRound, lastRound, loopView, newRound, smallOpenOf, usedRounds } from './model.js';
import { modelName, resolveFeatureSettings } from './settings.js';
import { endLoop, featureKey, type Ctx } from './step-kit.js';
import type { StoredDocLoop, StoredRound } from './store.js';
import { actionsOf } from './views.js';

export interface Target {
  readonly projectId: string;
  readonly featureId: string;
  readonly doc: DocName;
}

export interface RunRequest {
  readonly instruction?: string | null | undefined;
  readonly note?: string | null | undefined;
  readonly reviewOnly?: boolean | undefined;
  readonly reopen?: boolean | undefined;
}

const FEATURE_CODES: readonly ErrorCode[] = ['FEATURE_BUSY', 'FEATURE_WAITING', 'FEATURE_DOC_LOCKED', 'FEATURE_NO_LOOP', 'FEATURE_NOT_RUNNING', 'FEATURE_NOT_POSSIBLE'];

/** The refusal an `Allowed` stands for: the setting problem keeps its own code, the rest is a code of the document loop. */
export function refusalOf(allowed: Allowed, problem: Failure | null): Err | undefined {
  if (allowed.ok) {
    return undefined;
  }
  const own = problem?.code === allowed.code ? problem.code : undefined;
  return fail(own ?? FEATURE_CODES.find((code) => code === allowed.code) ?? 'FEATURE_NOT_POSSIBLE', allowed.message);
}

export function problemAllowed(problem: Failure | null): Allowed {
  return problem === null ? { ok: true } : { ok: false, code: problem.code, message: problem.message };
}

export function liveOf(core: Core, prepared: Prepared, loop: StoredDocLoop): { readonly round: number; readonly phase: 'writer' | 'reviewer' } | undefined {
  return core.runOf(prepared.key, loop.doc) === undefined ? undefined : { round: lastRound(loop).n, phase: loop.state === 'writing' ? 'writer' : 'reviewer' };
}

function trimmed(value: string | null | undefined): string | null {
  const text = value?.trim() ?? '';
  return text === '' ? null : text;
}

interface Seed {
  readonly round: StoredRound;
  readonly threshold: StoredDocLoop['threshold'];
  readonly maxRounds: number;
}

/** The next round of a run, with the models and limits as the settings say now. */
function seed(core: Core, prepared: Prepared, target: Target, reviewOnly: boolean): Result<Seed> {
  const settings = resolveFeatureSettings(core.deps, prepared.project);
  if (settings.problem !== null) {
    return fail(settings.problem.code, settings.problem.message);
  }
  if (!settings.controller.ok || !settings.reviewer.ok) {
    return fail('CONTROLLER_NOT_CONFIGURED', 'The writer or the reviewer is not configured.');
  }
  const doc = prepared.status.documents[target.doc];
  if (reviewOnly && doc.files.length === 0) {
    return fail('FEATURE_NOT_POSSIBLE', `The ${target.doc} has no file yet, so there is nothing to review. Start the writer instead.`);
  }
  const now = core.deps.now().toISOString();
  const previous = core.record(target.projectId, target.featureId).docs[target.doc];
  const round = newRound((previous === undefined ? 0 : lastRound(previous).n) + 1, now, modelName(settings.controller.value), modelName(settings.reviewer.value));
  const writer = reviewOnly ? { ...round.writer, state: 'skipped' as const, finishedAt: now, digestBefore: doc.digest, digestAfter: doc.digest } : round.writer;
  return ok({ round: { ...round, writer }, threshold: settings.review.threshold, maxRounds: settings.review.maxRounds });
}

interface Gate {
  readonly prepared: Prepared;
  readonly previous: StoredDocLoop | undefined;
}

/** The project, the feature, and the loop's own rule for this step: the same `Allowed` the document view shows. */
async function gate(core: Core, target: Target, step: 'start' | 'round', reopen: boolean | undefined): Promise<Result<Gate>> {
  const prepared = await core.prepare(target.projectId, target.featureId);
  if (!prepared.ok) {
    return prepared;
  }
  const previous = core.record(target.projectId, target.featureId).docs[target.doc];
  const { problem } = resolveFeatureSettings(core.deps, prepared.value.project);
  const actions = actionsOf({ status: prepared.value.status, doc: target.doc, loop: previous, problem: problemAllowed(problem), reopen: reopen === true });
  const refusal = refusalOf(actions[step], problem);
  return refusal ?? ok({ prepared: prepared.value, previous });
}

/** Puts a loop into the feature record, saves it and wakes the pass that drives it. */
function putLoop(core: Core, prepared: Prepared, target: Target, loop: StoredDocLoop): StoredDocLoop {
  core.update(prepared.key, (feature) => ({ ...feature, docs: { ...feature.docs, [target.doc]: loop } }));
  prepared.project.announce('features');
  core.request(target.projectId);
  return loop;
}

function loopData(core: Core, prepared: Prepared, loop: StoredDocLoop): Result<FeatureLoopData> {
  return ok({ loop: loopView(loop, liveOf(core, prepared, loop), usageOf(core.get(prepared.key))) });
}

/** The first run of the writer and the reviewer on a document, or a fresh run after a failed or stopped one. */
export async function startRun(core: Core, target: Target, request: RunRequest): Promise<Result<FeatureLoopData>> {
  const gated = await gate(core, target, 'start', request.reopen);
  if (!gated.ok) {
    return gated;
  }
  const { prepared, previous } = gated.value;
  const planted = seed(core, prepared, target, request.reviewOnly === true);
  if (!planted.ok) {
    return planted;
  }
  const now = core.deps.now().toISOString();
  core.observe(prepared.key, target.doc, prepared.status.documents[target.doc].digest, 'observed');
  const loop = putLoop(core, prepared, target, {
    doc: target.doc,
    state: 'writing',
    threshold: planted.value.threshold,
    maxRounds: planted.value.maxRounds,
    runStart: previous === undefined ? 0 : lastRound(previous).n,
    instruction: trimmed(request.instruction),
    note: null,
    reason: null,
    rounds: [...(previous?.rounds ?? []), planted.value.round],
    queued: previous?.queued ?? [],
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
  });
  return loopData(core, prepared, loop);
}

/** Everything of the last check the writer would get: the serious findings and the small remarks not set aside. */
function blockingCount(loop: StoredDocLoop): number {
  const round = judgedRound(loop);
  return round === undefined ? 0 : judgedFindings(round).filter((finding) => atOrAbove(finding.severity, loop.threshold)).length + smallOpenOf(round, loop.threshold).length;
}

/** One more round on a run that ended: the writer revises with what is open, the reviewer looks again. */
export async function anotherRound(core: Core, target: Target, request: RunRequest): Promise<Result<FeatureLoopData>> {
  const gated = await gate(core, target, 'round', request.reopen);
  if (!gated.ok) {
    return gated;
  }
  const { prepared, previous } = gated.value;
  if (previous === undefined) {
    return fail('FEATURE_NO_LOOP', 'No run to continue.');
  }
  const note = trimmed(request.note);
  if (blockingCount(previous) === 0 && previous.queued.length === 0 && note === null && request.reviewOnly !== true) {
    return fail('FEATURE_NOT_POSSIBLE', `The ${target.doc} has no open finding and nothing was sent to the writer. Write a note for the writer, send a finding, or ask for a review only ("reviewOnly": true).`);
  }
  const planted = seed(core, prepared, target, request.reviewOnly === true);
  if (!planted.ok) {
    return planted;
  }
  const loop = putLoop(core, prepared, target, {
    ...previous,
    state: 'writing',
    threshold: planted.value.threshold,
    maxRounds: Math.max(previous.maxRounds, usedRounds(previous) + 1),
    note,
    reason: null,
    rounds: [...previous.rounds, planted.value.round],
    updatedAt: planted.value.round.startedAt,
  });
  return loopData(core, prepared, loop);
}

/** Ends the run the operator named and aborts the process that works for it. */
export async function stopRun(core: Core, target: Target): Promise<Result<FeatureStopData>> {
  const project: LoopProject | undefined = core.deps.projects.get(target.projectId);
  if (project === undefined) {
    return noProject();
  }
  const key = featureKey(target.projectId, target.featureId);
  if (!isActive(core.get(key)?.docs[target.doc])) {
    return fail('FEATURE_NOT_RUNNING', `The ${target.doc} of ${target.featureId} has no run that is working.`);
  }
  const ctx: Ctx = { host: core, project, key, featureId: target.featureId, doc: target.doc };
  endLoop(ctx, 'stopped', { code: 'OPERATOR_STOPPED', message: 'The operator stopped the run.' });
  await core.runOf(key, target.doc)?.stop();
  project.announce('features');
  return ok({ stopped: true });
}

export interface DecisionRequest {
  readonly findingId: string;
  readonly decision: 'send' | 'leave';
  readonly reopen?: boolean | undefined;
}

interface Located {
  readonly loop: StoredDocLoop;
  readonly round: StoredRound;
  readonly finding: Finding;
}

function locate(loop: StoredDocLoop | undefined, doc: DocName, findingId: string): Result<Located> {
  const round = loop === undefined ? undefined : judgedRound(loop);
  const finding = round === undefined ? undefined : judgedFindings(round).find((item) => item.id === findingId);
  if (loop === undefined || round === undefined || finding === undefined) {
    return fail('FEATURE_FINDING_NOT_FOUND', `The ${doc} has no finding "${findingId}" in its newest reviewed round.`);
  }
  if (atOrAbove(finding.severity, loop.threshold)) {
    return fail('FEATURE_NOT_POSSIBLE', `Finding ${finding.id} is at or above the threshold (${loop.threshold}); it goes to the writer anyway.`);
  }
  return ok({ loop, round, finding });
}

function withDecision(located: Located, request: DecisionRequest): StoredDocLoop {
  const { loop, round } = located;
  const send = request.decision === 'send';
  const queued = send && !loop.queued.some((item) => item.round === round.n && item.id === request.findingId) ? [...loop.queued, { round: round.n, id: request.findingId }] : loop.queued;
  const decisions = { ...round.decisions, [request.findingId]: send ? ('sent' as const) : ('left' as const) };
  return { ...loop, queued, rounds: loop.rounds.map((item) => (item.n === round.n ? { ...item, decisions } : item)) };
}

/** "Send to the writer" or "leave it" for one finding below the threshold. A sent finding goes into the writer's next turn; when no run is working, that turn starts now as another round. */
export async function decideFinding(core: Core, target: Target, request: DecisionRequest): Promise<Result<FeatureLoopData>> {
  const prepared = await core.prepare(target.projectId, target.featureId);
  if (!prepared.ok) {
    return prepared;
  }
  const located = locate(core.record(target.projectId, target.featureId).docs[target.doc], target.doc, request.findingId);
  if (!located.ok) {
    return located;
  }
  const send = request.decision === 'send';
  if (!send && located.value.round.decisions[request.findingId] === 'sent') {
    return fail('FEATURE_NOT_POSSIBLE', `Finding ${request.findingId} was already sent to the writer.`);
  }
  const running = isActive(located.value.loop);
  if (send && !running) {
    const gated = await gate(core, target, 'round', request.reopen);
    if (!gated.ok) {
      return gated;
    }
  }
  const marked = putLoop(core, prepared.value, target, withDecision(located.value, request));
  return send && !running ? anotherRound(core, target, { reopen: request.reopen }) : loopData(core, prepared.value, marked);
}
