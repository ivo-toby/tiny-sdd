import type { ReviewLoopState, ReviewLoopSummary } from '../../src/api/review-contract.js';
import type { ProjectView } from './model.js';

const ACTIVE: readonly ReviewLoopState[] = ['reviewing', 'recording', 'starting', 'awaiting_run', 'applying', 'accepting'];

/** The loop of a task, if the project has one. */
export function loopOf(view: Pick<ProjectView, 'review'>, taskId: string): ReviewLoopSummary | undefined {
  const loops = view.review?.loops;
  return loops !== undefined && Object.hasOwn(loops, taskId) ? loops[taskId] : undefined;
}

/** A loop that is working: the daemon does the next step by itself. */
export function isLoopActive(loop: ReviewLoopSummary): boolean {
  return ACTIVE.includes(loop.state);
}

/** The loop ended in a way that waits for the operator. */
export function isLoopHeld(loop: ReviewLoopSummary): boolean {
  return loop.mode === 'loop' && (loop.state === 'clean' || loop.state === 'limit' || loop.state === 'failed');
}

const revising = (): string => 'revision running';
const accepting = (): string => 'accepting';

const LABELS: Readonly<Record<ReviewLoopState, (round: number) => string | null>> = {
  reviewing: (round) => `in review, round ${String(round)}`,
  recording: revising,
  starting: revising,
  awaiting_run: revising,
  applying: accepting,
  accepting: accepting,
  clean: () => 'review clean: accept',
  limit: () => 'round limit reached',
  failed: () => 'review failed',
  accepted: () => null,
  stopped: () => null,
  reviewed: () => null,
};

/** The short words of the overview row; null when the loop has nothing to say (stopped, by hand, accepted). */
export function loopLabel(loop: ReviewLoopSummary): string | null {
  return loop.mode === 'manual' ? null : LABELS[loop.state](loop.round);
}

/** How many rounds ran, in words: "1 round", "3 rounds". */
export function roundsWord(count: number): string {
  return `${String(count)} ${count === 1 ? 'round' : 'rounds'}`;
}
