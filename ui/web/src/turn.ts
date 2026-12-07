import type { Launch, Task } from '../../src/api/contract.js';
import { shellQuote } from './format.js';
import { isLoopActive, loopOf } from './review-model.js';
import { loopItem } from './review-turn.js';
import { activeLaunchOf, appliableLaunchOf, firstDifference, isRetired, launchesOf, type ProjectView } from './model.js';

export type TurnKind = 'approve' | 'reapprove' | 'review-clean' | 'review-limit' | 'review-failed' | 'apply' | 'review' | 'stale' | 'start' | 'accept-feature' | 'blocked';

export interface TurnItem {
  /** Stable across refreshes while the item stays the same. */
  readonly key: string;
  readonly kind: TurnKind;
  readonly taskId: string | null;
  readonly feature: string | null;
  /** What the operator has to do, in plain words. */
  readonly title: string;
  /** One line of context. */
  readonly detail: string;
  /** The exact command; `<...>` marks what the operator fills in. */
  readonly command: string;
}

/** Shown first to last. */
const KIND_ORDER: readonly TurnKind[] = ['approve', 'reapprove', 'review-clean', 'review-limit', 'review-failed', 'apply', 'review', 'stale', 'start', 'accept-feature', 'blocked'];

/** Kinds where the task itself waits for the operator, as opposed to a hint about what to do next. */
const WAITING_KINDS: readonly TurnKind[] = ['approve', 'reapprove', 'review-clean', 'review-limit', 'review-failed', 'apply', 'review', 'stale'];

export function isWaitingKind(kind: TurnKind): boolean {
  return WAITING_KINDS.includes(kind);
}

function tinysdd(view: ProjectView, ...words: string[]): string {
  return ['tinysdd', '--project', shellQuote(view.path), ...words].join(' ');
}

const BY = '--by <you>';
const REASON = '--reason "<why>"';

function briefLine(task: Task): string {
  return `${task.feature === null ? '' : `feature ${task.feature} · `}brief ${task.brief}`;
}

function approveItem(view: ProjectView, task: Task, again: boolean): TurnItem {
  const previous = task.approval === null ? '' : ` The approval by ${task.approval.by} no longer matches.`;
  return {
    key: `${again ? 'reapprove' : 'approve'}:${task.id}`,
    kind: again ? 'reapprove' : 'approve',
    taskId: task.id,
    feature: task.feature,
    title: again ? `Approve task ${task.id} again` : `Approve task ${task.id}`,
    detail: again ? `Its inputs changed since it was approved.${previous}` : briefLine(task),
    command: tinysdd(view, 'task', 'approve', '--id', shellQuote(task.id), BY, REASON),
  };
}

function applyItem(view: ProjectView, task: Task, launch: Launch): TurnItem {
  const run = launch.runId ?? '';
  return {
    key: `apply:${task.id}:${run}`,
    kind: 'apply',
    taskId: task.id,
    feature: task.feature,
    title: `Apply the finished run of ${task.id}`,
    detail: `Worker ${launch.worker} completed run ${run}. Check its candidate, then apply it.`,
    command: tinysdd(view, 'task', 'apply', '--id', shellQuote(task.id), '--run', shellQuote(run), BY),
  };
}

function reviewItem(view: ProjectView, task: Task, stale: boolean): TurnItem {
  const applied = task.applied;
  return {
    key: `${stale ? 'stale' : 'review'}:${task.id}`,
    kind: stale ? 'stale' : 'review',
    taskId: task.id,
    feature: task.feature,
    title: stale ? `${task.id} is stale: review it again` : `Review the applied run of ${task.id}`,
    detail: stale
      ? 'It was accepted, but its inputs or files changed since.'
      : `Run ${applied?.runId ?? ''} was applied to the project and has no review yet.`,
    command: tinysdd(view, 'task', 'review', '--id', shellQuote(task.id), '--verdict <accepted|revision|blocked>', '--evidence <path>', BY),
  };
}

/** What the newest launch of the task ended with, as the launcher printed it; empty when it went fine or none ended. */
export function lastLaunchNote(view: ProjectView, task: Task): string {
  const latest = launchesOf(view, task.id)[0];
  if (latest?.state !== 'finished') {
    return '';
  }
  if (latest.errorCode !== null) {
    return ` The last launch ended with ${latest.errorCode}${latest.errorMessage === null ? '' : `: ${latest.errorMessage}`}`;
  }
  return latest.outcome === null || latest.outcome === 'completed' ? '' : ` The last run ended with outcome ${latest.outcome}.`;
}

function startItem(view: ProjectView, task: Task): TurnItem {
  const worker = task.worker === null ? [] : ['--worker', shellQuote(task.worker)];
  return {
    key: `start:${task.id}`,
    kind: 'start',
    taskId: task.id,
    feature: task.feature,
    title: `Start a worker for ${task.id}`,
    detail: `The controller says ${task.id} is next. ${briefLine(task)}${lastLaunchNote(view, task)}`,
    command: tinysdd(view, 'worker', 'start', '--task', shellQuote(task.id), ...worker),
  };
}

