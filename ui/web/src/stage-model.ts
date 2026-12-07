import type { Launch, Task } from '../../src/api/contract.js';
import type { ReviewLoopSummary, ReviewSettingsView } from '../../src/api/review-contract.js';
import { activeLaunchOf, appliableLaunchOf, firstDifference, isRetired, launchesOf, type ProjectView } from './model.js';
import { isLoopActive, isLoopHeld, loopOf } from './review-model.js';

/** The six columns of the board, left to right: where a task is in the work. */
export type Column = 'go' | 'build' | 'review' | 'ok' | 'done' | 'later';

export const COLUMNS: readonly Column[] = ['go', 'build', 'review', 'ok', 'done', 'later'];

export const COLUMN_LABELS: Readonly<Record<Column, string>> = {
  go: 'waits for your go',
  build: 'worker builds',
  review: 'reviewer checks',
  ok: 'waits for your OK',
  done: 'done',
  later: 'later',
};

/** The four steps of a task, in order. */
export type StepId = 'go' | 'build' | 'review' | 'accept';

/** `turn`: the operator is needed; `live`: someone works on it; `problem`: it stopped and needs the operator; `ok`: finished; `quiet`: nothing to do now. */
export type StageTone = 'turn' | 'live' | 'problem' | 'ok' | 'quiet';

/** One plain sentence for the operator and, after it, the code of what failed. */
export interface Problem {
  readonly sentence: string;
  readonly code: string | null;
}

export interface TaskStage {
  readonly column: Column;
  /** The step the task is at; null for a task that is done or has to wait for something else. */
  readonly step: StepId | null;
  readonly tone: StageTone;
  /** A few words under the task's chip, and the reason a task waits. */
  readonly note: string | null;
  readonly problem: Problem | null;
}

export function reviewSettings(view: Pick<ProjectView, 'review'>): ReviewSettingsView | null {
  return view.review?.settings ?? null;
}

/** The reviewer is a step of this task: the project's review loop is on, or a loop already works on the task. */
export function hasReviewer(view: ProjectView, task: Task): boolean {
  return reviewSettings(view)?.enabled === true || loopOf(view, task.id)?.mode === 'loop';
}

/** Whether a run that just finished will get a review by itself: the loop is on, can start, and the run began after it was armed. */
function reviewPending(view: ProjectView, launch: Launch): boolean {
  const settings = reviewSettings(view);
  if (settings?.enabled !== true || settings.problem !== null) {
    return false;
  }
  const finished = Date.parse(launch.finishedAt ?? launch.startedAt);
  return settings.armedAt === null || Number.isNaN(finished) || finished >= Date.parse(settings.armedAt);
}

const NO_PROBLEM = null;

function stage(column: Column, step: StepId | null, tone: StageTone, note: string | null = null, problem: Problem | null = NO_PROBLEM): TaskStage {
  return { column, step, tone, note, problem };
}

function retiredStage(task: Task): TaskStage {
  const replaced = task.closure?.kind === 'superseded' || task.status === 'superseded';
  const by = task.closure?.supersededBy ?? [];
  return stage('done', null, 'quiet', replaced ? `replaced by ${by.join(', ')}`.trim() : 'closed');
}

function blockedStage(task: Task): TaskStage {
  if (task.blockedBy.length > 0) {
    return stage('later', null, 'quiet', `needs ${task.blockedBy.join(', ')} first`);
  }
  return stage('later', null, 'quiet', 'marked blocked in a review; needs a new go');
}

