import type { Task } from '../../../src/api/contract.js';
import { actionState } from '../action-state.js';
import { planFor, stopPlan, type ActionPlan } from '../actions.js';
import { el, mono, muted, pillEl } from '../dom.js';
import { helpButton, helpHeading } from '../help.js';
import { statusHelpKey } from '../help-texts.js';
import { workerEl } from './task-table.js';
import { activeLaunchOf, launchesOf, modelOf, type ProjectView } from '../model.js';
import { Region } from '../region.js';
import { taskPill } from '../rows.js';
import { detailKey, type State } from '../store.js';
import { turnItems } from '../turn.js';
import { actionControl, noticeNodes } from './action-control.js';
import { breadcrumbNav, crumbsOf } from './breadcrumb.js';
import { changesSection } from './diff-entries.js';
import { reviewLoopSection } from './review-section.js';
import { reviewUi } from '../review-state.js';
import { keepLive } from './review-live.js';
import { briefNodes } from './task-files.js';
import { approvalSection, checksSection, closureSection, dependenciesSection, pathsSection, reviewSection, runsSection } from './task-sections.js';

export interface TaskPanel {
  readonly root: HTMLElement;
  update(state: State): void;
}

function workerLine(task: Task, view: ProjectView): Node | null {
  const worker = activeLaunchOf(view, task.id)?.worker ?? task.worker;
  return worker === null ? null : el('p', { class: 'muted' }, 'Worker ', workerEl(worker, modelOf(view, worker)), ' ', helpButton('worker'));
}

function header(task: Task, view: ProjectView): Node {
  return el(
    'header',
    { class: 'detail-head' },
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
  return el('section', { class: 'detail-section', 'aria-label': 'Actions' }, helpHeading('Actions', 'your-turn'), ...plans.map(({ title, plan }) => el('div', { class: 'task-action' }, el('p', { class: 'task-action-title' }, title), actionControl(projectId, plan))));
}

/** The review loop section of the open task; the data counts only while it belongs to this task. */
function loopSection(state: State, task: Task, view: ProjectView): Node | null {
  const { route } = state;
  const mine = route.name === 'task' && state.reviewFor === detailKey(route.projectId, task.id);
  return reviewLoopSection({ projectId: route.name === 'task' ? route.projectId : '', task, view, data: mine ? state.review : null, error: mine ? state.reviewError : null });
}

/** What redraws the panel when the review data changes. */
function reviewKey(state: State): unknown[] {
  return [reviewUi.version, state.review, state.reviewError?.code, state.snapshot?.review];
}

function problem(state: State): Node[] {
  const { detailError, snapshotError } = state;
  const error = detailError ?? snapshotError;
  return [el('p', { class: 'file-error' }, ...(error === null ? ['Loading task…'] : [`The task cannot be shown: ${error.message} `, mono(error.code, 'muted')]))];
}

export interface TaskPanelActions {
  /** Closes the panel (the route goes back to the tasks view). */
  readonly close: () => void;
}

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((node) => !node.matches(':disabled') && node.closest('[hidden]') === null && node.getAttribute('tabindex') !== '-1');
}

function rowOf(taskId: string): HTMLElement | null {
  for (const link of document.querySelectorAll<HTMLElement>('a.task-link')) {
    if (link.getAttribute('data-key') === taskId && link.closest('[hidden]') === null) {
      return link;
    }
  }
  return null;
}

class Panel implements TaskPanel {
  readonly root: HTMLElement;
  private readonly overlay: HTMLElement;
  private readonly dialog: HTMLElement;
  private readonly title = el('h2', { id: 'task-panel-title', class: 'detail-title' });
  private readonly body = new Region(el('div', { class: 'detail-body' }));
  private readonly notices = new Region(el('div', { class: 'action-notices', 'aria-live': 'polite' }));
  private readonly trail = new Region(el('div', { class: 'crumbs' }));
  private readonly sourceShown = new Set<string>();
  private openFor: string | null = null;
  private opener: HTMLElement | null = null;

