// The wire shapes of the HTTP API, shared by the daemon and the page.
//
// This file has no value imports (one type import, of the review loop's wire shapes) and is a declaration file on purpose: the page is
// compiled by its own project into dist/web/, and a declaration file is not an
// emitted source, so neither project grows a stray output file or a Node import.
// Import it with `import type` only.

import type { ReviewSnapshotData } from './review-contract.js';

export type Json = Record<string, unknown>;

export interface TaskApproval {
  readonly by: string;
  readonly reason: string;
  readonly approvedAt: string;
  /** The CLI's freshness flag: false when the approved inputs changed since. */
  readonly current: boolean;
}

export interface TaskReview {
  readonly verdict: string;
  readonly by: string;
  readonly reviewedAt: string;
  /** Set by the CLI for an accepted review only. */
  readonly current: boolean | null;
  readonly appliedFromRun: { readonly runId: string; readonly identical: boolean | null } | null;
}

export interface TaskApplied {
  readonly runId: string;
  readonly appliedAt: string;
  readonly files: number;
}

export interface TaskClosure {
  readonly kind: string;
  readonly by: string;
  readonly reason: string;
  readonly closedAt: string;
  readonly supersededBy: string[];
}

/** What one check of an independent verification did. `tail` is the end of its output, bounded by the CLI and cut again here. */
export interface TaskVerificationCheck {
  readonly id: string;
  /** `passed`, `failed`, `timed_out` or `cancelled`. Kept as text so a new CLI outcome shows up. */
  readonly outcome: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly truncated: boolean;
  readonly tail: string;
}

/**
 * The newest `tinysdd task verify` of one run (#250): the task's approved checks run by the CLI against the run's
 * retained candidate, not by the worker. `current` says it still describes the candidate, the checks and the approval.
 */
export interface TaskVerification {
  readonly verificationId: string;
  readonly runId: string;
  readonly status: 'passed' | 'failed';
  readonly verifiedAt: string;
  readonly current: boolean;
  /** Why it is not current: `approval`, `checks` and/or `candidate`. */
  readonly staleReasons: readonly string[];
  readonly checks: readonly TaskVerificationCheck[];
}

/**
 * What a product manager reads of a task brief, taken from the file without a model: `operator` is the brief's
 * "For the operator" section as written (markdown), `outcome` the first paragraph of "Outcome and boundaries".
 */
export interface TaskSummary {
  readonly source: 'operator' | 'outcome';
  /** Markdown: what gets built. */
  readonly built: string;
  /** Markdown: when it is done; only an operator section has it. */
  readonly doneWhen: string | null;
}

export interface Task {
  readonly id: string;
  readonly feature: string | null;
  /** The path of the brief file, relative to the project. */
  readonly brief: string;
  /**
   * The first Markdown heading of the brief (else its first non-empty line), at most 120
   * characters; null when the brief cannot be read. Added by the daemon, not printed by the CLI.
   */
  readonly title: string | null;
  /** From the brief, added by the daemon like `title`; null when the brief cannot be read or has neither section. */
  readonly summary: TaskSummary | null;
  /**
   * `ready`, `blocked`, `pending_approval`, `stale_approval`, `stale`,
   * `accepted`, or a closure kind (`closed`, `superseded`). Kept as text so a
   * new CLI status shows up instead of failing the whole read.
   */
  readonly status: string;
  /** Position in the dependency order, from 1. */
  readonly order: number;
  readonly dependsOn: string[];
  readonly dependents: string[];
  readonly blockedBy: string[];
  readonly allow: string[];
  readonly protect: string[];
  readonly worker: string | null;
  readonly workerReason: string | null;
  readonly approval: TaskApproval | null;
  readonly review: TaskReview | null;
  readonly applied: TaskApplied | null;
  readonly closure: TaskClosure | null;
  /** The newest verification of each run that has one; none for a run without one (absent, not failed). */
  readonly verifications: readonly TaskVerification[];
  /** The task object exactly as the CLI printed it, including fields not typed here. */
  readonly raw: Json;
}

/** What the project's config says about a worker; the daemon reads only these two values. */
export interface WorkerInfo {
  readonly provider: string;
  readonly model: string;
  /** True for the worker the project's `defaultWorker` names: the one a task without a worker of its own gets. */
  readonly isDefault?: boolean;
}

export interface NextAction {
  readonly action: string;
  readonly taskId: string;
}

/** A token count, or the CLI's literal 'UNKNOWN' when not every source reported it. */
export type UsageValue = number | 'UNKNOWN';

export interface UsageMetrics {
  readonly input: UsageValue;
  readonly output: UsageValue;
  readonly reasoning: UsageValue;
  readonly cacheRead: UsageValue;
  readonly cacheWrite: UsageValue;
  readonly totalTokens: UsageValue;
  /** What is known when a value is UNKNOWN; null where nothing was observed. */
  readonly knownSubtotals: Readonly<Record<string, number | null>>;
  readonly missing: string[];
  readonly raw: Json;
}

