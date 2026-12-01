import type { HarnessFactory } from '../conversations/harness.js';
import type { ProjectRef } from '../projects/validate.js';
import type { Failure, Result } from '../result.js';
import type { ActionData } from '../api/contract.js';
import type { ApplyRequest, ReviewRequest, StartRequest } from '../tinysdd/action-args.js';
import type { ProjectSnapshot } from '../tinysdd/snapshot.js';
import type { ReviewConfig, ReviewerConfig } from './settings.js';

/** The commands the loop may run, each the CLI's own; the CLI decides. */
export interface LoopClient {
  startWorker(projectPath: string, request: StartRequest): Promise<Result<ActionData>>;
  applyRun(projectPath: string, request: ApplyRequest): Promise<Result<ActionData>>;
  reviewTask(projectPath: string, request: ReviewRequest): Promise<Result<ActionData>>;
}

/** One registered, readable project, as far as the loop needs it. */
export interface LoopProject {
  readonly ref: ProjectRef;
  snapshot(): ProjectSnapshot;
  /** Reads the project again; resolves when the snapshot is current. */
  refresh(): Promise<void>;
  /** Tells whoever follows the project that the loop's state changed. */
  announce(): void;
  /** Calls the listener whenever the project's snapshot changed; returns the way to stop. */
  subscribe(listener: () => void): () => void;
}

export interface LoopProjects {
  list(): readonly LoopProject[];
  get(id: string): LoopProject | undefined;
}

export type ChecksOutcome =
  | { readonly kind: 'passed' }
  | { readonly kind: 'failed'; readonly detail: string }
  | { readonly kind: 'not_run'; readonly detail: string };

/**
 * Running a task's checks independently of the worker. TinySDD has no command for it (worker-observed checks are
 * `acceptanceEvidence: false`), so the daemon's default says it is unavailable and auto-accept never applies.
 */
export interface IndependentChecks {
  /** Whether checks can be run at all, and if not, why. */
  availability(): { readonly available: true } | { readonly available: false; readonly reason: string };
  run(projectPath: string, taskId: string, runId: string): Promise<ChecksOutcome>;
}

export const NO_INDEPENDENT_CHECKS: IndependentChecks = {
  availability: () => ({
    available: false,
    reason:
      'TinySDD has no command that runs a task\'s checks independently of the worker: the checks a worker runs are marked acceptanceEvidence false, and "slice-tests check" needs a slice-test assessment event from a producer model. Without independent checks passing, the loop never accepts by itself.',
  }),
  run: () => Promise.resolve({ kind: 'not_run', detail: 'Independent checks are not available.' }),
};

export interface EngineDeps {
  readonly dataDir: string;
  readonly client: LoopClient;
  readonly projects: LoopProjects;
  readonly factory: HarnessFactory;
  /** The reviewer's system prompt addition. */
  readonly promptFile: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly config: { readonly reviewer: ReviewerConfig; readonly review: ReviewConfig };
  readonly checks: IndependentChecks;
  readonly now: () => Date;
  readonly announce: (line: string) => void;
  /** Overrides the reviewer's time limit; for tests. */
  readonly reviewTimeoutMs?: number;
}

export function cliReason(error: Failure): { readonly code: string; readonly message: string } {
  return error.cli === undefined ? { code: error.code, message: error.message } : { code: error.cli.code, message: error.cli.message };
}
