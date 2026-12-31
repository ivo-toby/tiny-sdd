// The wire shapes of the document loop (#257): the Features list and the Document view, shared by the daemon and the page.
// A declaration file, imported with `import type` only.
// Every text in it that came from a model, from the operator or from a file is untrusted; the page sets it as text only.

import type { ProjectSnapshotData } from './contract.js';
import type { InterviewView } from './interview-contract.js';
import type { ReviewClass, ReviewReason } from './review-contract.js';

export type DocName = 'brief' | 'design' | 'slices';

/** The CLI's state of a document. `stale`: it changed after it was approved. `skipped`: only the design can be. */
export type DocState = 'missing' | 'draft' | 'approved' | 'stale' | 'skipped';

/**
 * Where a document's loop is. Active: `writing`, `reviewing`. Ended, and waiting for the operator: `clean` (nothing at or above the threshold),
 * `limit` (the round limit is reached and findings at or above the threshold are left), `failed` (`reason` says why), `stopped` (by the operator).
 */
export type FeatureLoopState = 'writing' | 'reviewing' | 'clean' | 'limit' | 'failed' | 'stopped';

/** A refusal or failure as a code and a message; `paths` is set when the writer wrote outside `changes/<id>/` (`FEATURE_OUTSIDE_WRITE`). */
export interface FeatureReason {
  readonly code: string;
  readonly message: string;
  readonly paths: readonly string[] | null;
}

/** `ok: false` says which code the action would be refused with, so the page can disable the button and show why. */
export type Allowed = { readonly ok: true } | { readonly ok: false; readonly code: string; readonly message: string };

/** Whether the CLI of the daemon has the `change` commands. While `ok` is false every feature route answers `TINYSDD_CHANGE_UNSUPPORTED`. */
export interface FeatureSupport {
  readonly ok: boolean;
  readonly binary: { readonly path: string; readonly version: string };
  /** The `change` subcommands the loop needs and the CLI does not list. */
  readonly missing: readonly string[];
  readonly message: string | null;
}

export interface FeatureModel {
  readonly provider: string;
  readonly model: string;
}

/** What a run would use now, and what keeps it from starting (the named setting to fix). */
export interface FeatureSettingsView {
  /** The controller model; it writes. */
  readonly writer: FeatureModel | null;
  /** `documentReviewer`; there is no fallback to `reviewer`. */
  readonly reviewer: FeatureModel | null;
  /** `review.threshold` and `review.maxRounds`: findings of class P0 to the threshold go back to the writer. */
  readonly threshold: ReviewClass;
  readonly maxRounds: number;
  /** `review.maxQuestions`: the most questions an interview asks before it ends by itself. */
  readonly maxQuestions: number;
  /** For example `DOCUMENT_REVIEWER_NOT_CONFIGURED`, `CONTROLLER_NOT_CONFIGURED`, `FEATURE_SAME_MODEL`; null when a run can start. */
  readonly problem: ReviewReason | null;
}

export type FeatureStep = 'start' | 'writing' | 'reviewing' | 'approve' | 'limit' | 'failed' | 'stopped' | 'register' | 'run_tasks' | 'accepted' | 'invalid';

/** Which step waits for whom. */
export interface FeatureWaits {
  readonly who: 'operator' | 'writer' | 'reviewer' | 'nobody';
  readonly step: FeatureStep;
  readonly doc: DocName | null;
  /** One line for the list. */
  readonly text: string;
}

/**
 * What model turns used, as the models reported it. `known` counts the turns with numbers; `unknown` the turns whose model reported none:
 * those are not in the sums, and the page says so instead of showing zero. `costUsd` is the models' own estimate and is null when no turn
 * of the sum reported one.
 */
export interface UseFigures {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  /** False when at least one turn in the sum came from a backend that does not report cache activity; its cache figures are unknown, not zero. */
  readonly cacheObserved: boolean;
  readonly costUsd: number | null;
  readonly known: number;
  readonly unknown: number;
}

/** The use of the two turns of one check round; null for a turn that was not run or left no record. */
export interface RoundUseView {
  readonly writer: UseFigures | null;
  readonly reviewer: UseFigures | null;
}

/** What one document's step used (#273). `unlisted` counts the turns that are not in the project's usage list because the ledger write failed. */
export interface DocumentUsageView {
  readonly total: UseFigures | null;
  /** The interviewer's turns that led to the brief; on the brief only. */
  readonly interview: UseFigures | null;
  /** The writer's answers to comments. */
  readonly comments: UseFigures | null;
  readonly unlisted: number;
}