export interface UsageTotals {
  /** Strong-model phases recorded with `usage record`. */
  readonly frontier: UsageMetrics;
  /** Worker runs. */
  readonly local: UsageMetrics;
}

/**
 * Derived from the files of a launch, like `worker status`:
 * `starting` (no pid yet), `running`, `stopping`, `finished`, or
 * `interrupted` (launcher gone without a result).
 */
export type LaunchState = 'starting' | 'running' | 'stopping' | 'finished' | 'interrupted';

export interface Launch {
  readonly id: string;
  readonly task: string;
  readonly worker: string;
  readonly state: LaunchState;
  readonly pid: number | null;
  readonly startedAt: string;
  /** From the mtime of result.json when read from disk; null from `worker status`, which has no such field. */
  readonly finishedAt: string | null;
  /** From result.json; while the launch works, the run folder of the same task that began after it (a match, not a record), or null before it appears. */
  readonly runId: string | null;
  /** Worker outcome, for example `completed`; null while running or when the launcher failed before a run. */
  readonly outcome: string | null;
  readonly stopRequestedAt: string | null;
  /** The launcher's own error code when result.json is `{ ok: false }`. */
  readonly errorCode: string | null;
  /** The launcher's own message for that error, as printed. */
  readonly errorMessage: string | null;
  readonly raw: { readonly request: Json; readonly result: Json | null };
}

/** The acceptance state of a feature, from `usage report`. */
export interface FeatureAcceptance {
  readonly accepted: boolean;
  readonly stale: boolean;
  readonly eligible: boolean;
}

/** The state-changing actions of the page; each is one `tinysdd` command. */
export type ActionName = 'approve' | 'start' | 'stop' | 'apply' | 'verify' | 'review' | 'accept-feature' | 'go' | 'ok' | 'send-back';

/** The answer of an action route: what ran, never what the CLI printed beyond its warnings. */
export interface ActionData {
  readonly action: ActionName;
  readonly taskId: string | null;
  /** The launch `start` created, or the launch `stop` was sent to. */
  readonly launchId: string | null;
  /** The CLI's own warnings, for example about the worker's qualification. */
  readonly warnings: readonly string[];
  /** For `go`, `ok` and `send-back`: the CLI steps this request ran, in order; a step that was already done is not in the list. */
  readonly steps?: readonly ActionName[];
}

export interface ErrorBody {
  readonly code: string;
  readonly message: string;
  /** Present when the TinySDD CLI itself refused: its own code and message, unchanged. */
  readonly cli?: { readonly code: string; readonly message: string };
}

export type Envelope<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: ErrorBody };

export interface SessionData {
  readonly authenticated: boolean;
  /** When this daemon process started. A page that sees another value than it first saw was loaded from an earlier daemon. */
  readonly startedAt?: string;
}

export interface ProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly available: boolean;
  /** Present when the project is not available. */
  readonly reason?: ErrorBody;
  readonly counts: Readonly<Record<string, number>>;
  readonly refreshedAt: string | null;
}

export interface ProjectListData {
  readonly projects: readonly ProjectSummary[];
}

export interface SnapshotError {
  readonly part: 'tasks' | 'launches' | 'usage';
  readonly failure: ErrorBody;
  readonly at: string;
}

export interface ProjectSnapshotData {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly tasks: readonly Task[];
  readonly next: NextAction | null;
  readonly launches: readonly Launch[];
  /** The workers of the project config by name, from `config show`; empty when it could not be read. */
  readonly workers: Readonly<Record<string, WorkerInfo>>;
  /** Usage totals per feature that has tasks. */
  readonly usage: Readonly<Record<string, UsageTotals>>;
  readonly features: Readonly<Record<string, FeatureAcceptance>>;
  readonly refreshedAt: string | null;
  readonly lastError: SnapshotError | null;
  /** The id of the newest event at the time of the read. */
  readonly eventId: number;
  /** The review loop's settings and state (#246); null when the daemon has none for this project. */
  readonly review?: ReviewSnapshotData | null;
}

export interface TaskFileText {
  readonly path: string;
  readonly text: string;
  /** True when the file is longer than the API's limit and `text` is its start. */
  readonly truncated: boolean;
}

export interface TaskFileError {
  readonly path: string;
  readonly error: ErrorBody;
}

export type TaskFileView = TaskFileText | TaskFileError;

export interface TaskDetailData {
  readonly task: Task;
  readonly files: {
    readonly brief: TaskFileView | null;
    readonly context: TaskFileView | null;
    readonly checks: TaskFileView | null;
  };
}

/** The `data` of a `snapshot` event of the events stream. */
export interface SnapshotEventData {
  readonly id: number;
  readonly parts: readonly string[];
  readonly at: string;
}

