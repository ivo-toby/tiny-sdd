import type { DocumentLoopView, DocumentRoundView, FeatureFinding, FeatureReason, FindingCounts, ReviewTurnView, WriterTurnView } from '../api/feature-contract.js';
import { atOrAbove, type Finding, type Severity } from '../review/findings.js';
import { roundUse } from './usage-views.js';
import type { StoredUsage } from './usage.js';
import { isActiveDocState, type Reason, type StoredDocLoop, type StoredReview, type StoredRound, type StoredWriterTurn } from './store.js';

/** One value per document, built without a cast. */
export function perDoc<T>(make: (doc: 'brief' | 'design' | 'slices') => T): Record<'brief' | 'design' | 'slices', T> {
  return { brief: make('brief'), design: make('design'), slices: make('slices') };
}

export function newWriterTurn(now: string, model: string): StoredWriterTurn {
  return { state: 'running', startedAt: now, finishedAt: null, model, attempts: 0, digestBefore: null, digestAfter: null, changed: [], sent: [], guard: null, failure: null };
}

export function newReview(reviewer: string): StoredReview {
  return { state: 'pending', startedAt: null, finishedAt: null, reviewer, attempts: 0, digest: null, verdict: null, summary: null, findings: [], counts: null, reportPath: null, failure: null };
}

export function newRound(n: number, now: string, writer: string, reviewer: string): StoredRound {
  return { n, startedAt: now, writer: newWriterTurn(now, writer), validation: null, review: newReview(reviewer), decisions: {} };
}

export function lastRound(loop: StoredDocLoop): StoredRound {
  const round = loop.rounds.at(-1);
  if (round === undefined) {
    throw new Error('a document loop always has a round');
  }
  return round;
}

export function withRound(loop: StoredDocLoop, patch: Partial<StoredRound>): StoredDocLoop {
  return { ...loop, rounds: loop.rounds.map((round, index) => (index === loop.rounds.length - 1 ? { ...round, ...patch } : round)) };
}

export function withWriter(loop: StoredDocLoop, patch: Partial<StoredWriterTurn>): StoredDocLoop {
  return withRound(loop, { writer: { ...lastRound(loop).writer, ...patch } });
}

export function withReview(loop: StoredDocLoop, patch: Partial<StoredReview>): StoredDocLoop {
  return withRound(loop, { review: { ...lastRound(loop).review, ...patch } });
}

/** A round that reached a judgment: the reviewer answered, or the validator refused the document so no reviewer was needed. */
export function isCompleted(round: StoredRound): boolean {
  return round.review.state === 'done' || (round.validation?.ok === false && round.review.state === 'skipped');
}

/** Rounds of the current run that completed; a failed or stopped round costs nothing. */
export function usedRounds(loop: StoredDocLoop): number {
  return loop.rounds.filter((round) => round.n > loop.runStart && isCompleted(round)).length;
}

/** The validator's refusal as a finding, so it travels to the writer and shows in the lists like any other. */
export function validatorFinding(round: StoredRound): Finding | undefined {
  const { validation } = round;
  if (validation === null || validation.ok) {
    return undefined;
  }
  return {
    id: `validator-${String(round.n)}`,
    severity: 'P0',
    file: null,
    line: null,
    title: 'The TinySDD validator refuses the document',
    wrong: validation.message ?? 'The document does not pass the validator.',
    expected: 'The validator accepts the document: `tinysdd change approve` would not refuse it for this reason.',
    why: `The CLI answered ${validation.code ?? 'a refusal'}. A document that does not validate cannot be approved.`,
  };
}

/** Findings of a round that were judged, the validator's included. */
export function judgedFindings(round: StoredRound): readonly Finding[] {
  const validator = validatorFinding(round);
  return [...(validator === undefined ? [] : [validator]), ...(round.review.state === 'done' ? round.review.findings : [])];
}

/** Whether a finding asks for another round: its class reaches the threshold, and it is not something new that a confirming check came across. */
export function asksRound(finding: Finding, round: StoredRound, threshold: Severity): boolean {
  return atOrAbove(finding.severity, threshold) && !(round.review.confirms !== undefined && finding.about === 'new');
}