export interface FindingCounts {
  /** In the newest reviewed round: findings of class P0 to the threshold (a validator refusal counts as one). */
  readonly aboveThreshold: number;
  readonly belowThreshold: number;
  /** Below the threshold and neither sent to the writer nor left. */
  readonly belowOpen: number;
}

export interface OpenQuestions {
  /** Comment threads that wait for an answer or a decision. */
  readonly threads: number;
  /** Entries of `openDecisions` in the slice files; the validator refuses a plan that has any. */
  readonly decisions: number;
  readonly total: number;
}

export interface FeatureDocBrief {
  readonly state: DocState;
  readonly digest: string | null;
  readonly loop: FeatureLoopState | null;
}

export interface FeatureSummary {
  readonly id: string;
  readonly title: string | null;
  /** False for a change the CLI could not read; then `error` says why and the rest is empty. */
  readonly valid: boolean;
  readonly error: FeatureReason | null;
  /** `idea`, `brief`, `design`, `slices`, `build` or `accepted` (text, so a new CLI stage shows up). */
  readonly stage: string | null;
  readonly next: string | null;
  readonly accepted: boolean;
  readonly documents: Readonly<Record<DocName, FeatureDocBrief>> | null;
  readonly waits: FeatureWaits;
  /** The models a run would use now, as `provider/model`. */
  readonly models: { readonly writer: string | null; readonly reviewer: string | null };
  /** The document of the current stage: rounds used in its run and the most a run may take; null without a loop. */
  readonly rounds: { readonly doc: DocName; readonly used: number; readonly max: number } | null;
  readonly findings: FindingCounts | null;
  readonly openQuestions: OpenQuestions;
  /** When the folder of the change was made (ISO); the board shows the newest feature of a lane first. Null when it cannot be read. */
  readonly createdAt: string | null;
  /** Everything the feature's model turns used so far (interview, writers, reviewers, comment answers); null before the first. */
  readonly usage: UseFigures | null;
}

/** `GET /api/projects/:id/features`. */
export interface FeaturesData {
  readonly support: FeatureSupport;
  readonly settings: FeatureSettingsView;
  readonly features: readonly FeatureSummary[];
  /** The interviews in progress (no feature yet), oldest first; one that made its feature is not listed (see `DocumentView.interview`). */
  readonly interviews: readonly InterviewView[];
}

export interface FeatureFinding {
  readonly id: string;
  readonly round: number;
  readonly class: ReviewClass;
  readonly file: string | null;
  readonly line: number | null;
  readonly title: string;
  readonly wrong: string;
  readonly expected: string;
  readonly why: string;
  readonly source: 'reviewer' | 'validator';
  readonly aboveThreshold: boolean;
  /** What the operator did with a finding below the threshold; null while undecided (and always null at or above it). */
  readonly decision: 'sent' | 'left' | null;
}

export interface WriterTurnView {
  /** `skipped`: the round reviewed the bytes as they were ("review only"). */
  readonly state: 'running' | 'done' | 'failed' | 'stopped' | 'skipped';
  /** `provider/model`. */
  readonly model: string;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly digestBefore: string | null;
  readonly digestAfter: string | null;
  /** Files of the document whose bytes the turn changed. */
  readonly changed: readonly string[];
  readonly failure: FeatureReason | null;
  /** True while the writer of this round runs and can be watched. */
  readonly live: boolean;
}

export interface ReviewTurnView {
  readonly state: 'pending' | 'reviewing' | 'done' | 'failed' | 'stopped' | 'skipped';
  /** `provider/model`. */
  readonly reviewer: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  /** The digest of the bytes the reviewer was given. */
  readonly digest: string | null;
  readonly verdict: 'clean' | 'findings' | null;
  readonly summary: string | null;
  readonly counts: Readonly<Record<ReviewClass, number>> | null;
  /** `docs/reviews/features/<id>/<doc>-round-<n>.md`; read it with the project file route or in the repository. */
  readonly reportPath: string | null;
  readonly failure: FeatureReason | null;
  readonly live: boolean;
  /** Set when this check only confirmed an earlier one (that round's number): its new findings ask for no round. */
  readonly confirms?: number | null;
}

export interface DocumentRoundView {
  readonly n: number;
  readonly startedAt: string;
  readonly writer: WriterTurnView;
  /** What the CLI's validator said after the writer's turn; a refusal stands in for the review (`review.state` is `skipped`). */
  readonly validation: { readonly ok: boolean; readonly code: string | null; readonly message: string | null } | null;
  readonly review: ReviewTurnView;
  readonly findings: readonly FeatureFinding[];
  /** Findings at or above the threshold, a validator refusal included. */
  readonly blocking: number;
  readonly use: RoundUseView;
}

