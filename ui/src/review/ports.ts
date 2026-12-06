import type { HarnessFactory } from '../conversations/harness.js';
import type { ProjectRef } from '../projects/validate.js';
import type { Failure, Result } from '../result.js';
import type { ActionData } from '../api/contract.js';
import type { ApplyRequest, ReviewRequest, StartRequest, VerifyRequest } from '../tinysdd/action-args.js';
import type { VerifyResult } from '../tinysdd/types.js';
import type { ProjectSnapshot } from '../tinysdd/snapshot.js';
import type { ReviewConfig, ReviewerConfig } from './settings.js';

/** The commands the loop may run, each the CLI's own; the CLI decides. */
export interface LoopClient {
  startWorker(projectPath: string, request: StartRequest): Promise<Result<ActionData>>;
  applyRun(projectPath: string, request: ApplyRequest): Promise<Result<ActionData>>;
  /** Runs the task's approved checks against the run's candidate, independently of the worker; it changes no task state. */
  verifyRun(projectPath: string, request: VerifyRequest): Promise<Result<VerifyResult>>;
  reviewTask(projectPath: string, request: ReviewRequest): Promise<Result<ActionData>>;
}

/** One registered, readable project, as far as the loop needs it. */
export interface LoopProject {
  readonly ref: ProjectRef;
  snapshot(): ProjectSnapshot;
  /** Reads the project again; resolves when the snapshot is current. */
  refresh(): Promise<void>;
  /** Tells whoever follows the project that the loop's state changed (the review loop by default, or the document loop). */
  announce(part?: 'reviews' | 'features'): void;
  /** Calls the listener whenever the project's snapshot changed; returns the way to stop. */
  subscribe(listener: () => void): () => void;
}

export interface LoopProjects {
  list(): readonly LoopProject[];
  get(id: string): LoopProject | undefined;
}

export interface EngineDeps {
  readonly dataDir: string;
  readonly client: LoopClient;
  readonly projects: LoopProjects;
  readonly factory: HarnessFactory;
  /** The reviewer's system prompt addition. */
  readonly promptFile: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly config: { readonly reviewer: ReviewerConfig; readonly review: ReviewConfig };
  readonly now: () => Date;
  readonly announce: (line: string) => void;
  /** Overrides the reviewer's time limit; for tests. */
  readonly reviewTimeoutMs?: number;
}

export function cliReason(error: Failure): { readonly code: string; readonly message: string } {
  return error.cli === undefined ? { code: error.code, message: error.message } : { code: error.cli.code, message: error.cli.message };
}
