import type { Task } from '../../src/api/contract.js';
import { plural } from './format.js';
import { activeLaunchOf, isRetired, type ProjectView } from './model.js';
import { turnItems, type TurnItem, type TurnKind } from './turn.js';

/** The tasks that belong to one feature, or, for `null`, to none. The derivations of the board and the cards run on this view unchanged. */
export function scopedView<T extends ProjectView>(view: T, feature: string | null): T {
  return { ...view, tasks: view.tasks.filter((task) => task.feature === feature) };
}

/** Tasks that count as parts of the feature: the ones that are not closed or replaced. */
export function liveTasks(tasks: readonly Task[]): Task[] {
  return tasks.filter((task) => !isRetired(task));
}

/** How the items that wait for the operator split by what the operator is asked: a go, an OK, or something else. */
const GO_KINDS: readonly TurnKind[] = ['approve', 'reapprove'];
const OK_KINDS: readonly TurnKind[] = ['review-clean', 'review-limit', 'review-failed', 'apply', 'review', 'stale'];

export interface FeatureParts {
  readonly total: number;
  /** Parts that are accepted. */
  readonly built: number;
  readonly waitingGo: number;
  readonly waitingOk: number;
  /** A worker to start, or the whole feature to accept. */
  readonly waitingOther: number;
  readonly waitingCount: number;
  /** Ids of the parts a worker is on now, in the order of the tasks. */
  readonly live: readonly string[];
  /** The item that asks for the feature as a whole to be accepted. */
  readonly acceptReady: boolean;
}

function count(items: readonly TurnItem[], kinds: readonly TurnKind[]): number {
  return items.filter((item) => kinds.includes(item.kind)).length;
}

/** What the parts of a feature (or, for `null`, of no feature) are doing, from the project snapshot alone. */
export function featureParts(view: ProjectView, feature: string | null): FeatureParts {
  const scoped = scopedView(view, feature);
  const live = liveTasks(scoped.tasks);
  const items = turnItems(scoped).filter((item) => item.kind !== 'blocked');
  const waitingGo = count(items, GO_KINDS);
  const waitingOk = count(items, OK_KINDS);
  return {
    total: live.length,
    built: live.filter((task) => task.status === 'accepted').length,
    waitingGo,
    waitingOk,
    waitingOther: items.length - waitingGo - waitingOk,
    waitingCount: items.length,
    live: live.filter((task) => activeLaunchOf(scoped, task.id) !== undefined).map((task) => task.id),
    acceptReady: items.some((item) => item.kind === 'accept-feature'),
  };
}

function partsWait(number: number, one: string, many: string): string | null {
  if (number === 0) {
    return null;
  }
  return `${plural(number, 'part')} ${number === 1 ? one : many}`;
}

/** `1 part waits for your go`, `2 parts wait for your OK`; null when no part waits. */
export function partsSentence(parts: FeatureParts): string | null {
  const pieces = [partsWait(parts.waitingGo, 'waits for your go', 'wait for your go'), partsWait(parts.waitingOk, 'waits for your OK', 'wait for your OK'), partsWait(parts.waitingOther - (parts.acceptReady ? 1 : 0), 'waits for you', 'wait for you'), parts.acceptReady ? 'ready for you to accept' : null].filter((piece): piece is string => piece !== null);
  return pieces.length === 0 ? null : pieces.join(', ');
}

/** `6 of 8 parts built`. */
export function builtLine(parts: FeatureParts): string {
  return parts.total === 0 ? 'no parts yet' : `${String(parts.built)} of ${plural(parts.total, 'part')} built`;
}
