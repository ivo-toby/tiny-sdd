import type { Task } from '../../../src/api/contract.js';
import { actionState } from '../action-state.js';
import { planFor, stopPlan, type ActionPlan } from '../actions.js';
import { el, label, mono, muted, pillEl } from '../dom.js';
import { workerEl } from './overview.js';
import { activeLaunchOf, launchesOf, modelOf, type ProjectView } from '../model.js';
import { Region } from '../region.js';
import { projectPath } from '../routes.js';
import { taskPill } from '../rows.js';
import { detailKey, type State } from '../store.js';
import { turnItems } from '../turn.js';
import { actionControl } from './action-control.js';
import { briefNodes } from './task-files.js';
import { approvalSection, checksSection, closureSection, dependenciesSection, pathsSection, reviewSection, runsSection } from './task-sections.js';

export interface TaskPanel {
  readonly root: HTMLElement;
  update(state: State): void;
}

function workerLine(task: Task, view: ProjectView): Node | null {
  const worker = activeLaunchOf(view, task.id)?.worker ?? task.worker;
  return worker === null ? null : el('p', { class: 'muted' }, 'Worker ', workerEl(worker, modelOf(view, worker)));
}

function header(projectId: string, task: Task, view: ProjectView): Node {
  const pill = taskPill(task, view, turnItems(view));
  return el(
    'header',
    { class: 'detail-head' },
    el('a', { class: 'back-link', href: projectPath(projectId) }, '← All tasks'),
    el('h2', { class: 'detail-title' }, mono(task.id), ' ', pillEl(pill)),
    task.title === null ? null : el('p', { class: 'detail-subject' }, task.title),
    el('p', { class: 'muted' }, ...(task.feature === null ? ['No feature'] : ['Feature ', mono(task.feature)])),
    workerLine(task, view),
  );
}

/** What the operator can do with this task now: the actions of its "Your turn" items, and Stop for a working launch. */
export function taskPlans(task: Task, view: ProjectView): { readonly title: string; readonly plan: ActionPlan }[] {
  const launch = activeLaunchOf(view, task.id);
  const fromTurn = turnItems(view)
    .filter((item) => item.taskId === task.id)
    .flatMap((item) => {
      const plan = planFor(view, item);
      return plan === null ? [] : [{ title: item.title, plan }];
    });
  return launch === undefined ? fromTurn : [...fromTurn, { title: `Worker ${launch.worker} is working on ${task.id}`, plan: stopPlan(launch) }];
}

function plansOf(task: Task | undefined, snapshot: State['snapshot']): { readonly plan: ActionPlan }[] {
  return task === undefined || snapshot === null ? [] : taskPlans(task, snapshot);
}

function actionsSection(projectId: string, task: Task, view: ProjectView): Node | null {
  const plans = taskPlans(task, view);
  if (plans.length === 0) {
    return null;
  }
  return el('section', { class: 'detail-section', 'aria-label': 'Actions' }, label('Actions'), ...plans.map(({ title, plan }) => el('div', { class: 'task-action' }, el('p', { class: 'task-action-title' }, title), actionControl(projectId, plan))));
}

function hint(): Node[] {
  return [el('p', { class: 'quiet' }, 'Select a task to see its brief, checks, approval and runs.')];
}

function problem(state: State): Node[] {
  const { detailError, snapshotError } = state;
  const error = detailError ?? snapshotError;
  return [el('p', { class: 'file-error' }, ...(error === null ? ['Loading task…'] : [`The task cannot be shown: ${error.message} `, mono(error.code, 'muted')]))];
}

export function createTaskPanel(): TaskPanel {
  const body = new Region(el('div', { class: 'detail-body' }));
  const expanded = new Set<string>();
  const root = el('aside', { class: 'detail', 'aria-label': 'Task' }, body.root);
  const build = (state: State): Node[] => {
    const { route, snapshot } = state;
    if (route.name !== 'task') {
      return hint();
    }
    const task = snapshot?.tasks.find((item) => item.id === route.taskId);
    if (snapshot === null || task === undefined) {
      return problem(state);
    }
    const files = state.detailFor === detailKey(route.projectId, route.taskId) ? state.detail?.files : undefined;
    const key = detailKey(route.projectId, task.id);
    const onToggle = (): void => {
      if (!expanded.delete(key)) {
        expanded.add(key);
      }
      body.reset();
      body.set(null, () => build(state));
    };
    const brief = el('section', { class: 'detail-section' }, label('Brief'), ...(files === undefined ? [muted('Loading…')] : briefNodes(files.brief, { expanded: expanded.has(key), onToggle })));
    return [
      header(route.projectId, task, snapshot),
      actionsSection(route.projectId, task, snapshot),
      brief,
      ...pathsSection(task),
      dependenciesSection(route.projectId, task),
      checksSection(files?.checks ?? null),
      approvalSection(task),
      runsSection(route.projectId, task, launchesOf(snapshot, task.id), snapshot),
      reviewSection(task),
      closureSection(route.projectId, task),
    ].filter((node) => node !== null);
  };
  return {
    root,
    update(state) {
      const { route, snapshot } = state;
      const task = route.name === 'task' ? snapshot?.tasks.find((item) => item.id === route.taskId) : undefined;
      const plans = plansOf(task, snapshot);
      body.set([route, task, snapshot?.launches.filter((launch) => launch.task === task?.id), snapshot?.next, snapshot?.features, snapshot?.workers, task?.title, plans.map(({ plan }) => plan.key), actionState.version, state.detailFor, state.detail, state.detailError?.code, state.snapshotError?.code, Boolean(snapshot)], () => build(state));
    },
  };
}
