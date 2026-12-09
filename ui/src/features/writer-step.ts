import { ReviewRun, type ReviewRunOptions } from '../review/reviewer.js';
import { fail, ok, type Result } from '../result.js';
import type { ChangeDocument, ChangeStatus } from '../tinysdd/change-types.js';
import type { FeatureDeps } from './ports.js';
import { sortTestWrites, type TestWrites, writtenTests } from './feature-tests.js';
import { fingerprintOutside, outsideChanges, type Fingerprint } from './guard.js';
import { allowedFolders, changedFiles, contextFiles, ensureStubs, fingerprintRecord, outsideFailure, reasonOf, recordFingerprint, statusOf, validationOf, WRITER_TOOLS, writerFindings } from './loop-support.js';
import { lastRound, withReview, withRound, withWriter } from './model.js';
import { decide } from './review-step.js';
import { buildWriterMessage } from './prompts.js';
import { modelName, resolveFeatureSettings, writerAgent, type WriterAgent } from './settings.js';
import { endLoop, iso, loopOf, MAX_ATTEMPTS, runKey, type Ctx } from './step-kit.js';
import { recordTurn, usageId } from './usage.js';
import { featureSessionFile, withVersion, type QueuedFinding, type StoredDocLoop } from './store.js';

/** One writer turn. Returns true when the loop changed state and the next step may follow. */
export async function writingStep(ctx: Ctx): Promise<boolean> {
  const loop = loopOf(ctx);
  if (loop?.state !== 'writing') {
    return false;
  }
  const turn = lastRound(loop).writer;
  if (turn.state === 'done' || turn.state === 'skipped') {
    return afterWriter(ctx);
  }
  if (ctx.host.hasRun(runKey(ctx.key, ctx.doc))) {
    return false;
  }
  if (turn.attempts >= MAX_ATTEMPTS) {
    endLoop(ctx, 'failed', { code: 'REVIEW_RUN_FAILED', message: `The writer was started ${String(MAX_ATTEMPTS)} times for round ${String(lastRound(loop).n)} and the daemon stopped each time before it finished. Ask for another round when the cause is fixed.` });
    return false;
  }
  return runWriter(ctx, loop);
}

interface Plan {
  readonly writer: WriterAgent;
  readonly before: ChangeDocument;
  readonly baseline: Fingerprint;
  readonly sent: readonly QueuedFinding[];
  readonly message: string;
}

/** Everything the turn needs: the settings, the CLI's reading of the document, the guard's baseline and the message. */
async function plan(ctx: Ctx, loop: StoredDocLoop): Promise<Result<Plan>> {
  const { host, project } = ctx;
  const settings = resolveFeatureSettings(host.deps, project);
  if (settings.problem !== null) {
    return fail(settings.problem.code, settings.problem.message);
  }
  if (!settings.controller.ok) {
    return settings.controller;
  }
  const status = await statusOf(ctx);
  if (!status.ok) {
    return status;
  }
  const stubs = ensureStubs(ctx, status.value);
  if (!stubs.ok) {
    return stubs;
  }
  const now = await fingerprintOutside(project.ref.path, allowedFolders(ctx.featureId));
  if (!now.ok) {
    return now;
  }
  const round = lastRound(loop);
  const { lines, sent } = writerFindings(loop);
  const before = status.value.documents[ctx.doc];
  const message = buildWriterMessage({
    featureId: ctx.featureId,
    title: status.value.title,
    doc: ctx.doc,
    round: round.n - loop.runStart,
    maxRounds: loop.maxRounds,
    threshold: loop.threshold,
    mode: before.files.length === 0 ? 'write' : 'revise',
    instruction: loop.instruction,
    note: loop.note,
    findings: lines,
    context: contextFiles(status.value, ctx.doc),
    designSkipped: status.value.documents.design.state === 'skipped',
    research: settings.controller.value.mcpServers,
  });
  // The baseline is taken once per turn, so a restart in the middle of it still sees what the first attempt wrote outside.
  const baseline = round.writer.guard === null ? now.value : recordFingerprint(round.writer.guard);
  return ok({ writer: writerAgent(settings.controller.value), before, baseline, sent, message });
}

function writerRun(deps: FeatureDeps, ctx: Ctx, made: Plan): ReviewRun {
  const options: ReviewRunOptions = {
    factory: deps.factory,
    projectPath: ctx.project.ref.path,
    sessionFile: featureSessionFile(deps.dataDir, ctx.project.ref.id, ctx.featureId, `${ctx.doc}-writer`),
    reviewer: made.writer,
    tools: WRITER_TOOLS,
    agent: { name: 'writer', configKey: 'controller' },
    skillPath: made.writer.skillPath,
    promptFile: deps.writerPromptFile,
    message: made.message,
    env: deps.env,
    now: deps.now,
    ...(deps.runTimeoutMs === undefined ? {} : { timeoutMs: deps.runTimeoutMs }),
  };
  return new ReviewRun(options);
}