export interface DocumentLoopView {
  readonly state: FeatureLoopState;
  readonly threshold: ReviewClass;
  /** Rounds the current run may take; "another round" raises it by one over what was used. */
  readonly maxRounds: number;
  /** Rounds of the current run that completed (a failed or stopped round is not counted). */
  readonly used: number;
  readonly instruction: string | null;
  readonly note: string | null;
  readonly reason: FeatureReason | null;
  readonly rounds: readonly DocumentRoundView[];
  /** Findings sent to the writer that wait for its next turn. */
  readonly queued: readonly { readonly round: number; readonly id: string }[];
  readonly updatedAt: string;
}

export interface DocumentFile {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  /** The source text, cut at 256 KiB (`truncated`). Render it as text or Markdown; never as HTML. */
  readonly text: string;
  readonly truncated: boolean;
  readonly error: { readonly code: string; readonly message: string } | null;
}

export interface DocumentVersion {
  /** Counts up from 1 for every digest the daemon saw. */
  readonly n: number;
  readonly digest: string;
  readonly at: string;
  readonly cause: 'observed' | 'writer' | 'proposal';
}

export interface ProposalView {
  readonly id: string;
  readonly file: string;
  /** The text to replace (the writer's, which equals the quote or extends it) and what replaces it. */
  readonly old: string;
  readonly new: string;
  readonly explanation: string;
  /** The document digest the writer saw. "Take it" is refused when the document's digest is not this one. */
  readonly digest: string;
  readonly at: string;
  readonly state: 'proposed' | 'taken' | 'rejected' | 'superseded';
  /** Whether "take it" would be accepted now (digest unchanged, quote occurs exactly once, document not locked); null unless `proposed`. */
  readonly applicable: Allowed | null;
}

export interface ThreadMessageView {
  readonly role: 'operator' | 'writer';
  readonly text: string;
  readonly at: string;
}

/** `open`: waits for the writer to start. `answering`: the writer works. `proposed`: waits for take or reject. `noted`: the writer answered without a change. `taken`, `rejected`, `resolved`: ended. `failed`: see `failure`. */
export type ThreadState = 'open' | 'answering' | 'proposed' | 'noted' | 'taken' | 'rejected' | 'resolved' | 'failed';

