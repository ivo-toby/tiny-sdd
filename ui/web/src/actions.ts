import type { ActionName, Launch, Task } from '../../src/api/contract.js';
import { pick, taskPath } from './action-fields.js';
import { appliableLaunchOf, launchesOf, type ProjectView } from './model.js';
import { loopOf } from './review-model.js';
import type { TurnItem, TurnKind } from './turn.js';
import { chosenWorker, workerChoiceOf, type WorkerChoice } from './worker-choice.js';

export { fieldLabel, missingField } from './action-fields.js';
export type { WorkerChoice } from './worker-choice.js';

/** What the operator types into an action's form. */
export type FieldName = 'by' | 'reason' | 'evidence' | 'verdict' | 'remark' | 'worker';

export type Values = Readonly<Partial<Record<FieldName, string>>>;

export const VERDICTS = ['accepted', 'revision', 'blocked'] as const;

/** One thing the operator can do from the page: the route, the form it needs and what it binds. */
export interface ActionPlan {
  /** Stable while the action stays the same; the page keeps its form state under it. */
  readonly key: string;
  readonly kind: ActionName;
  readonly taskId: string | null;
  /** The button that opens the form, or runs the action when there is no form. */
  readonly label: string;
  readonly confirmLabel: string;
  /** Under `/api/projects/:id/`. */
  readonly path: string;
  readonly fields: readonly FieldName[];
  /** Fields that may stay blank; the action works without them. */
  readonly optional?: readonly FieldName[];
  /** The note the form starts with; TinySDD wants one for every approval, and the operator can change it. */
  readonly note?: string;
  /** What the action binds or changes, in plain lines; shown before the operator confirms. */
  readonly binds: readonly string[];
  /** False runs the action at the click, without a form. */
  readonly confirm: boolean;
  /** When the project has several workers, the picker shown with this action. */
  readonly workerChoice?: WorkerChoice;
  /** The JSON body for the route. */
  body(values: Values): Record<string, string>;
}


function listOf(paths: readonly string[]): string {
  return paths.length === 0 ? 'none' : paths.join(', ');
}

function named(task: Task, key: string): string | null {
  const value = task.raw[key];
  return typeof value === 'string' && value !== '' ? value : null;
}

function approveBinds(task: Task): string[] {
  const context = named(task, 'context');
  const checks = named(task, 'checks');
  return [
    `Task ${task.id}${task.title === null ? '' : `: ${task.title}`}`,
    `Brief: ${task.brief}`,
    ...(context === null ? [] : [`Context manifest: ${context}`]),
    ...(checks === null ? [] : [`Checks manifest: ${checks}`]),
    `Allowed paths: ${listOf(task.allow)}`,
    `Protected paths: ${listOf(task.protect)}`,
    'The approval is recorded with your name and reason. If one of these inputs changes later, the task needs approval again.',
  ];
}

/** The note an approval starts with; TinySDD wants one for every approval, and the operator can change it. */
export const APPROVAL_NOTE = 'Brief, checks and allowed paths read and agreed.';

export function approvePlan(task: Task, again: boolean): ActionPlan {
  return {
    key: `${again ? 'reapprove' : 'approve'}:${task.id}`,
    kind: 'approve',
    taskId: task.id,
    label: again ? 'Approve again…' : 'Approve…',
    confirmLabel: 'Approve task',
    path: taskPath(task.id, 'approve'),
    fields: ['by', 'reason'],
    note: APPROVAL_NOTE,
    binds: approveBinds(task),
    confirm: true,
    body: (values) => pick(values, 'by', 'reason'),
  };
}

function applyPlan(task: Task, launch: Launch): ActionPlan {
  const run = launch.runId ?? '';
  return {
    key: `apply:${task.id}:${run}`,
    kind: 'apply',
    taskId: task.id,
    label: 'Apply run…',
    confirmLabel: 'Apply run to the project',
    path: taskPath(task.id, 'apply'),
    fields: ['by'],
    binds: [`Task ${task.id}`, `Run ${run} by worker ${launch.worker}`, 'Copies the files this run kept as eligible candidate files into the project folder. Nothing is accepted by applying.'],
    confirm: true,
    body: (values) => ({ runId: run, ...pick(values, 'by') }),
  };
}

/** Runs the task's approved checks against a completed run's candidate; records a result and no verdict. */
export function verifyPlan(task: Task, runId: string, again: boolean): ActionPlan {
  return {
    key: `verify:${task.id}:${runId}`,
    kind: 'verify',
    taskId: task.id,
    label: again ? 'Verify again' : 'Verify',
    confirmLabel: 'Verify run',
    path: taskPath(task.id, 'verify'),
    fields: [],
    binds: [],
    confirm: false,
    body: () => ({ runId }),
  };
}

