import { blockingFindings, countBySeverity, parseReviewOutput } from './findings.js';
import { lastRound, withRound } from './loop-model.js';
import { buildReviewMessage } from './prompt.js';
import type { LoopProject } from './ports.js';
import { renderReport, writeReport } from './report.js';
import { ReviewRun } from './reviewer.js';
import { loadRunMaterial } from './run-material.js';
import { accept, applyRun, awaitRun, record, startRun } from './run-steps.js';
import { resolveReviewer } from './settings.js';
import { endLoop, failure, iso, MAX_ATTEMPTS, type Ctx, type StepHost } from './step-kit.js';
import { sessionFileFor, type LoopState, type StoredLoop } from './store.js';

/** Starts the reviewer for the newest round and judges its answer. */
async function reviewRound(ctx: Ctx, loop: StoredLoop): Promise<boolean> {
  const { host, project, key } = ctx;
  const round = lastRound(loop);
  const reviewer = resolveReviewer(host.deps.config.reviewer, project.ref.reviewer ?? {});
  const material = await loadRunMaterial(project.ref.path, round.runId);
  if (!reviewer.ok) {
    endLoop(host, key, 'failed', failure(reviewer.error));
    return false;
  }
  if (!material.ok) {
    endLoop(host, key, 'failed', failure(material.error));
    return false;
  }
  const previous = loop.rounds.filter((earlier) => earlier.n < round.n && earlier.state === 'done').map((earlier) => ({ round: earlier.n, reportPath: earlier.reportPath ?? '', findings: earlier.findings }));
  const message = buildReviewMessage({ taskId: loop.taskId, round: round.n, maxRounds: loop.maxRounds, threshold: loop.threshold, material: material.value, previous });
  const run = new ReviewRun({
    factory: host.deps.factory,
    projectPath: project.ref.path,
    sessionFile: sessionFileFor(host.deps.dataDir, loop.projectId, loop.taskId, round.n),
    reviewer: reviewer.value,
    promptFile: host.deps.promptFile,
    message,
    env: host.deps.env,
    now: host.deps.now,
    ...(host.deps.reviewTimeoutMs === undefined ? {} : { timeoutMs: host.deps.reviewTimeoutMs }),
  });
  if (host.transition(key, ['reviewing'], (current) => withRound(current, { attempts: round.attempts + 1 })) === undefined) {
    return false;
  }
  host.setRun(key, run);
  project.announce();
  const answer = await run.run();
  host.setRun(key, undefined);
  if (run.wasStopped) {
    return false;
  }
  return judge(ctx, answer);
}

async function judge(ctx: Ctx, answer: Awaited<ReturnType<ReviewRun['run']>>): Promise<boolean> {
  const { host, project, key } = ctx;
  const loop = host.get(key);
  if (loop?.state !== 'reviewing') {
    return false;
  }
  const parsed = answer.ok ? parseReviewOutput(answer.value.text) : answer;
  if (!parsed.ok) {
    endLoop(host, key, 'failed', failure(parsed.error));
    return false;
  }
  const round = lastRound(loop);
  const text = renderReport({ taskId: loop.taskId, round: round.n, runId: round.runId, reviewer: round.reviewer, threshold: loop.threshold, reviewedAt: iso(host), parsed: parsed.value });
  const written = writeReport(project.ref.path, { taskId: loop.taskId, round: round.n, replace: round.recorded === 'none' }, text);
  if (!written.ok) {
    endLoop(host, key, 'failed', failure(written.error));
    return false;
  }
  const saved = host.transition(key, ['reviewing'], (current) =>
    withRound(current, { state: 'done', finishedAt: iso(host), verdict: parsed.value.verdict, summary: parsed.value.summary, findings: parsed.value.findings, counts: countBySeverity(parsed.value.findings), reportPath: written.value }),
  );
  return saved !== undefined && (await decide(ctx));
}