/** One normalized event of a worker run, as `tinysdd worker events` prints it. */
export type RunEvent =
  | { readonly index: number; readonly time: string | null; readonly kind: 'assistant_text' | 'reasoning'; readonly text: string; readonly truncated: boolean }
  | { readonly index: number; readonly time: string | null; readonly kind: 'tool_call'; readonly tool: string; readonly path: string | null }
  | { readonly index: number; readonly time: string | null; readonly kind: 'tool_result'; readonly tool: string; readonly ok: boolean; readonly text: string; readonly truncated: boolean }
  | {
      readonly index: number;
      readonly time: string | null;
      readonly kind: 'check_run';
      readonly checkId: string | null;
      readonly run: number | null;
      readonly exitCode: number | null;
      readonly timedOut: boolean;
      readonly passed: boolean;
      readonly text: string;
      readonly truncated: boolean;
    }
  | {
      readonly index: number;
      readonly time: string | null;
      readonly kind: 'usage';
      readonly input: number | null;
      readonly output: number | null;
      readonly reasoning: number | null;
      readonly totalTokens: number | null;
    }
  | { readonly index: number; readonly time: string | null; readonly kind: 'outcome'; readonly outcome: string }
  | { readonly index: number; readonly time: string | null; readonly kind: 'other'; readonly type: string };

/** One page of a run's events; `after` of the next request is `nextCursor`. */
export interface RunEventsPage {
  readonly runId: string;
  readonly runner: string;
  readonly events: readonly RunEvent[];
  readonly nextCursor: number;
  readonly hasMore: boolean;
  /** The run has a result and every event was sent. */
  readonly complete: boolean;
  readonly outcome: string | null;
}

export interface RunLimits {
  readonly maxToolCalls: number | null;
  readonly maxCheckRuns: number | null;
  readonly timeoutMs: number | null;
}

/**
 * What the run directory retains about a run. A null is a value the run did
 * not record, never a guess. `startedAt` is the time in the run id.
 */
export interface RunInfoData {
  readonly runId: string;
  readonly taskId: string | null;
  readonly startedAt: string | null;
  readonly runner: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  /** Only when the run was started with a worker selection record. */
  readonly worker: string | null;
  readonly limits: RunLimits;
  /** From result.json; null while the run has none. */
  readonly outcome: string | null;
  /** Time the worker process ran, from result.json; null while running. */
  readonly durationMs: number | null;
}

/** The `data` of a `complete` event of a run stream. */
export interface RunCompleteData {
  readonly runId: string;
  readonly outcome: string | null;
}

/** The `data` of a `problem` event of a run stream: reading the events failed, the stream goes on. */
export interface RunProblemData {
  readonly code: string;
  readonly message: string;
}

/**
 * What a folder is, as far as starting a project there goes:
 * `outside_roots` (the page may not use it), `missing`, `not_a_directory`, `registered`,
 * `no_git` (a folder without a git work tree), `not_initialised` (no `.tinysdd/config.json`),
 * `config_invalid` (`tinysdd config validate` refuses it), `ready` (can be registered).
 */
export type SetupState = 'outside_roots' | 'missing' | 'not_a_directory' | 'registered' | 'no_git' | 'not_initialised' | 'config_invalid' | 'ready';

export interface SetupInspection {
  /** The real path every later step uses. For `outside_roots` it is the path as sent. */
  readonly path: string;
  readonly state: SetupState;
  /** One sentence that says what was found and what to do. */
  readonly message: string;
  /** The code behind the state: the CLI's own for `config_invalid`, else null. */
  readonly code: string | null;
  /** Set for `registered`. */
  readonly projectId: string | null;
  /** The folder name, the default project name. */
  readonly suggestedName: string;
}

/** A model profile `tinysdd models` lists, with the model route a worker is configured with. */
export interface SetupProfile {
  readonly id: string;
  /** What `init --model` takes, and the profile is matched on. */
  readonly route: string;
  readonly status: string | null;
  readonly contextWindow: number | null;
  /** Headline pass@1 of the profile's benchmark, 0..1. */
  readonly pass1: number | null;
}

export interface SetupOptionsData {
  readonly profiles: readonly SetupProfile[];
  /** The CLI's own warnings, for example that no profile registry is installed. */
  readonly warnings: readonly string[];
}

export interface SetupInitData {
  readonly configCreated: boolean;
  /** The profile `init` selected, if a worker was configured. */
  readonly profile: string | null;
  readonly inspection: SetupInspection;
}

export interface SetupRegisterData {
  readonly project: { readonly id: string; readonly name: string; readonly path: string };
}

/** One provider of Pi's `models.json`: its name and the ids of its models. Nothing else of the file is ever sent. */
export interface PiProvider {
  readonly id: string;
  readonly models: readonly string[];
}

export interface PiModelsData {
  readonly providers: readonly PiProvider[];
}

/** The `data` of `GET /api/projects/:id/files`: suggestions for a path field. */
export interface FileSuggestionsData {
  /** Project-relative paths, at most 20: the task's review-loop reports (newest round first), other files under `docs/reviews/`, then the rest. */
  readonly files: readonly string[];
  /** The walk hit its bound, or more files match than are listed. */
  readonly truncated: boolean;
  /** The newest review-loop report of the task given as `task`, whatever the query; null when there is none. */
  readonly latestReport: string | null;
}
