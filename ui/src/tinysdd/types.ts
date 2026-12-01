import type { Json } from './reader.js';
import type { NextAction, Task, TaskVerification, UsageTotals } from '../api/contract.js';

// The shapes the page also reads live in the API contract; this file re-exports them.
export type {
  FeatureAcceptance,
  RunCompleteData,
  RunEvent,
  RunEventsPage,
  RunInfoData,
  RunLimits,
  RunProblemData,
  Launch,
  LaunchState,
  NextAction,
  Task,
  TaskApplied,
  TaskApproval,
  TaskClosure,
  TaskReview,
  TaskVerification,
  TaskVerificationCheck,
  UsageMetrics,
  UsageTotals,
  UsageValue,
  WorkerInfo,
} from '../api/contract.js';
export type { Json };

/** What `task verify` answers: the recorded verification, passed or failed (a failed one still printed its result). */
export interface VerifyResult {
  readonly verification: TaskVerification;
}

export interface StatusData {
  readonly feature: string | null;
  readonly tasks: Task[];
  readonly raw: Json;
}

export interface NextData extends StatusData {
  readonly next: NextAction | null;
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
