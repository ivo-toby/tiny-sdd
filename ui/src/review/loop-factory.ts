import type { Launch, Task } from '../tinysdd/types.js';
import type { ProjectSnapshot } from '../tinysdd/snapshot.js';
import { isRetired } from '../tinysdd/launch-state.js';
import { newRound } from './loop-model.js';
import { delegatedLabel, type EffectiveReview, type EffectiveReviewer } from './settings.js';
import type { StoredLoop } from './store.js';

export interface Candidate {
  readonly task: Task;
  readonly launch: Launch;
  readonly runId: string;
}

function completed(launch: Launch): string | null {
  return launch.state === 'finished' && launch.outcome === 'completed' && launch.errorCode === null ? launch.runId : null;
}

function reviewable(task: Task | undefined, launch: Launch): task is Task {
  if (task?.status !== 'ready' || task.applied !== null || isRetired(task)) {
    return false;
  }
  return task.review === null || Date.parse(task.review.reviewedAt) < Date.parse(launch.startedAt);
}

/** The newest completed launch of each task that began after the loop was armed, whose task is ready and untouched, and that has no loop yet. */
export function candidates(snapshot: ProjectSnapshot, armedAt: string, hasLoop: (taskId: string) => boolean): Candidate[] {
  const found = new Map<string, Candidate>();
  const newestFirst = [...snapshot.launches].sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt));
  for (const launch of newestFirst) {
    const runId = completed(launch);
    const task = snapshot.tasks.find((item) => item.id === launch.task);
    const fresh = Date.parse(launch.startedAt) >= Date.parse(armedAt);
    if (runId !== null && fresh && !found.has(launch.task) && !hasLoop(launch.task) && reviewable(task, launch)) {
      found.set(launch.task, { task, launch, runId });
    }
  }
  return [...found.values()];
}

export function modelName(reviewer: EffectiveReviewer): string {
  return `${reviewer.provider}/${reviewer.model}`;
}

export interface LoopSettings {
  readonly review: EffectiveReview;
  readonly reviewer: EffectiveReviewer;
  readonly operator: string;
}

/** The loop that starts by itself after a finished run. */
export function autoLoop(projectId: string, candidate: Candidate, settings: LoopSettings, now: string): StoredLoop {
  const { task, launch, runId } = candidate;
  return {
    schemaVersion: 1,
    projectId,
    taskId: task.id,
    mode: 'loop',
    state: 'reviewing',
    threshold: settings.review.threshold,
    maxRounds: settings.review.maxRounds,
    label: delegatedLabel(settings.operator),
    worker: launch.worker,
    runId,
    launchId: launch.id,
    lastSeenReviewAt: task.review?.reviewedAt ?? null,
    intentAt: null,
    rounds: [newRound(1, runId, modelName(settings.reviewer), now)],
    reason: null,
    autoAcceptRequested: settings.review.autoAccept,
    autoAccept: null,
    createdAt: now,
    updatedAt: now,
  };
}

export interface ManualInput {
  readonly projectId: string;
  readonly task: Task | undefined;
  readonly taskId: string;
  readonly runId: string;
  readonly review: EffectiveReview;
  readonly reviewer: EffectiveReviewer;
}

/** A review the operator asked for: one more round on the task's record, ending at `reviewed`. */
export function manualLoop(input: ManualInput, existing: StoredLoop | undefined, now: string): StoredLoop {
  const rounds = existing?.rounds ?? [];
  return {
    schemaVersion: 1,
    projectId: input.projectId,
    taskId: input.taskId,
    mode: 'manual',
    state: 'reviewing',
    threshold: input.review.threshold,
    maxRounds: input.review.maxRounds,
    label: '',
    worker: null,
    runId: input.runId,
    launchId: null,
    lastSeenReviewAt: input.task?.review?.reviewedAt ?? null,
    intentAt: null,
    rounds: [...rounds, newRound((rounds.at(-1)?.n ?? 0) + 1, input.runId, modelName(input.reviewer), now)],
    reason: null,
    autoAcceptRequested: false,
    autoAccept: null,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}
