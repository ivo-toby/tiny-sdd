import type { Json } from './reader.js';

export type { Json };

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

export interface Task {
  readonly id: string;
  readonly feature: string | null;
  readonly brief: string;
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
  /** The task object exactly as the CLI printed it, including fields not typed here. */
  readonly raw: Json;
}

export interface NextAction {
  readonly action: string;
  readonly taskId: string;
}

export interface StatusData {
  readonly feature: string | null;
  readonly tasks: Task[];
  readonly raw: Json;
}

export interface NextData extends StatusData {
  readonly next: NextAction | null;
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

export interface FeatureReport {
  readonly feature: string;
  readonly accepted: boolean;
  readonly stale: boolean;
  readonly eligible: boolean;
  readonly generatedAt: string;
  readonly totals: UsageTotals;
  readonly raw: Json;
}

export type UsageReport = FeatureReport;

export interface PhaseEntry {
  readonly configured: boolean;
  /** `pending`, `entered`, an approval decision, or `stale`. */
  readonly status: string;
  readonly staleReasons: string[];
  readonly raw: Json;
}

export interface PhaseStatus {
  readonly feature: string;
  readonly phases: Readonly<Record<string, PhaseEntry>>;
  readonly raw: Json;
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
  readonly runId: string | null;
  /** Worker outcome, for example `completed`; null while running or when the launcher failed before a run. */
  readonly outcome: string | null;
  readonly stopRequestedAt: string | null;
  /** The launcher's own error code when result.json is `{ ok: false }`. */
  readonly errorCode: string | null;
  readonly raw: { readonly request: Json; readonly result: Json | null };
}