export interface ThreadView {
  readonly id: string;
  readonly doc: DocName;
  readonly file: string;
  readonly quote: string;
  readonly digest: string;
  readonly state: ThreadState;
  readonly messages: readonly ThreadMessageView[];
  /** Every proposal, oldest first. */
  readonly proposals: readonly ProposalView[];
  /** The one that waits for a decision, else null. */
  readonly proposal: ProposalView | null;
  readonly failure: FeatureReason | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DocumentActions {
  /** First run of the writer (and review), or a fresh run after a failed or stopped one. */
  readonly start: Allowed;
  /** One more round: the writer revises with what is open, the reviewer looks again. */
  readonly round: Allowed;
  readonly stop: Allowed;
  /** Approve the digest shown. */
  readonly approve: Allowed;
  /** Design only. */
  readonly skip: Allowed;
  /** Slices only: register the tasks. */
  readonly register: Allowed;
  readonly comment: Allowed;
}

export interface FeatureRegistration {
  readonly expected: readonly string[];
  readonly registered: readonly string[];
  readonly complete: boolean;
}

/** `GET /api/projects/:id/features/:feature/documents/:doc`. */
export interface DocumentView {
  readonly feature: { readonly id: string; readonly title: string | null; readonly stage: string; readonly next: string };
  readonly doc: DocName;
  readonly state: DocState;
  /** Pass it to approve exactly as shown; the CLI refuses when the files no longer match it. */
  readonly digest: string | null;
  /** Number of the digest in `versions` (0 when the document has no files yet). */
  readonly version: number;
  readonly approval: { readonly by: string; readonly at: string; readonly digest: string } | null;
  readonly skip: { readonly by: string; readonly at: string; readonly reason: string } | null;
  /** What the CLI would answer to an approval now, with its code and message when it would refuse. */
  readonly approvable: Allowed | null;
  readonly files: readonly DocumentFile[];
  readonly loop: DocumentLoopView | null;
  /** The newest reviewed round's findings below the threshold, with the operator's decision on each. */
  readonly below: readonly FeatureFinding[];
  readonly threads: readonly ThreadView[];
  readonly versions: readonly DocumentVersion[];
  /** True when the document changed after the newest review looked at it. */
  readonly changedSinceReview: boolean;
  readonly actions: DocumentActions;
  readonly settings: FeatureSettingsView;
  readonly registration: FeatureRegistration;
  /** Entries of `openDecisions` in the slice files. */
  readonly openDecisions: number;
  /** The interview that made this feature; set on the brief only, and only for a feature that came from an interview. */
  readonly interview: InterviewView | null;
  readonly usage: DocumentUsageView;
}

/** `GET /api/projects/:id/features/:feature`. */
export interface FeatureDetail {
  readonly support: FeatureSupport;
  readonly summary: FeatureSummary;
  readonly documents: Readonly<Record<DocName, { readonly state: DocState; readonly digest: string | null; readonly version: number; readonly files: readonly { readonly path: string; readonly bytes: number }[]; readonly loop: DocumentLoopView | null; readonly openThreads: number }>>;
  readonly registration: FeatureRegistration;
  readonly acceptance: { readonly by: string; readonly at: string } | null;
  readonly settings: FeatureSettingsView;
  /** Who approved or skipped each document and when (the CLI's own record); the step bar of the feature page says "approved 28 Nov" from it. */
  readonly decisions: Readonly<Record<DocName, { readonly approval: { readonly by: string; readonly at: string } | null; readonly skip: { readonly by: string; readonly at: string; readonly reason: string } | null }>>;
  /** The interview that made this feature, or null for a feature that did not come from one. */
  readonly interview: InterviewView | null;
}

/** The answer of `POST .../features`. */
export interface FeatureCreated {
  readonly id: string;
  readonly title: string;
  readonly stage: string;
}

/** `POST .../approve`, `.../skip-design` and `.../register`. */
export interface FeatureActionData {
  readonly action: 'approve' | 'skip-design' | 'register';
  readonly doc: DocName | null;
  /** `register` only: the tasks registered now and those that already were. */
  readonly registered: readonly string[];
  readonly alreadyRegistered: readonly string[];
  readonly warnings: readonly string[];
  readonly stage: string | null;
}

/** The answer of `POST .../start`, `.../rounds` and the finding decisions. */
export interface FeatureLoopData {
  readonly loop: DocumentLoopView;
}

export interface FeatureStopData {
  readonly stopped: true;
}

/** One entry of the inbox: something about a document that waits for the operator. */
export interface FeatureInboxItem {
  readonly feature: string;
  readonly title: string | null;
  readonly doc: DocName | null;
  /** `approve` (a clean document), `limit`, `failed`, `stopped`, `start` (no document yet), `register`, `proposal` (a proposal waits for take or reject). */
  readonly kind: 'start' | 'approve' | 'limit' | 'failed' | 'stopped' | 'register' | 'proposal';
  readonly text: string;
}

/**
 * The part of the project snapshot that concerns the document loop (`GET /api/projects/:id`, key `documentLoop`; `features` of the same
 * snapshot is the acceptance state per feature and has nothing to do with it). The project's event stream names `features` among the
 * changed parts whenever a loop, a thread or a round changed, so the page reads the snapshot or the feature routes again.
 */
/** From the daemon's own store and its last read of `change list`; no CLI call is made to answer the snapshot. */
/** One feature as the project snapshot lists it (#267): enough for the Inbox to group its cards and for the navigation to count, with no CLI call. */
export interface FeatureIndexEntry {
  readonly id: string;
  readonly title: string | null;
  readonly valid: boolean;
  /** `idea`, `brief`, `design`, `slices`, `build` or `accepted` as the CLI says it; null for a change that cannot be read. */
  readonly stage: string | null;
  readonly accepted: boolean;
  readonly waits: FeatureWaits;
}

export interface FeatureSnapshotData {
  readonly support: FeatureSupport | null;
  readonly waiting: readonly FeatureInboxItem[];
  /** Every change of the last read of `change list`, in the CLI's order. */
  readonly features: readonly FeatureIndexEntry[];
  /** The interviews in progress (no feature yet), oldest first; one of them in the phase `asking` is a card of the Inbox. */
  readonly interviews: readonly InterviewView[];
  /** When `change list` was last read; null before the first read. */
  readonly readAt: string | null;
}

/** `GET /api/projects/:id`: the snapshot with the review loop's and the document loop's parts. */
export type ProjectSnapshotWithFeatures = ProjectSnapshotData & { readonly documentLoop: FeatureSnapshotData | null };
