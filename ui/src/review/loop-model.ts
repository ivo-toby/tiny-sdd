import type { ReviewLoopSummary, ReviewLoopView, ReviewRoundSummary, ReviewRoundView } from '../api/review-contract.js';
import { blockingFindings, type Finding } from './findings.js';
import type { Reason, RoundState, StoredLoop, StoredRound } from './store.js';

export function lastRound(loop: StoredLoop): StoredRound {
  const round = loop.rounds.at(-1);
  if (round === undefined) {
    throw new Error('a loop always has a round');
  }
  return round;
}

/** The loop with its newest round changed. */
export function withRound(loop: StoredLoop, patch: Partial<StoredRound>): StoredLoop {
  return { ...loop, rounds: loop.rounds.map((round, index) => (index === loop.rounds.length - 1 ? { ...round, ...patch } : round)) };
}

export function newRound(n: number, runId: string, reviewer: string, now: string): StoredRound {
  return {
    n,
    runId,
    state: 'reviewing',
    startedAt: now,
    finishedAt: null,
    reviewer,
    attempts: 0,
    verdict: null,
    summary: null,
    findings: [],
    counts: null,
    reportPath: null,
    recorded: 'none',
    failure: null,
  };
}

/** A round that ends without a judged answer. */
export function endedRound(loop: StoredLoop, state: Extract<RoundState, 'failed' | 'stopped'>, failure: Reason | null, now: string): StoredLoop {
  const round = lastRound(loop);
  return round.state === 'reviewing' ? withRound(loop, { state, failure, finishedAt: now }) : loop;
}

function roundSummary(round: StoredRound, threshold: StoredLoop['threshold']): ReviewRoundSummary {
  return {
    n: round.n,
    runId: round.runId,
    state: round.state,
    counts: round.counts,
    blocking: round.state === 'done' ? blockingFindings(round.findings, threshold).length : null,
    reportPath: round.reportPath,
  };
}

function findingView(finding: Finding): ReviewRoundView['findings'][number] {
  return { id: finding.id, class: finding.severity, file: finding.file, line: finding.line, title: finding.title, wrong: finding.wrong, expected: finding.expected, why: finding.why };
}

export function loopSummary(loop: StoredLoop): ReviewLoopSummary {
  return {
    taskId: loop.taskId,
    mode: loop.mode,
    state: loop.state,
    threshold: loop.threshold,
    maxRounds: loop.maxRounds,
    round: lastRound(loop).n,
    runId: loop.runId,
    rounds: loop.rounds.map((round) => roundSummary(round, loop.threshold)),
    reason: loop.reason,
    autoAccept: { requested: loop.autoAcceptRequested, applied: loop.autoAccept?.applied === true, note: loop.autoAccept?.note ?? null },
    verification: loop.verification ?? null,
    updatedAt: loop.updatedAt,
  };
}

/** The loop with every finding; `live` says which round has a reviewer that can be watched. */
export function loopView(loop: StoredLoop, liveRound: number | null): ReviewLoopView {
  return {
    ...loopSummary(loop),
    rounds: loop.rounds.map((round) => ({
      ...roundSummary(round, loop.threshold),
      startedAt: round.startedAt,
      finishedAt: round.finishedAt,
      reviewer: round.reviewer,
      verdict: round.verdict,
      summary: round.summary,
      findings: round.findings.map(findingView),
      failure: round.failure,
      live: round.n === liveRound,
    })),
  };
}
