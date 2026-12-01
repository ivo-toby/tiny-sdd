import type { Launch, Task } from '../../src/api/contract.js';
import { activeLaunchOf, firstDifference, isRetired, modelOf, type ProjectView } from './model.js';
import { isLoopActive, loopLabel, loopOf } from './review-model.js';
import { isWaitingKind, turnItems, type TurnItem } from './turn.js';

export type Tone = 'turn' | 'running' | 'ready' | 'blocked' | 'ok' | 'stale' | 'muted';

export interface Pill {
  readonly tone: Tone;
  readonly label: string;
}

const WAITS_FOR_YOU: Pill = { tone: 'turn', label: 'waits for you' };

const PILLS: Readonly<Record<string, Pill>> = {
  pending_approval: WAITS_FOR_YOU,
  stale_approval: WAITS_FOR_YOU,
  ready: { tone: 'ready', label: 'ready' },
  blocked: { tone: 'blocked', label: 'blocked' },
  accepted: { tone: 'ok', label: 'accepted' },
  stale: { tone: 'stale', label: 'stale' },
  closed: { tone: 'muted', label: 'closed' },
  superseded: { tone: 'muted', label: 'superseded' },
};

export const RUNNING_PILL: Pill = { tone: 'running', label: 'running' };

/** The pill of a status the CLI reports; an unknown status shows its own text. */
export function statusPill(status: string): Pill {
  return PILLS[status] ?? { tone: 'muted', label: status };
}

/**
 * Running wins over everything; then a task that waits for the operator;
 * otherwise the status. A task the controller reports as ready may still wait
 * for an apply or a review, which its status does not say.
 */
export function taskPill(task: Task, view: ProjectView, items: readonly TurnItem[]): Pill {
  const loop = loopOf(view, task.id);
  const label = loop === undefined ? null : loopLabel(loop);
  if (loop !== undefined && label !== null && isLoopActive(loop)) {
    return { tone: 'running', label };
  }
  if (activeLaunchOf(view, task.id) !== undefined) {
    return RUNNING_PILL;
  }
  const waiting = items.find((item) => item.taskId === task.id && isWaitingKind(item.kind));
  if (waiting !== undefined && waiting.kind !== 'stale') {
    return label !== null && waiting.kind.startsWith('review-') ? { tone: 'turn', label } : WAITS_FOR_YOU;
  }
  return statusPill(task.status);
}

const TONE_RANK: Readonly<Record<Tone, number>> = { turn: 0, running: 1, ready: 2, blocked: 3, stale: 3, ok: 4, muted: 5 };

export interface TaskRow {
  readonly task: Task;
  readonly pill: Pill;
  /** Where in the list it sits; lower comes first. */
  readonly rank: number;
  readonly launch: Launch | null;
  /** Dependencies that are not accepted yet. */
  readonly waitsFor: readonly string[];
  /** The worker running it, or else the one the task prefers. */
  readonly worker: string | null;
  /** The configured model of that worker, when the project config says. */
  readonly model: string | null;
}

function rowOf(task: Task, view: ProjectView, items: readonly TurnItem[]): TaskRow {
  const pill = taskPill(task, view, items);
  const launch = activeLaunchOf(view, task.id) ?? null;
  const staleWaiting = items.some((item) => item.taskId === task.id && item.kind === 'stale');
  return {
    task,
    pill,
    rank: staleWaiting ? 0 : TONE_RANK[pill.tone],
    launch,
    waitsFor: isRetired(task) ? [] : task.blockedBy,
    worker: launch?.worker ?? task.worker,
    model: modelOf(view, launch?.worker ?? task.worker),
  };
}

/** Your turn first, then running, ready, blocked, accepted and closed; the CLI's dependency order inside a group. */
export function taskRows(view: ProjectView): TaskRow[] {
  const items = turnItems(view);
  return view.tasks.map((task) => rowOf(task, view, items)).toSorted((a, b) => firstDifference(a.rank - b.rank, a.task.order - b.task.order, a.task.id.localeCompare(b.task.id)));
}

export interface StageCount {
  readonly tone: Tone;
  readonly label: string;
  readonly count: number;
}

const STAGES: readonly { readonly tone: Tone; readonly label: string }[] = [
  { tone: 'ok', label: 'accepted' },
  { tone: 'running', label: 'running' },
  { tone: 'turn', label: 'waiting for you' },
  { tone: 'blocked', label: 'blocked' },
  { tone: 'ready', label: 'ready' },
  { tone: 'stale', label: 'stale' },
];

/** The compact summary of the stage strip; groups without a task are left out. */
export function stageSummary(rows: readonly TaskRow[]): StageCount[] {
  return STAGES.map((stage) => ({ ...stage, count: rows.filter((row) => row.pill.tone === stage.tone).length })).filter((stage) => stage.count > 0);
}

/** The pill of a worker outcome; a missing outcome is a run that ended without one. */
export function outcomePill(outcome: string | null): Pill {
  switch (outcome) {
    case 'completed':
      return { tone: 'ready', label: 'completed' };
    case 'stopped':
      return { tone: 'muted', label: 'stopped' };
    case null:
      return { tone: 'muted', label: 'finished' };
    default:
      return { tone: 'blocked', label: outcome };
  }
}

/** The pill of a launch (a run row): working, finished with its outcome, or failed. */
export function launchPill(launch: Launch): Pill {
  if (launch.state !== 'finished' && launch.state !== 'interrupted') {
    return RUNNING_PILL;
  }
  if (launch.state === 'interrupted') {
    return { tone: 'blocked', label: 'interrupted' };
  }
  if (launch.errorCode !== null) {
    return { tone: 'blocked', label: 'launch failed' };
  }
  return outcomePill(launch.outcome);
}