function blockedItem(view: ProjectView, task: Task): TurnItem {
  const waiting = task.blockedBy;
  const single = waiting.length === 1;
  const dependencies = single ? 'dependency' : 'dependencies';
  const verb = single ? 'is' : 'are';
  const subject = single ? 'Dependency' : 'Dependencies';
  const those = single ? 'that' : 'those';
  const detail =
    waiting.length > 0
      ? `${subject} ${waiting.join(', ')} ${verb} not accepted yet. Work on ${those} first.`
      : 'Its review said blocked and its approval is no longer current.';
  return {
    key: `blocked:${task.id}`,
    kind: 'blocked',
    taskId: task.id,
    feature: task.feature,
    title: waiting.length > 0 ? `${task.id} is blocked: ${dependencies} ${waiting.join(', ')} ${verb} not accepted` : `${task.id} is blocked`,
    detail,
    command: waiting.length > 0 ? tinysdd(view, 'status') : tinysdd(view, 'task', 'approve', '--id', shellQuote(task.id), BY, REASON),
  };
}

function readyTaskItem(view: ProjectView, task: Task, forced: ReadonlySet<string>): TurnItem | undefined {
  const finished = appliableLaunchOf(view, task.id);
  if (finished !== undefined && task.applied?.runId !== finished.runId) {
    return applyItem(view, task, finished);
  }
  if (task.applied !== null && task.review === null) {
    return reviewItem(view, task, false);
  }
  return (view.next?.action === 'ready' && view.next.taskId === task.id) || forced.has(task.id) ? startItem(view, task) : undefined;
}

/** A working loop owns the task: it asks nothing of the operator until it ends. */
function readyOrLoopItem(view: ProjectView, task: Task, forced: ReadonlySet<string>): TurnItem | undefined {
  const loop = loopOf(view, task.id);
  if (loop !== undefined && isLoopActive(loop)) {
    return undefined;
  }
  const base = readyTaskItem(view, task, forced);
  return loopItem(view, task, base, tinysdd(view, 'status')) ?? base;
}

function taskItem(view: ProjectView, task: Task, forced: ReadonlySet<string>): TurnItem | undefined {
  if (isRetired(task) || activeLaunchOf(view, task.id) !== undefined) {
    return undefined;
  }
  switch (task.status) {
    case 'pending_approval':
      return approveItem(view, task, false);
    case 'stale_approval':
      return approveItem(view, task, true);
    case 'stale':
      return reviewItem(view, task, true);
    case 'blocked':
      return blockedItem(view, task);
    case 'ready':
      return readyOrLoopItem(view, task, forced);
    default:
      return undefined;
  }
}

/** A feature whose non-retired tasks are all accepted and that is not accepted itself. */
function featureItems(view: ProjectView): TurnItem[] {
  const names = new Set(view.tasks.flatMap((task) => (task.feature === null ? [] : [task.feature])));
  return [...names].sort().flatMap((feature) => {
    const open = view.tasks.filter((task) => task.feature === feature && !isRetired(task));
    const ready = open.length > 0 && open.every((task) => task.status === 'accepted') && view.features[feature]?.accepted === false;
    return ready
      ? [
          {
            key: `accept-feature:${feature}`,
            kind: 'accept-feature' as const,
            taskId: null,
            feature,
            title: `Feature ${feature} is ready to accept`,
            detail: `All ${String(open.length)} of its tasks are accepted. Acceptance runs the feature's integration check first.`,
            command: tinysdd(view, 'feature', 'accept', '--feature', shellQuote(feature), BY, REASON),
          },
        ]
      : [];
  });
}

function rank(item: TurnItem): number {
  return KIND_ORDER.indexOf(item.kind);
}

/**
 * Everything that waits for the operator, most urgent first, with the command for each. `forced` names tasks that
 * get their "start a worker" item even when the controller does not call them next: a task whose go was approved
 * but whose worker did not start must not vanish from the list.
 */
export function turnItems(view: ProjectView, forced: ReadonlySet<string> = new Set()): TurnItem[] {
  const order = new Map(view.tasks.map((task) => [task.id, task.order]));
  const place = (item: TurnItem): number => order.get(item.taskId ?? '') ?? 0;
  const items = [...view.tasks.flatMap((task) => taskItem(view, task, forced) ?? []), ...featureItems(view)];
  return items.toSorted((a, b) => firstDifference(rank(a) - rank(b), place(a) - place(b), a.key.localeCompare(b.key)));
}

/** What the project list counts: everything that asks for an action, not the blocked tasks that only report. */
export function yourTurnCount(items: readonly TurnItem[]): number {
  return items.filter((item) => item.kind !== 'blocked').length;
}
