import type { Failure } from '../result.js';
import { cliReason, type EngineDeps, type LoopProject } from './ports.js';
import { endedRound } from './loop-model.js';
import type { ReviewRun } from './reviewer.js';
import type { LoopState, Reason, StoredLoop } from './store.js';

/** How often a restart may start the reviewer again for one round. */
export const MAX_ATTEMPTS = 2;
/** A launch the CLI just created may not be in the snapshot yet. */
export const LAUNCH_GRACE_MS = 60_000;
export const ACTIVE_LOOP_STATES: readonly LoopState[] = ['reviewing', 'verifying', 'recording', 'starting', 'awaiting_run', 'applying', 'accepting'];

export type Change = (loop: StoredLoop) => StoredLoop;

/** What a step needs from the engine that holds the loops. */
export interface StepHost {
  readonly deps: EngineDeps;
  get(key: string): StoredLoop | undefined;
  /** Applies the change when the loop is still in one of `from` (the operator may have stopped it meanwhile) and saves it. */
  transition(key: string, from: readonly LoopState[], change: Change): StoredLoop | undefined;
  setRun(key: string, run: ReviewRun | undefined): void;
  hasRun(key: string): boolean;
}

export interface Ctx {
  readonly host: StepHost;
  readonly project: LoopProject;
  readonly key: string;
}

export function iso(host: StepHost): string {
  return host.deps.now().toISOString();
}

/** Ends the loop with a reason; the newest round, if it was still working, ends with it. */
export function endLoop(host: StepHost, key: string, state: Extract<LoopState, 'failed' | 'stopped' | 'limit' | 'clean' | 'reviewed' | 'accepted'>, reason: Reason | null): void {
  const now = iso(host);
  host.transition(key, ACTIVE_LOOP_STATES, (loop) => ({ ...endedRound(loop, state === 'stopped' ? 'stopped' : 'failed', state === 'stopped' ? null : reason, now), state, reason }));
}

export function failure(error: Failure): Reason {
  return cliReason(error);
}


export function taskOf(project: LoopProject, taskId: string): ReturnType<LoopProject['snapshot']>['tasks'][number] | undefined {
  return project.snapshot().tasks.find((task) => task.id === taskId);
}
