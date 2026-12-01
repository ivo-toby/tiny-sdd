// The wire shapes of the review loop (#246), shared by the daemon and the page.
// A declaration file, imported with `import type` only.
// Every text in it that came from the reviewer or from a file is untrusted; the page sets it as text only.

import type { ProjectSnapshotData } from './contract.js';

export type ReviewClass = 'P0' | 'P1' | 'P2' | 'P3' | 'P4';

/**
 * Where a task's loop is: `reviewing` (the reviewer works), `verifying` (the CLI runs the task's checks on the clean run), `recording` (the revision verdict goes to the CLI),
 * `starting` (the next run starts), `awaiting_run` (the revision run works), `applying` and `accepting` (auto-accept);
 * ended: `clean` (the operator decides), `accepted` (by the loop), `limit`, `failed`, `stopped`, `reviewed` (a review by hand).
 */
export type ReviewLoopState = 'reviewing' | 'verifying' | 'recording' | 'starting' | 'awaiting_run' | 'applying' | 'accepting' | 'clean' | 'accepted' | 'limit' | 'failed' | 'stopped' | 'reviewed';

export interface ReviewReason {
  readonly code: string;
  readonly message: string;
}

export interface ReviewFinding {
  readonly id: string;
  readonly class: ReviewClass;
  readonly file: string | null;
  readonly line: number | null;
  readonly title: string;
  readonly wrong: string;
  readonly expected: string;
  readonly why: string;
}

export interface ReviewRoundSummary {
  readonly n: number;
  readonly runId: string;
  readonly state: 'reviewing' | 'done' | 'failed' | 'stopped';
  readonly counts: Readonly<Record<ReviewClass, number>> | null;
  /** How many findings are at or above the loop's threshold. */
  readonly blocking: number | null;
  readonly reportPath: string | null;
}

export interface ReviewRoundView extends ReviewRoundSummary {
  readonly startedAt: string;
  readonly finishedAt: string | null;
  /** The model that reviewed, as `provider/model`. */
  readonly reviewer: string;
  readonly verdict: 'clean' | 'findings' | null;
  readonly summary: string | null;
  readonly findings: readonly ReviewFinding[];
  readonly failure: ReviewReason | null;
  /** True while the reviewer of this round runs and can be watched. */
  readonly live: boolean;
}

/** The independent verification of the run a loop ended clean on; `not_run` when the checks could not run. */
export interface ReviewVerification {
  readonly status: 'passed' | 'failed' | 'not_run';
  readonly runId: string;
  readonly at: string;
  readonly checks: readonly { readonly id: string; readonly outcome: string }[];
  readonly note: string | null;
}

export interface ReviewLoopSummary {
  readonly taskId: string;
  readonly mode: 'loop' | 'manual';
  readonly state: ReviewLoopState;
  readonly threshold: ReviewClass;
  readonly maxRounds: number;
  /** The newest round's number. */
  readonly round: number;
  readonly runId: string;
  readonly rounds: readonly ReviewRoundSummary[];
  /** Why the loop ended or is held. */
  readonly reason: ReviewReason | null;
  readonly autoAccept: { readonly requested: boolean; readonly applied: boolean; readonly note: string | null };
  /** The checks the CLI ran on the clean run; null until a loop got that far. */
  readonly verification: ReviewVerification | null;
  readonly updatedAt: string;
}

export interface ReviewLoopView extends ReviewLoopSummary {
  readonly rounds: readonly ReviewRoundView[];
}

export interface ReviewSettingsView {
  readonly enabled: boolean;
  readonly threshold: ReviewClass;
  readonly maxRounds: number;
  /** Whether `review.operator` is set; without it the loop does not start. */
  readonly operatorSet: boolean;
  readonly autoAccept: { readonly requested: boolean };
  readonly reviewer: { readonly provider: string; readonly model: string } | null;
  /** What keeps the loop from starting, naming the key to set; null when it is ready or off. */
  readonly problem: ReviewReason | null;
  /** Runs that began before this are not reviewed. */
  readonly armedAt: string | null;
}

/** The review part of a project snapshot. */
export interface ReviewSnapshotData {
  readonly settings: ReviewSettingsView;
  readonly loops: Readonly<Record<string, ReviewLoopSummary>>;
}

export interface ReviewReportText {
  readonly path: string;
  readonly text: string;
  readonly truncated: boolean;
}

export interface ReviewReportError {
  readonly path: string;
  readonly error: { readonly code: string; readonly message: string };
}

/** `GET /api/projects/:id/tasks/:taskId/review`: the loop of one task with its rounds in full. */
export interface TaskReviewData {
  readonly settings: ReviewSettingsView;
  readonly loop: ReviewLoopView | null;
  /** The report file of each round that has one, by round number. */
  readonly reports: Readonly<Record<string, ReviewReportText | ReviewReportError>>;
}

export interface ReviewStopData {
  readonly stopped: true;
}

export interface ReviewStartData {
  readonly loop: ReviewLoopSummary;
}

/** `GET /api/projects/:id`: the snapshot with the review loop's settings and state. */
export type ProjectSnapshotWithReview = ProjectSnapshotData & { readonly review: ReviewSnapshotData | null };
