import type { ProjectSnapshotData } from '../../src/api/contract.js';
import { featureCard, taskCard, type CardSpec } from './card-spec.js';
import { forcedStarts } from './card-state.js';
import { ensureChange } from './change-summary.js';
import { runToAccept } from './facts-model.js';
import { scopedView } from './feature-parts.js';
import { loopOf } from './review-model.js';
import { stageOf } from './stage-model.js';
import { turnItems } from './turn.js';

/** The cards the operator is asked about for the parts of one feature (or of none), in the order of urgency. */
export function specsOf(snapshot: ProjectSnapshotData, feature: string | null): CardSpec[] {
  const scoped = scopedView(snapshot, feature);
  return turnItems(scoped, forcedStarts(snapshot.id)).flatMap((item) => {
    if (item.taskId === null) {
      return featureCard(snapshot.id, scoped, item) ?? [];
    }
    const task = scoped.tasks.find((candidate) => candidate.id === item.taskId);
    return task === undefined ? [] : [taskCard(snapshot.id, scoped, item, task)];
  });
}

/** Starts reading the size of the change for every part that waits for the operator's OK. */
export function readChanges(snapshot: ProjectSnapshotData): void {
  for (const task of snapshot.tasks) {
    if (stageOf(snapshot, task).step === 'accept') {
      ensureChange(snapshot.id, runToAccept(snapshot, task, loopOf(snapshot, task.id)));
    }
  }
}