/** Why the worker's newest launch did not give a run, in a sentence a product manager can act on. */
export function workerProblem(launch: Launch): Problem | null {
  if (launch.state === 'interrupted') {
    return { sentence: 'The worker ended without giving a result. Start it again.', code: 'interrupted' };
  }
  if (launch.state !== 'finished') {
    return null;
  }
  if (launch.errorCode !== null) {
    const code = launch.errorMessage === null ? launch.errorCode : `${launch.errorCode}: ${launch.errorMessage}`;
    return { sentence: 'The worker could not run this part. Start it again, or open the run to see why.', code };
  }
  if (launch.outcome === 'completed' || launch.outcome === null) {
    return null;
  }
  if (launch.stopRequestedAt !== null || launch.outcome === 'stopped') {
    return { sentence: 'The worker was stopped before it finished this part. Start it again, or change the brief first.', code: `outcome ${launch.outcome}` };
  }
  return { sentence: 'The worker did not manage to finish this part. Start it again, or send it back with a clearer brief.', code: `outcome ${launch.outcome}` };
}

function roundWord(count: number): string {
  return `${String(count)} ${count === 1 ? 'round' : 'rounds'}`;
}

function loopStage(loop: ReviewLoopSummary): TaskStage | null {
  switch (loop.state) {
    case 'reviewing':
    case 'verifying':
      return stage('review', 'review', 'live', loop.state === 'verifying' ? 'checking the result' : `round ${String(loop.round)}`);
    case 'recording':
    case 'starting':
    case 'awaiting_run':
      return stage('build', 'build', 'live', 'fixing what the reviewer found');
    case 'applying':
    case 'accepting':
      return stage('review', 'review', 'live', 'being accepted by itself');
    case 'clean':
      return stage('ok', 'accept', 'turn', 'review clean');
    case 'limit':
      return stage('review', 'review', 'problem', 'round limit reached', {
        sentence: `The reviewer still sees problems after ${roundWord(loop.rounds.length)}, the most you allowed. Read its report, then take it as it is, send it back with a remark, or allow more rounds in Settings.`,
        code: loop.reason === null ? null : `${loop.reason.code}: ${loop.reason.message}`,
      });
    case 'failed':
      return failedLoopStage(loop);
    default:
      return null;
  }
}

function failedLoopStage(loop: ReviewLoopSummary): TaskStage {
  const code = loop.reason === null ? null : `${loop.reason.code}: ${loop.reason.message}`;
  if (loop.reason?.code === 'RUN_NOT_COMPLETED') {
    return stage('build', 'build', 'problem', 'the revision run failed', { sentence: 'The worker did not finish the fixes the reviewer asked for. Start it again, or take the result as it is.', code });
  }
  return stage('review', 'review', 'problem', 'the review failed', { sentence: 'The review could not finish. Take the result as it is, or send it back with a remark.', code });
}

function readyStage(view: ProjectView, task: Task): TaskStage {
  if (task.applied !== null && task.review === null) {
    return stage('ok', 'accept', 'turn', 'in your project, waits for your OK');
  }
  const finished = appliableLaunchOf(view, task.id);
  if (finished !== undefined && task.applied?.runId !== finished.runId) {
    return reviewPending(view, finished) ? stage('review', 'review', 'live', 'the reviewer starts soon') : stage('ok', 'accept', 'turn', 'built, waits for your OK');
  }
  const latest = launchesOf(view, task.id)[0];
  const problem = latest === undefined ? null : workerProblem(latest);
  if (problem !== null) {
    return stage('build', 'build', 'problem', problem.code?.startsWith('outcome stopped') === true ? 'stopped' : 'did not finish', problem);
  }
  return stage('build', 'build', 'turn', task.review?.verdict === 'revision' ? 'sent back, waits for the worker' : 'approved, not started');
}

/** Where a task is: its column on the board, its step, and what it waits for. */
export function stageOf(view: ProjectView, task: Task): TaskStage {
  if (isRetired(task)) {
    return retiredStage(task);
  }
  if (task.status === 'accepted') {
    return stage('done', null, 'ok');
  }
  if (task.status === 'blocked') {
    return blockedStage(task);
  }
  if (task.status === 'pending_approval' || task.status === 'stale_approval') {
    return stage('go', 'go', 'turn', task.status === 'stale_approval' ? 'changed since your go' : null);
  }
  const active = activeLaunchOf(view, task.id);
  if (active !== undefined) {
    return stage('build', 'build', 'live', active.state === 'stopping' ? 'stopping' : null);
  }
  const loop = loopOf(view, task.id);
  const fromLoop = loop !== undefined && (isLoopActive(loop) || isLoopHeld(loop)) ? loopStage(loop) : null;
  if (fromLoop !== null) {
    return fromLoop;
  }
  if (task.status === 'stale') {
    return stage('ok', 'accept', 'turn', 'changed since you accepted it');
  }
  return readyStage(view, task);
}