function reviewBinds(task: Task, stale: boolean): string[] {
  const applied = task.applied;
  return [
    `Task ${task.id}`,
    applied === null ? 'No applied run is recorded for this task.' : `Applied run ${applied.runId} (${String(applied.files)} files, ${applied.appliedAt})`,
    stale ? 'This task was accepted before; a new verdict replaces that review.' : 'There is no review of this run yet.',
    'Review notes (optional): a file of the project to record as the evidence. Leave it blank and TinySDD writes a short note under docs/reviews/.',
    `An accepted verdict binds the allowed files as they are now: ${listOf(task.allow)}`,
  ];
}

function reviewPlan(task: Task, stale: boolean): ActionPlan {
  return {
    key: `${stale ? 'stale' : 'review'}:${task.id}`,
    kind: 'review',
    taskId: task.id,
    label: 'Review…',
    confirmLabel: 'Record verdict',
    path: taskPath(task.id, 'review'),
    fields: ['verdict', 'evidence', 'by'],
    optional: ['evidence'],
    binds: reviewBinds(task, stale),
    confirm: true,
    body: (values) => {
      const evidence = (values.evidence ?? '').trim();
      return { verdict: (values.verdict ?? '').trim(), ...(evidence === '' ? {} : { evidence }), by: (values.by ?? '').trim() };
    },
  };
}

/** The run a revision builds on: the newest completed run, which the worker continues from. */
export function revisionBaseRun(view: ProjectView, task: Task): string | null {
  return task.review?.verdict === 'revision' ? (launchesOf(view, task.id).find((launch) => launch.state === 'finished' && launch.outcome === 'completed' && launch.runId !== null)?.runId ?? null) : null;
}


export function startPlan(task: Task, baseRun: string | null = null, view?: ProjectView): ActionPlan {
  const workerChoice = workerChoiceOf(view, task);
  const label = workerChoice === undefined && task.worker !== null ? `Start worker ${task.worker}` : 'Start worker';
  const preferred = workerChoice === undefined && task.worker !== null ? { worker: task.worker } : {};
  return {
    key: `start:${task.id}`,
    kind: 'start',
    taskId: task.id,
    label,
    confirmLabel: 'Start worker',
    path: taskPath(task.id, 'start'),
    fields: [],
    binds: [],
    confirm: false,
    ...(workerChoice === undefined ? {} : { workerChoice }),
    body: (values) => ({ ...preferred, ...chosenWorker(workerChoice, values.worker), ...(baseRun === null ? {} : { baseRun }) }),
  };
}

/** "Go: build this part": approve, then start the worker. */
export function goPlan(task: Task, again: boolean, view?: ProjectView): ActionPlan {
  const workerChoice = workerChoiceOf(view, task);
  return {
    key: `go:${task.id}`,
    kind: 'go',
    taskId: task.id,
    label: again ? 'Go again: build this part' : 'Go: build this part',
    confirmLabel: 'Go: build this part',
    path: taskPath(task.id, 'go'),
    fields: ['by', 'reason'],
    note: APPROVAL_NOTE,
    binds: approveBinds(task),
    confirm: false,
    ...(workerChoice === undefined ? {} : { workerChoice }),
    body: (values) => ({ ...pick(values, 'by', 'reason'), ...chosenWorker(workerChoice, values.worker) }),
  };
}

/** The newest review report the loop wrote for the task, which "OK" records as the evidence; null when there is none. */
export function reportOf(view: ProjectView, task: Task): string | null {
  const rounds = loopOf(view, task.id)?.rounds ?? [];
  return rounds.toReversed().find((round) => round.reportPath !== null)?.reportPath ?? null;
}

/** "OK: take it into the project": apply the run and record accepted; the evidence is the newest report, or a file the operator names. */
export function okPlan(task: Task, runId: string | null, report: string | null): ActionPlan {
  return {
    key: `ok:${task.id}:${runId ?? 'review'}`,
    kind: 'ok',
    taskId: task.id,
    label: 'OK: take it into the project',
    confirmLabel: 'OK: take it into the project',
    path: taskPath(task.id, 'ok'),
    fields: report === null ? ['by', 'evidence'] : ['by'],
    ...(report === null ? { optional: ['evidence'] } : {}),
    binds: [],
    confirm: false,
    body: (values) => {
      const evidence = (values.evidence ?? '').trim();
      return { ...(runId === null ? {} : { runId }), ...pick(values, 'by'), ...(report === null && evidence !== '' ? { evidence } : {}) };
    },
  };
}

/** "Send it back with a remark": the daemon writes the remark as a file, the CLI records a revision with it, the worker starts again. */
export function sendBackPlan(task: Task, runId: string, view?: ProjectView): ActionPlan {
  const workerChoice = workerChoiceOf(view, task);
  return {
    key: `send-back:${task.id}:${runId}`,
    kind: 'send-back',
    taskId: task.id,
    label: 'Send it back with a remark…',
    confirmLabel: 'Send it back',
    path: taskPath(task.id, 'send-back'),
    fields: ['by', 'remark'],
    binds: [],
    confirm: true,
    ...(workerChoice === undefined ? {} : { workerChoice }),
    body: (values) => ({ runId, ...pick(values, 'by', 'remark'), ...chosenWorker(workerChoice, values.worker) }),
  };
}

