import type { Finding } from '../review/findings.js';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { countBySeverity, parseReviewOutput } from '../review/findings.js';
import { ReviewRun } from '../review/reviewer.js';
import type { Result } from '../result.js';
import { contextFiles, reasonOf, statusOf } from './loop-support.js';
import { blockingOf, isCompleted, lastRound, newRound, usedRounds, withReview } from './model.js';
import { buildDocReviewMessage } from './prompts.js';
import { renderDocReport, writeDocReport } from './report.js';
import { modelName, resolveFeatureSettings } from './settings.js';
import { endLoop, iso, loopOf, MAX_ATTEMPTS, runKey, type Ctx } from './step-kit.js';
import { featureSessionFile, type StoredDocLoop, type StoredRound } from './store.js';
import { recordRun, usageId } from './usage.js';

export async function reviewingStep(ctx: Ctx): Promise<boolean> {
  const loop = loopOf(ctx);
  if (loop?.state !== 'reviewing') {
    return false;
  }
  const { review, n } = lastRound(loop);
  if (review.state === 'done' || review.state === 'skipped') {
    return decide(ctx);
  }
  if (ctx.host.hasRun(runKey(ctx.key, ctx.doc))) {
    return false;
  }
  if (review.attempts >= MAX_ATTEMPTS) {
    endLoop(ctx, 'failed', { code: 'REVIEW_RUN_FAILED', message: `The reviewer was started ${String(MAX_ATTEMPTS)} times for round ${String(n)} and the daemon stopped each time before it answered. Ask for another round when the cause is fixed.` });
    return false;
  }
  return runReviewer(ctx, loop);
}

/**
 * A check after the writer fixed the findings of an earlier check only confirms: are they fixed, did the fix break something. So a run ends
 * when its findings are dealt with, and does not go on for as long as a fresh read finds something. A check without a writer turn before
 * it (the operator asked for a check of the text as it is) reads everything afresh.
 */
export function confirmsOf(loop: StoredDocLoop, round: StoredRound): { round: number; changed: string[] } | undefined {
  const earlier = loop.rounds.findLast((item) => item.n < round.n && item.review.state === 'done');
  if (earlier === undefined || round.writer.state === 'skipped') {
    return undefined;
  }
  const changed = loop.rounds.filter((item) => item.n > earlier.n && item.n <= round.n).flatMap((item) => item.writer.changed);
  return { round: earlier.n, changed: [...new Set(changed)].sort() };
}

function previousOf(loop: StoredDocLoop, n: number): { round: number; reportPath: string; findings: readonly Finding[] }[] {
  return loop.rounds.filter((earlier) => earlier.n < n && earlier.review.state === 'done').map((earlier) => ({ round: earlier.n, reportPath: earlier.review.reportPath ?? '', findings: earlier.review.findings }));
}

/** What the reviewer hears of the rounds before this one: their findings, and what the plan checker refused. */
function earlierOf(loop: StoredDocLoop, n: number): { previous: ReturnType<typeof previousOf>; refused: ReturnType<typeof refusedBefore> } {
  return { previous: previousOf(loop, n), refused: refusedBefore(loop, n) };
}

/** What the plan checker refused in the rounds before this one. */
function refusedBefore(loop: StoredDocLoop, n: number): { round: number; message: string }[] {
  return loop.rounds.flatMap((earlier) => (earlier.n < n && earlier.validation?.ok === false && earlier.validation.message !== null ? [{ round: earlier.n, message: earlier.validation.message }] : []));
}

async function runReviewer(ctx: Ctx, loop: StoredDocLoop): Promise<boolean> {
  const { host, project } = ctx;
  const settings = resolveFeatureSettings(host.deps, project);
  const status = await statusOf(ctx);
  if (settings.problem !== null || !settings.reviewer.ok || !status.ok) {
    endLoop(ctx, 'failed', reasonOf(settings.problem ?? (status.ok ? { code: 'DOCUMENT_REVIEWER_NOT_CONFIGURED', message: 'The reviewer for specs and plans is not configured.' } : status.error)));
    return false;
  }
  const doc = status.value.documents[ctx.doc];
  const round = lastRound(loop);
  const confirms = confirmsOf(loop, round);
  const message = buildDocReviewMessage({
    featureId: ctx.featureId,
    title: status.value.title,
    doc: ctx.doc,
    round: round.n - loop.runStart,
    maxRounds: loop.maxRounds,
    threshold: loop.threshold,
    context: contextFiles(status.value, ctx.doc),
    ...earlierOf(loop, round.n),
    ...(confirms === undefined ? {} : { confirms }),
    files: doc.files.map((file) => file.path),
    designSkipped: status.value.documents.design.state === 'skipped',
  });
  const { reviewer } = settings;
  const started = host.transition(ctx.key, ctx.doc, ['reviewing'], (current) => withReview(current, { state: 'reviewing', startedAt: round.review.startedAt ?? iso(host), attempts: round.review.attempts + 1, digest: doc.digest, reviewer: modelName(reviewer.value), ...(confirms === undefined ? {} : { confirms: confirms.round }) }));
  if (started === undefined) {
    return false;
  }
  const sessionFile = featureSessionFile(host.deps.dataDir, project.ref.id, ctx.featureId, `${ctx.doc}-reviewer-${String(round.n)}`);
  mkdirSync(dirname(sessionFile), { recursive: true });
  const run = new ReviewRun({
    factory: host.deps.factory,
    projectPath: project.ref.path,
    sessionFile,
    reviewer: reviewer.value,
    agent: { name: 'reviewer', configKey: 'documentReviewer' },
    promptFile: host.deps.reviewerPromptFile,
    message,
    env: host.deps.env,
    now: host.deps.now,
    ...(host.deps.runTimeoutMs === undefined ? {} : { timeoutMs: host.deps.runTimeoutMs }),
  });
  host.setRun(runKey(ctx.key, ctx.doc), run);
  project.announce('features');
  const answer = await run.run();
  host.setRun(runKey(ctx.key, ctx.doc), undefined);
  await recordRun(host, { key: ctx.key, projectPath: project.ref.path, featureId: ctx.featureId }, { info: { id: usageId(ctx.doc, 'reviewer', round.n), step: 'reviewer', doc: ctx.doc, round: round.n, model: modelName(reviewer.value), at: iso(host) }, run, answered: answer.ok });
  return run.wasStopped ? false : judge(ctx, answer);
}