export function blockingOf(round: StoredRound, threshold: Severity): Finding[] {
  return judgedFindings(round).filter((finding) => asksRound(finding, round, threshold));
}

/** The newest round that was judged. */
/** Findings below the threshold that the operator did not set aside: they ask for no round, but the writer fixes them in the next one. */
export function smallOpenOf(round: StoredRound, threshold: Severity): Finding[] {
  return judgedFindings(round).filter((finding) => !asksRound(finding, round, threshold) && round.decisions[finding.id] !== 'left');
}

export function judgedRound(loop: StoredDocLoop): StoredRound | undefined {
  return [...loop.rounds].reverse().find(isCompleted);
}

export function findingCounts(loop: StoredDocLoop): FindingCounts | null {
  const round = judgedRound(loop);
  if (round === undefined) {
    return null;
  }
  const all = judgedFindings(round);
  const above = all.filter((finding) => asksRound(finding, round, loop.threshold));
  const below = all.filter((finding) => !asksRound(finding, round, loop.threshold));
  return { aboveThreshold: above.length, belowThreshold: below.length, belowOpen: below.filter((finding) => round.decisions[finding.id] === undefined).length };
}

function reasonView(reason: Reason | null): FeatureReason | null {
  return reason === null ? null : { code: reason.code, message: reason.message, paths: reason.paths ?? null };
}

export { reasonView };

export function findingView(finding: Finding, round: StoredRound, threshold: Severity): FeatureFinding {
  const above = asksRound(finding, round, threshold);
  return {
    id: finding.id,
    round: round.n,
    class: finding.severity,
    file: finding.file,
    line: finding.line,
    title: finding.title,
    wrong: finding.wrong,
    expected: finding.expected,
    why: finding.why,
    source: validatorFinding(round)?.id === finding.id && !round.review.findings.some((known) => known.id === finding.id) ? 'validator' : 'reviewer',
    aboveThreshold: above,
    decision: above ? null : (round.decisions[finding.id] ?? null),
  };
}

export interface Live {
  readonly round: number;
  readonly phase: 'writer' | 'reviewer';
}

function writerView(turn: StoredWriterTurn, live: boolean): WriterTurnView {
  return { state: turn.state, model: turn.model, startedAt: turn.startedAt, finishedAt: turn.finishedAt, digestBefore: turn.digestBefore, digestAfter: turn.digestAfter, changed: turn.changed, failure: reasonView(turn.failure), live };
}

function reviewView(review: StoredReview, live: boolean): ReviewTurnView {
  return {
    state: review.state,
    reviewer: review.reviewer,
    startedAt: review.startedAt,
    finishedAt: review.finishedAt,
    digest: review.digest,
    verdict: review.verdict,
    summary: review.summary,
    counts: review.counts,
    reportPath: review.reportPath,
    confirms: review.confirms ?? null,
    failure: reasonView(review.failure),
    live,
  };
}

function roundView(round: StoredRound, loop: StoredDocLoop, ctx: { readonly live: Live | undefined; readonly usage: readonly StoredUsage[] }): DocumentRoundView {
  const { threshold } = loop;
  const { live } = ctx;
  const mine = live?.round === round.n;
  return {
    n: round.n,
    startedAt: round.startedAt,
    writer: writerView(round.writer, mine && live.phase === 'writer'),
    validation: round.validation,
    review: reviewView(round.review, mine && live.phase === 'reviewer'),
    findings: judgedFindings(round).map((finding) => findingView(finding, round, threshold)),
    blocking: blockingOf(round, threshold).length,
    use: roundUse(ctx.usage, loop.doc, round.n),
  };
}

export function loopView(loop: StoredDocLoop, live: Live | undefined, usage: readonly StoredUsage[] = []): DocumentLoopView {
  return {
    state: loop.state,
    threshold: loop.threshold,
    maxRounds: loop.maxRounds,
    used: usedRounds(loop),
    instruction: loop.instruction,
    note: loop.note,
    reason: reasonView(loop.reason),
    rounds: loop.rounds.map((round) => roundView(round, loop, { live, usage })),
    queued: loop.queued,
    updatedAt: loop.updatedAt,
  };
}

export function isActive(loop: StoredDocLoop | undefined): boolean {
  return loop !== undefined && isActiveDocState(loop.state);
}