export function featurePlan(feature: string, tasks: readonly Task[]): ActionPlan {
  const accepted = tasks.filter((task) => task.feature === feature && task.status === 'accepted').map((task) => task.id);
  return {
    key: `accept-feature:${feature}`,
    kind: 'accept-feature',
    taskId: null,
    label: 'Accept feature…',
    confirmLabel: 'Accept feature',
    path: `features/${encodeURIComponent(feature)}/accept`,
    fields: ['by', 'reason'],
    note: 'All tasks accepted and the result checked.',
    binds: [`Feature ${feature}`, `Accepted tasks: ${listOf(accepted)}`, 'TinySDD runs the configured feature integration check first when it is enabled.'],
    confirm: true,
    body: (values) => pick(values, 'by', 'reason'),
  };
}

/** Stop is offered for a launch that is working; the run keeps its evidence and candidate. */
export function stopPlan(launch: Launch): ActionPlan {
  return {
    key: `stop:${launch.id}`,
    kind: 'stop',
    taskId: launch.task,
    label: 'Stop worker…',
    confirmLabel: 'Stop worker',
    path: `launches/${encodeURIComponent(launch.id)}/stop`,
    fields: [],
    binds: [`Task ${launch.task}, worker ${launch.worker}${launch.runId === null ? '' : `, run ${launch.runId}`}`, 'The run ends with the outcome stopped; its evidence and candidate are kept.'],
    confirm: true,
    body: () => ({}),
  };
}

type Builder = (view: ProjectView, item: TurnItem, task: Task | undefined) => ActionPlan | null;

function withTask(build: (task: Task, view: ProjectView, item: TurnItem) => ActionPlan | null): Builder {
  return (view, item, task) => (task === undefined ? null : build(task, view, item));
}

/** What an ended loop leaves to do: apply the final run, or review the applied one. */
const AFTER_LOOP: Builder = withTask((task, view) => {
  const launch = appliableLaunchOf(view, task.id);
  if (launch !== undefined && task.applied?.runId !== launch.runId) {
    return applyPlan(task, launch);
  }
  return task.applied !== null && task.review === null ? reviewPlan(task, false) : null;
});

const BUILDERS: Readonly<Record<TurnKind, Builder>> = {
  'review-clean': AFTER_LOOP,
  'review-limit': AFTER_LOOP,
  'review-failed': AFTER_LOOP,
  approve: withTask((task) => approvePlan(task, false)),
  reapprove: withTask((task) => approvePlan(task, true)),
  apply: withTask((task, view) => {
    const launch = appliableLaunchOf(view, task.id);
    return launch === undefined ? null : applyPlan(task, launch);
  }),
  review: withTask((task) => reviewPlan(task, false)),
  stale: withTask((task) => reviewPlan(task, true)),
  start: withTask((task, view) => startPlan(task, revisionBaseRun(view, task), view)),
  'accept-feature': (view, item) => (item.feature === null ? null : featurePlan(item.feature, view.tasks)),
  // A blocked task with no unaccepted dependency lost its approval; with one, there is nothing to confirm.
  blocked: withTask((task) => (task.blockedBy.length === 0 ? approvePlan(task, true) : null)),
};

/** The action that resolves a "Your turn" item; null when the item only reports (blocked by a dependency). */
export function planFor(view: ProjectView, item: TurnItem): ActionPlan | null {
  return BUILDERS[item.kind](view, item, view.tasks.find((candidate) => candidate.id === item.taskId));
}

const OPERATOR_KEY = 'tiny-sdd-ui.operator';

/** The name the operator typed last, kept in this browser only; empty when there is none or storage is blocked. */
export function rememberedOperator(): string {
  try {
    return window.localStorage.getItem(OPERATOR_KEY) ?? '';
  } catch {
    return '';
  }
}

export function rememberOperator(name: string): void {
  try {
    window.localStorage.setItem(OPERATOR_KEY, name);
  } catch {
    // The name is a convenience; without storage the field simply starts empty.
  }
}

const DONE: Readonly<Record<ActionName, string>> = {
  approve: 'Approved',
  start: 'Started a worker for',
  stop: 'Stopped the worker of',
  apply: 'Applied the run of',
  verify: 'Ran the checks of',
  review: 'Recorded the review of',
  'accept-feature': 'Accepted',
  go: 'Approved and started the worker for',
  ok: 'Took the result into the project and recorded your OK for',
  'send-back': 'Sent back to the worker:',
};

/** One sentence for the notice after an action went through. */
export function doneMessage(plan: ActionPlan, by: string | undefined, steps: readonly ActionName[] = []): string {
  if (plan.kind === 'go' && steps.length === 1) {
    return `Started the worker for ${plan.taskId ?? 'the task'}. It was already approved.`;
  }
  const subject = plan.kind === 'accept-feature' ? 'the feature' : (plan.taskId ?? 'the task');
  const who = by === undefined || by === '' ? '' : ` as ${by}`;
  return `${DONE[plan.kind]} ${subject}${['start', 'stop', 'go', 'send-back', 'ok'].includes(plan.kind) ? '' : who}.`;
}