async function runWriter(ctx: Ctx, loop: StoredDocLoop): Promise<boolean> {
  const { host, project } = ctx;
  const made = await plan(ctx, loop);
  if (!made.ok) {
    endLoop(ctx, 'failed', reasonOf(made.error));
    return false;
  }
  const turn = lastRound(loop).writer;
  const started = host.transition(ctx.key, ctx.doc, ['writing'], (current) =>
    withWriter(current, { attempts: turn.attempts + 1, guard: fingerprintRecord(made.value.baseline), sent: made.value.sent, digestBefore: turn.digestBefore ?? made.value.before.digest, model: modelName(made.value.writer) }),
  );
  if (started === undefined) {
    return false;
  }
  const run = writerRun(host.deps, ctx, made.value);
  host.setRun(runKey(ctx.key, ctx.doc), run);
  project.announce('features');
  const answer = await run.run();
  host.setRun(runKey(ctx.key, ctx.doc), undefined);
  const n = lastRound(loop).n;
  const outcome = run.wasStopped ? 'stopped' : answer.ok ? 'done' : 'failed';
  await recordTurn(host, { key: ctx.key, projectPath: project.ref.path, featureId: ctx.featureId }, { id: usageId(ctx.doc, 'writer', n), step: 'writer', doc: ctx.doc, round: n, model: modelName(made.value.writer), at: iso(host), outcome, usage: run.usage });
  return settleWriter(ctx, { answered: answer.ok, failure: answer.ok ? undefined : answer.error, stopped: run.wasStopped, baseline: made.value.baseline, before: made.value.before });
}

interface Settled {
  readonly answered: boolean;
  readonly failure: Parameters<typeof reasonOf>[0] | undefined;
  readonly stopped: boolean;
  readonly baseline: Fingerprint;
  readonly before: ChangeDocument;
}

/** What the turn did outside the change's folder, checked whatever else happened: a writer that failed after writing there is reported for that first. */
async function outsideOf(ctx: Ctx, baseline: Fingerprint): Promise<Result<string[]>> {
  const after = await fingerprintOutside(ctx.project.ref.path, allowedFolders(ctx.featureId));
  return after.ok ? ok(outsideChanges(baseline, after.value)) : after;
}

/** Only the plan of parts has files outside its folder: the feature tests it names. Every other document may write nothing there. */
async function testWrites(ctx: Ctx, outside: readonly string[], baseline: Fingerprint): Promise<TestWrites> {
  if (ctx.doc !== 'slices' || outside.length === 0) {
    return { accepted: [], refused: outside };
  }
  return sortTestWrites({ projectPath: ctx.project.ref.path, featureId: ctx.featureId, outside, baseline, earlier: writtenTests(loopOf(ctx)) });
}

async function settleWriter(ctx: Ctx, settled: Settled): Promise<boolean> {
  const outside = await outsideOf(ctx, settled.baseline);
  if (!outside.ok) {
    endLoop(ctx, 'failed', reasonOf(outside.error));
    return false;
  }
  const writes = await testWrites(ctx, outside.value, settled.baseline);
  if (writes.refused.length > 0) {
    if (!settled.stopped) {
      endLoop(ctx, 'failed', outsideFailure(ctx.featureId, writes.refused));
    }
    return false;
  }
  if (writes.accepted.length > 0) {
    ctx.host.transition(ctx.key, ctx.doc, ['writing'], (current) => withWriter(current, { tests: writes.accepted }));
  }
  if (settled.stopped || loopOf(ctx)?.state !== 'writing') {
    return false;
  }
  if (settled.failure !== undefined) {
    endLoop(ctx, 'failed', reasonOf(settled.failure));
    return false;
  }
  return recordWriter(ctx, settled.before);
}

/** The turn ended well: the CLI's reading of the document is the turn's result. */
async function recordWriter(ctx: Ctx, before: ChangeDocument): Promise<boolean> {
  const { host } = ctx;
  const status = await statusOf(ctx);
  if (!status.ok) {
    endLoop(ctx, 'failed', reasonOf(status.error));
    return false;
  }
  const doc = status.value.documents[ctx.doc];
  const loop = loopOf(ctx);
  const sentKeys = new Set((loop === undefined ? [] : lastRound(loop).writer.sent).map((item) => `${String(item.round)}:${item.id}`));
  const saved = host.transition(ctx.key, ctx.doc, ['writing'], (current) => {
    const next = withWriter(current, { state: 'done', finishedAt: iso(host), digestAfter: doc.digest, changed: changedFiles(before, doc) });
    return { ...next, queued: next.queued.filter((item) => !sentKeys.has(`${String(item.round)}:${item.id}`)) };
  });
  if (saved === undefined) {
    return false;
  }
  const { digest } = doc;
  if (digest !== null) {
    host.update(ctx.key, (feature) => withVersion(feature, ctx.doc, { digest, at: iso(host), cause: 'writer' }));
  }
  return afterWriter(ctx);
}

/** The writer's turn ended (or was skipped): the CLI's validator speaks first, then the reviewer, unless the validator refused. */
async function afterWriter(ctx: Ctx): Promise<boolean> {
  if (loopOf(ctx)?.state !== 'writing') {
    return false;
  }
  const status: Result<ChangeStatus> = await statusOf(ctx);
  if (!status.ok) {
    endLoop(ctx, 'failed', reasonOf(status.error));
    return false;
  }
  const doc = status.value.documents[ctx.doc];
  const expected = doc.files.length > 0 ? doc.files.map((file) => file.path) : [`the files of the ${ctx.doc} under changes/${ctx.featureId}/`];
  const validation = validationOf(doc, expected);
  const saved = ctx.host.transition(ctx.key, ctx.doc, ['writing'], (current) => {
    const judged = withRound(current, { validation });
    return validation.ok ? { ...judged, state: 'reviewing' } : withReview(judged, { state: 'skipped', finishedAt: iso(ctx.host) });
  });
  if (saved === undefined) {
    return false;
  }
  return validation.ok ? true : decide(ctx);
}