  constructor(
    private readonly actions: TaskPanelActions,
    private readonly background: HTMLElement,
  ) {
    const close = el('button', { type: 'button', class: 'button task-close', 'aria-label': 'Close task panel', 'data-key': 'task-close' }, 'Close');
    close.addEventListener('click', actions.close);
    this.dialog = el('aside', { class: 'task-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'task-panel-title', tabindex: '-1' }, el('div', { class: 'task-dialog-bar' }, this.trail.root, el('div', { class: 'task-dialog-title' }, this.title, close)), this.notices.root, this.body.root);
    const backdrop = el('div', { class: 'task-backdrop' });
    backdrop.addEventListener('click', actions.close);
    this.overlay = el('div', { class: 'task-overlay', hidden: '' }, backdrop, this.dialog);
    this.root = this.overlay;
    this.dialog.addEventListener('keydown', (event) => {
      this.onKey(event);
    });
    document.addEventListener('focusin', (event) => {
      if (this.openFor !== null && event.target instanceof Node && !this.overlay.contains(event.target)) {
        this.dialog.focus();
      }
    });
  }

  private onKey(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.actions.close();
      return;
    }
    if (event.key !== 'Tab') {
      return;
    }
    const nodes = focusables(this.dialog);
    const [first] = nodes;
    const last = nodes.at(-1);
    const active = document.activeElement;
    if (first === undefined || last === undefined) {
      event.preventDefault();
    } else if (event.shiftKey && (active === first || active === this.dialog)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  private show(taskId: string): void {
    if (this.openFor === null) {
      const active = document.activeElement;
      this.opener = active instanceof HTMLElement && active !== document.body ? active : null;
      this.overlay.hidden = false;
      this.background.inert = true;
      document.documentElement.classList.add('dialog-open');
      this.dialog.focus();
    } else if (this.openFor !== taskId) {
      this.body.root.scrollTop = 0;
      this.dialog.focus();
    }
    this.openFor = taskId;
  }

  private hide(): void {
    const taskId = this.openFor;
    this.openFor = null;
    this.overlay.hidden = true;
    this.background.inert = false;
    document.documentElement.classList.remove('dialog-open');
    this.body.reset();
    keepLive(new Set());
    const target = (taskId === null ? null : rowOf(taskId)) ?? (this.opener?.isConnected === true ? this.opener : null);
    this.opener = null;
    target?.focus();
  }

  private build(state: State, taskId: string): Node[] {
    const { route, snapshot } = state;
    const task = snapshot?.tasks.find((item) => item.id === taskId);
    if (route.name !== 'task' || snapshot === null || task === undefined) {
      return problem(state);
    }
    const files = state.detailFor === detailKey(route.projectId, taskId) ? state.detail?.files : undefined;
    const key = detailKey(route.projectId, task.id);
    const onToggle = (): void => {
      if (!this.sourceShown.delete(key)) {
        this.sourceShown.add(key);
      }
      this.body.reset();
      this.body.set(null, () => this.build(state, taskId));
    };
    const brief = el('section', { class: 'detail-section' }, helpHeading('Brief', 'brief'), ...(files === undefined ? [muted('Loading…')] : briefNodes(files.brief, { source: this.sourceShown.has(key), onToggle })));
    return [
      header(task, snapshot),
      actionsSection(route.projectId, task, snapshot),
      brief,
      ...pathsSection(task),
      dependenciesSection(route.projectId, task),
      checksSection(files?.checks ?? null),
      approvalSection(task),
      runsSection(route.projectId, task, launchesOf(snapshot, task.id), snapshot),
      changesSection(route.projectId, task),
      loopSection(state, task, snapshot),
      reviewSection(task),
      closureSection(route.projectId, task),
    ].filter((node) => node !== null);
  }

  private titleNodes(state: State, taskId: string): Node[] {
    const task = state.snapshot?.tasks.find((item) => item.id === taskId);
    if (task === undefined || state.snapshot === null) {
      return [mono(taskId)];
    }
    const pill = taskPill(task, state.snapshot, turnItems(state.snapshot));
    return [mono(taskId), document.createTextNode(' '), pillEl(pill), document.createTextNode(' '), helpButton(statusHelpKey(pill.label))];
  }

  private bodyKey(state: State, task: Task | undefined, plans: readonly { readonly plan: ActionPlan }[]): unknown[] {
    const { route, snapshot } = state;
    return [route, task, snapshot?.launches.filter((launch) => launch.task === task?.id), snapshot?.next, snapshot?.features, snapshot?.workers, task?.title, plans.map(({ plan }) => plan.key), actionState.version, reviewKey(state), state.detailFor, state.detail, state.detailError?.code, state.snapshotError?.code, Boolean(snapshot), route.name === 'task' && this.sourceShown.has(detailKey(route.projectId, route.taskId))];
  }

  update(state: State): void {
    const { route, snapshot } = state;
    if (route.name !== 'task') {
      if (this.openFor !== null) {
        this.hide();
      }
      return;
    }
    this.show(route.taskId);
    const task = snapshot?.tasks.find((item) => item.id === route.taskId);
    const crumbs = crumbsOf(state);
    this.title.replaceChildren(...this.titleNodes(state, route.taskId));
    this.trail.set(crumbs, () => [breadcrumbNav(crumbs)]);
    this.notices.set([actionState.version], noticeNodes);
    this.body.set(this.bodyKey(state, task, plansOf(task, snapshot)), () => this.build(state, route.taskId));
  }
}

export function createTaskPanel(actions: TaskPanelActions, background: HTMLElement): TaskPanel {
  return new Panel(actions, background);
}
