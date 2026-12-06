import type { LoopProject } from '../review/ports.js';
import type { DocName } from '../tinysdd/change-types.js';
import type { ReviewRun } from '../review/reviewer.js';
import type { FeatureDeps } from './ports.js';
import { lastRound, withReview, withWriter } from './model.js';
import { isActiveDocState, type DocLoopState, type Reason, type StoredDocLoop, type StoredFeature } from './store.js';

/** How often a restart may start the writer, or the reviewer, again for one round. */
export const MAX_ATTEMPTS = 2;

const SEPARATOR = '\u0000';

export function featureKey(projectId: string, featureId: string): string {
  return `${projectId}${SEPARATOR}${featureId}`;
}

export function runKey(key: string, doc: DocName): string {
  return `${key}${SEPARATOR}${doc}`;
}

export type Change = (loop: StoredDocLoop) => StoredDocLoop;

/** What a step needs from the engine that holds the features. */
export interface FeatureHost {
  readonly deps: FeatureDeps;
  get(key: string): StoredFeature | undefined;
  /** Applies the change when the loop is still in one of `from` (the operator may have stopped it meanwhile) and saves it. */
  transition(key: string, doc: DocName, from: readonly DocLoopState[], change: Change): StoredDocLoop | undefined;
  /** Replaces the feature record (a recorded version, say) and saves it. */
  update(key: string, change: (feature: StoredFeature) => StoredFeature): StoredFeature | undefined;
  setRun(runKey: string, run: ReviewRun | undefined): void;
  hasRun(runKey: string): boolean;
}

export interface Ctx {
  readonly host: FeatureHost;
  readonly project: LoopProject;
  readonly key: string;
  readonly featureId: string;
  readonly doc: DocName;
}

export function iso(host: FeatureHost): string {
  return host.deps.now().toISOString();
}

export function loopOf(ctx: Ctx): StoredDocLoop | undefined {
  return ctx.host.get(ctx.key)?.docs[ctx.doc];
}

const ACTIVE: readonly DocLoopState[] = ['writing', 'reviewing'];

/** Ends the loop with a reason; the phase of the newest round that was still working ends with it. */
export function endLoop(ctx: Ctx, state: Extract<DocLoopState, 'failed' | 'stopped' | 'limit' | 'clean'>, reason: Reason | null): void {
  const now = iso(ctx.host);
  ctx.host.transition(ctx.key, ctx.doc, ACTIVE, (loop) => {
    const round = lastRound(loop);
    const phase = state === 'stopped' ? 'stopped' : 'failed';
    const failure = state === 'stopped' ? null : reason;
    let next: StoredDocLoop = { ...loop, state, reason };
    if (loop.state === 'writing' && round.writer.state === 'running') {
      next = withWriter(next, { state: phase, finishedAt: now, failure });
    } else if (loop.state === 'reviewing' && (round.review.state === 'reviewing' || round.review.state === 'pending')) {
      next = withReview(next, { state: phase, finishedAt: now, failure });
    }
    return next;
  });
}

export function isActiveLoop(loop: StoredDocLoop | undefined): boolean {
  return loop !== undefined && isActiveDocState(loop.state);
}