/** What a judged round leads to: the end of a manual review, a revision, the round limit, or a clean end. */
async function decide(ctx: Ctx): Promise<boolean> {
  const { host, project, key } = ctx;
  const loop = host.get(key);
  if (loop?.state !== 'reviewing') {
    return false;
  }
  const round = lastRound(loop);
  const blocking = blockingFindings(round.findings, loop.threshold);
  if (loop.mode === 'manual') {
    endLoop(host, key, 'reviewed', null);
    return false;
  }
  if (blocking.length > 0) {
    return nextRevision(ctx, loop, blocking.length);
  }
  if (!loop.autoAcceptRequested) {
    endLoop(host, key, 'clean', null);
    return false;
  }
  return autoAccept(ctx, loop, project.ref.path);
}

function nextRevision(ctx: Ctx, loop: StoredLoop, open: number): boolean {
  const { host, key } = ctx;
  const round = lastRound(loop);
  if (round.n >= loop.maxRounds) {
    endLoop(host, key, 'limit', { code: 'ROUND_LIMIT', message: `After round ${String(round.n)} of ${String(loop.maxRounds)}, ${String(open)} finding(s) of class P0 to ${loop.threshold} are still open.` });
    return false;
  }
  return host.transition(key, ['reviewing'], (current) => ({ ...current, state: 'recording', intentAt: iso(host) })) !== undefined;
}

async function autoAccept(ctx: Ctx, loop: StoredLoop, projectPath: string): Promise<boolean> {
  const { host, key } = ctx;
  const { checks } = host.deps;
  const available = checks.availability();
  if (!available.available) {
    host.transition(key, ['reviewing'], (current) => ({ ...current, state: 'clean', autoAccept: { applied: false, note: available.reason } }));
    return false;
  }
  const outcome = await checks.run(projectPath, loop.taskId, loop.runId);
  if (outcome.kind !== 'passed') {
    const what = outcome.kind === 'failed' ? 'failed' : 'could not run';
    endLoop(host, key, 'failed', { code: 'CHECKS_NOT_PASSED', message: `The independently run checks ${what}: ${outcome.detail} Nothing was applied or accepted.` });
    return false;
  }
  return host.transition(key, ['reviewing'], (current) => ({ ...current, state: 'applying' })) !== undefined;
}


function reviewingStep(ctx: Ctx, loop: StoredLoop): Promise<boolean> {
  if (lastRound(loop).state === 'done') {
    return decide(ctx);
  }
  return ctx.host.hasRun(ctx.key) ? Promise.resolve(false) : roundOrGiveUp(ctx, loop);
}

type Handler = (ctx: Ctx, loop: StoredLoop) => Promise<boolean>;

const idle: Handler = () => Promise.resolve(false);

/** One handler per state; the ended states do nothing. */
const HANDLERS: Readonly<Record<LoopState, Handler>> = {
  reviewing: reviewingStep,
  recording: record,
  starting: startRun,
  awaiting_run: (ctx, loop) => Promise.resolve(awaitRun(ctx, loop)),
  applying: applyRun,
  accepting: accept,
  clean: idle,
  accepted: idle,
  limit: idle,
  failed: idle,
  stopped: idle,
  reviewed: idle,
};

/** One step of the loop in its current state; true when it changed state and the next step may follow. */
export function step(host: StepHost, project: LoopProject, key: string): Promise<boolean> {
  const loop = host.get(key);
  return loop === undefined ? Promise.resolve(false) : HANDLERS[loop.state]({ host, project, key }, loop);
}

function roundOrGiveUp(ctx: Ctx, loop: StoredLoop): Promise<boolean> {
  if (lastRound(loop).attempts >= MAX_ATTEMPTS) {
    endLoop(ctx.host, ctx.key, 'failed', { code: 'REVIEW_RUN_FAILED', message: `The reviewer was started ${String(MAX_ATTEMPTS)} times for round ${String(lastRound(loop).n)} and the daemon stopped each time before it answered. Start a review by hand when the cause is fixed.` });
    return Promise.resolve(false);
  }
  return reviewRound(ctx, loop);
}