function judge(ctx: Ctx, answer: Awaited<ReturnType<ReviewRun['run']>>): boolean {
  const { host, project } = ctx;
  const loop = loopOf(ctx);
  if (loop?.state !== 'reviewing') {
    return false;
  }
  const parsed = answer.ok ? parseReviewOutput(answer.value.text) : answer;
  if (!parsed.ok) {
    endLoop(ctx, 'failed', reasonOf(parsed.error));
    return false;
  }
  const round = lastRound(loop);
  const text = renderDocReport({ featureId: ctx.featureId, doc: ctx.doc, round: round.n, reviewer: round.review.reviewer, writer: round.writer.model, threshold: loop.threshold, reviewedAt: iso(host), digest: round.review.digest, parsed: parsed.value });
  const written: Result<string> = writeDocReport(project.ref.path, { featureId: ctx.featureId, doc: ctx.doc, round: round.n }, text);
  if (!written.ok) {
    endLoop(ctx, 'failed', reasonOf(written.error));
    return false;
  }
  const saved = host.transition(ctx.key, ctx.doc, ['reviewing'], (current) =>
    withReview(current, { state: 'done', finishedAt: iso(host), verdict: parsed.value.verdict, summary: parsed.value.summary, findings: parsed.value.findings, counts: countBySeverity(parsed.value.findings), reportPath: written.value }),
  );
  return saved !== undefined && decide(ctx);
}

type Outcome = 'wait' | 'clean' | 'limit' | 'again';

function outcomeOf(loop: StoredDocLoop): Outcome {
  const round = lastRound(loop);
  if (!isCompleted(round)) {
    return 'wait';
  }
  if (blockingOf(round, loop.threshold).length === 0) {
    return 'clean';
  }
  return usedRounds(loop) >= loop.maxRounds ? 'limit' : 'again';
}

function endRound(ctx: Ctx, loop: StoredDocLoop, outcome: 'clean' | 'limit'): void {
  if (outcome === 'clean') {
    endLoop(ctx, 'clean', null);
    return;
  }
  const open = blockingOf(lastRound(loop), loop.threshold).length;
  endLoop(ctx, 'limit', { code: 'ROUND_LIMIT', message: `After round ${String(usedRounds(loop))} of ${String(loop.maxRounds)}, ${String(open)} finding(s) of class P0 to ${loop.threshold} are still open. The document waits for you: have them fixed in one more round, or approve it as it is.` });
}

function nextRound(ctx: Ctx): boolean {
  const { host, project } = ctx;
  const settings = resolveFeatureSettings(host.deps, project);
  if (settings.problem !== null || !settings.controller.ok || !settings.reviewer.ok) {
    endLoop(ctx, 'failed', reasonOf(settings.problem ?? { code: 'CONTROLLER_NOT_CONFIGURED', message: 'The writer or the reviewer is not configured.' }));
    return false;
  }
  const now = iso(host);
  const writer = modelName(settings.controller.value);
  const reviewer = modelName(settings.reviewer.value);
  return host.transition(ctx.key, ctx.doc, ['reviewing', 'writing'], (current) => ({ ...current, state: 'writing', rounds: [...current.rounds, newRound(lastRound(current).n + 1, now, writer, reviewer)] })) !== undefined;
}

/** What a judged round leads to: a clean document, another round, or the round limit with the findings left for the operator. */
export function decide(ctx: Ctx): boolean {
  const loop = loopOf(ctx);
  if (loop === undefined || (loop.state !== 'reviewing' && loop.state !== 'writing')) {
    return false;
  }
  const outcome = outcomeOf(loop);
  if (outcome === 'again') {
    return nextRound(ctx);
  }
  if (outcome !== 'wait') {
    endRound(ctx, loop, outcome);
  }
  return false;
}