export interface Part {
  readonly number: number;
  readonly of: number;
}

/** "Part 2 of 5": the task's place among the tasks that are still live, in the order they run. */
export function partOf(view: ProjectView, task: Task): Part | null {
  if (isRetired(task)) {
    return null;
  }
  const live = view.tasks.filter((item) => !isRetired(item)).toSorted((a, b) => firstDifference(a.order - b.order, a.id.localeCompare(b.id)));
  const index = live.findIndex((item) => item.id === task.id);
  return index < 0 ? null : { number: index + 1, of: live.length };
}

export type StepState = 'done' | 'now' | 'problem' | 'todo';

export interface StepModel {
  readonly id: string;
  /** The number shown; without a reviewer step the last step is number 3. */
  readonly number: number;
  readonly who: string;
  readonly what: string;
  readonly state: StepState;
  /** One extra line under the step, for what the project's settings change. */
  readonly detail: string | null;
}

const STEP_TEXT: Readonly<Record<StepId, { readonly who: string; readonly what: string }>> = {
  go: { who: 'You', what: 'Say go' },
  build: { who: 'Worker', what: 'Builds it' },
  review: { who: 'Reviewer', what: 'Checks it' },
  accept: { who: 'You', what: 'Accept the result' },
};

const AUTO_ACCEPT_DETAIL = 'Happens by itself when the review is clean and the checks pass.';

function stepState(index: number, current: number, stage: TaskStage): StepState {
  if (stage.column === 'done') {
    return 'done';
  }
  if (current < 0) {
    return 'todo';
  }
  if (index < current) {
    return 'done';
  }
  if (index === current) {
    return stage.tone === 'problem' ? 'problem' : 'now';
  }
  return 'todo';
}

/** The steps this task goes through under the project's settings, with the current one marked and the earlier ones done. */
export function stepsOf(view: ProjectView, task: Task, stage: TaskStage = stageOf(view, task)): StepModel[] {
  const reviewer = hasReviewer(view, task);
  const ids: StepId[] = reviewer ? ['go', 'build', 'review', 'accept'] : ['go', 'build', 'accept'];
  const current = stage.step === null ? -1 : ids.indexOf(stage.step);
  const auto = reviewer && reviewSettings(view)?.autoAccept.requested === true;
  return ids.map((id, index) => ({
    id,
    number: index + 1,
    ...STEP_TEXT[id],
    state: stepState(index, current, stage),
    detail: id === 'accept' && auto ? AUTO_ACCEPT_DETAIL : null,
  }));
}

export interface BoardChip {
  readonly taskId: string;
  readonly tone: StageTone;
  readonly note: string | null;
}

export interface BoardColumn {
  readonly column: Column;
  readonly label: string;
  readonly chips: readonly BoardChip[];
}

/** Every task in the column of its step, in the order the tasks run; an empty column stays so the board keeps its shape. */
export function boardOf(view: ProjectView): BoardColumn[] {
  const ordered = view.tasks.toSorted((a, b) => firstDifference(a.order - b.order, a.id.localeCompare(b.id)));
  const chips = ordered.map((task) => ({ task, stage: stageOf(view, task) }));
  return COLUMNS.map((column) => ({
    column,
    label: COLUMN_LABELS[column],
    chips: chips.filter((item) => item.stage.column === column).map((item) => ({ taskId: item.task.id, tone: item.stage.tone, note: item.stage.note })),
  }));
}
