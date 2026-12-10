import type { CardSpec } from './card-spec.js';
import { headingOf } from './card-spec.js';
import { firstDifference, type ProjectView } from './model.js';
import { COLUMN_LABELS, stageOf } from './stage-model.js';
import { workingParts, type WorkingPart } from './working-model.js';

const YOUR_TURN = 'YOUR TURN';

/** One line of the list under the board: what asks the operator, what a model works on, or what waits for something else. */
export type ListEntry =
  | { readonly kind: 'card'; readonly id: string; readonly spec: CardSpec }
  | { readonly kind: 'working'; readonly id: string; readonly part: WorkingPart; readonly heading: string }
  | { readonly kind: 'waiting'; readonly id: string; readonly heading: string; readonly note: string };

/**
 * Every part that is not done, in the order the parts run, so a part keeps its place from its first go to its end: its card while it
 * waits for the operator, the working state while a model is on it, a quiet line while it waits for something else. Cards of the
 * feature itself (no part) follow. `view` is the view of one feature.
 */
export function listEntries(view: ProjectView, specs: readonly CardSpec[]): ListEntry[] {
  const working = new Map(workingParts(view).map((part) => [part.taskId, part]));
  const ordered = view.tasks.toSorted((a, b) => firstDifference(a.order - b.order, a.id.localeCompare(b.id)));
  const parts = ordered.flatMap((task): ListEntry[] => {
    const part = working.get(task.id);
    if (part !== undefined) {
      return [{ kind: 'working', id: task.id, part, heading: headingOf(view, task) }];
    }
    // A card that only reports (a part blocked by another) is not the operator's turn: it is the quiet line.
    const spec = specs.find((candidate) => candidate.taskId === task.id && candidate.tag === YOUR_TURN);
    if (spec !== undefined) {
      return [{ kind: 'card', id: task.id, spec }];
    }
    const stage = stageOf(view, task);
    return stage.column === 'done' ? [] : [{ kind: 'waiting', id: task.id, heading: headingOf(view, task), note: stage.note ?? COLUMN_LABELS[stage.column] }];
  });
  const own = specs.filter((spec) => spec.taskId === null).map((spec): ListEntry => ({ kind: 'card', id: spec.key, spec }));
  return [...parts, ...own];
}
