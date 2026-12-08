import type { Task } from '../../src/api/contract.js';
import { getFeatureDiff } from './diff/api.js';
import { runOfTask } from './diff/subject.js';
import { notify } from './store.js';

/** The size of the changes of one feature: lines added and removed over its parts, and how many files. */
export interface FeatureChangeSize {
  readonly added: number;
  readonly removed: number;
  readonly files: number;
  /** More than one part changed some of the files, so a line can be counted for each part. */
  readonly overlapping: boolean;
}

interface Slot {
  readonly signature: string;
  size: FeatureChangeSize | null;
}

const slots = new Map<string, Slot>();

/** Changes the feature's parts have to show: the run each part was applied or accepted from. A feature without any has no changes to open. */
export function changeSignature(tasks: readonly Task[], feature: string): string {
  return tasks
    .filter((task) => task.feature === feature)
    .flatMap((task) => {
      const run = runOfTask(task);
      return run === null ? [] : [`${task.id}=${run}`];
    })
    .join(',');
}

/** What is known of the feature's changes now; null while it is read, and for a feature without any. */
export function changeSizeOf(projectId: string, feature: string, signature: string): FeatureChangeSize | null {
  const slot = slots.get(`${projectId}|${feature}`);
  return slot?.signature === signature ? slot.size : null;
}

/** Reads the size of the feature's changes once per set of runs; the page redraws when it arrives. */
export function ensureFeatureChange(projectId: string, feature: string, signature: string): void {
  const key = `${projectId}|${feature}`;
  if (signature === '' || slots.get(key)?.signature === signature) {
    return;
  }
  const slot: Slot = { signature, size: null };
  slots.set(key, slot);
  void getFeatureDiff(projectId, feature).then((reply) => {
    if (slots.get(key) !== slot) {
      return;
    }
    slot.size = reply.ok ? { added: reply.data.added, removed: reply.data.removed, files: reply.data.fileCount, overlapping: reply.data.overlaps.length > 0 } : null;
    notify();
  });
}
