import type { ProjectSnapshotData } from '../../../src/api/contract.js';
import type { FeatureInboxItem } from '../../../src/api/feature-contract.js';
import { actionState } from '../action-state.js';
import { planFor, type ActionPlan } from '../actions.js';
import { commandBlock, el, elapsedEl } from '../dom.js';
import { formatElapsed } from '../format.js';
import { helpButton } from '../help.js';
import { activeLaunchesOf, modelOf, type ProjectView } from '../model.js';
import { Region } from '../region.js';
import { loopLabel, loopOf } from '../review-model.js';
import { runPath, taskPath } from '../routes.js';
import { inboxLead, pipelineChips, pipelineSummary } from '../shell-model.js';
import { turnItems, type TurnItem, type TurnKind } from '../turn.js';
import { actionControl } from './action-control.js';
import { createFirstVisitHint } from './first-visit.js';
import { documentCard } from './inbox-documents.js';

export interface InboxView {
  readonly root: HTMLElement;
  update(snapshot: ProjectSnapshotData): void;
}

const BADGES: Readonly<Record<TurnKind, string>> = {
  approve: 'APPROVE',
  reapprove: 'APPROVE',
  'review-clean': 'REVIEW',
  'review-limit': 'REVIEW',
  'review-failed': 'REVIEW',
  review: 'REVIEW',
  apply: 'APPLY',
  stale: 'STALE',
  start: 'START',
  'accept-feature': 'ACCEPT',
  blocked: 'BLOCKED',
};

/** Items whose command the operator chose to see stay open when the list is redrawn. */
const openCli = new Set<string>();

function cliToggle(key: string, block: HTMLElement): HTMLButtonElement {
  const open = openCli.has(key);
  const toggle = el('button', { type: 'button', class: 'cli-toggle mono', 'aria-expanded': String(open) }, open ? 'hide cli' : 'show cli');
  block.toggleAttribute('hidden', !open);
  toggle.addEventListener('click', () => {
    const show = block.hasAttribute('hidden');
    block.toggleAttribute('hidden', !show);
    toggle.setAttribute('aria-expanded', String(show));
    toggle.textContent = show ? 'hide cli' : 'show cli';
    if (show) {
      openCli.add(key);
    } else {
      openCli.delete(key);
    }
  });
  return toggle;
}

function card(projectId: string, item: TurnItem, title: string | null, plan: ActionPlan | null): HTMLLIElement {
  const command = commandBlock(item.command, item.title);
  return el(
    'li',
    { class: `card turn-item turn-${item.kind}` },
    el('div', { class: 'card-head' }, el('span', { class: 'badge mono' }, BADGES[item.kind]), el('h3', { class: 'turn-title' }, item.title), item.taskId === null ? null : el('a', { class: 'mono small-link', href: taskPath(projectId, item.taskId) }, 'open task')),
    title === null ? null : el('p', { class: 'turn-subject' }, title),
    el('p', { class: 'turn-detail mono' }, item.detail),
    el('div', { class: 'card-actions' }, plan === null ? null : actionControl(projectId, plan), cliToggle(item.key, command)),
    command,
  );
}

interface Waiting {
  readonly items: readonly TurnItem[];
  readonly documents: readonly FeatureInboxItem[];
}

function cards(projectId: string, { items, documents }: Waiting, titles: ReadonlyMap<string, string | null>, plans: ReadonlyMap<string, ActionPlan | null>): Node[] {
  if (items.length === 0 && documents.length === 0) {
    return [el('p', { class: 'quiet' }, 'Nothing waits for you.')];
  }
  return [el('ul', { class: 'turn-list' }, ...documents.map((item) => documentCard(projectId, item)), ...items.map((item) => card(projectId, item, item.taskId === null ? null : (titles.get(item.taskId) ?? null), plans.get(item.key) ?? null)))];
}

function pipeline(snapshot: ProjectSnapshotData): Node[] {
  const chips = pipelineChips(snapshot);
  if (chips.length === 0) {
    return [el('span', { class: 'pipeline-label mono' }, 'PIPELINE'), el('span', { class: 'muted' }, 'No tasks yet.')];
  }
  return [
    el('span', { class: 'pipeline-label mono' }, 'PIPELINE'),
    el('ul', { class: 'pipeline-chips' }, ...chips.map((chip) => el('li', {}, el('a', { class: `pipe-chip pipe-${chip.tone} mono`, href: taskPath(snapshot.id, chip.taskId), 'aria-label': `${chip.taskId}: ${chip.label}` }, el('span', { class: 'pipe-dot', 'aria-hidden': 'true' }), chip.taskId)))),
    el('span', { class: 'pipeline-summary mono' }, pipelineSummary(snapshot)),
  ];
}

function loopLabelOf(snapshot: ProjectSnapshotData, taskId: string): string | null {
  const loop = loopOf(snapshot, taskId);
  return loop === undefined ? null : loopLabel(loop);
}

function running(snapshot: ProjectSnapshotData): Node[] {
  const launches = activeLaunchesOf(snapshot);
  if (launches.length === 0) {
    return [];
  }
  const rows = launches.map((launch) => {
    const model = modelOf(snapshot, launch.worker);
    const label = loopLabelOf(snapshot, launch.task);
    const parts = [
      el('span', { class: 'run-row-task' }, el('span', { class: 'pulse', 'aria-hidden': 'true' }), launch.task),
      el('span', { class: 'run-row-who' }, model === null ? launch.worker : `${launch.worker} · ${model}`),
      label === null ? null : el('span', { class: 'run-row-who' }, label),
      elapsedEl(launch.startedAt, formatElapsed(Date.now() - Date.parse(launch.startedAt))),
      el('span', { class: 'run-row-go' }, launch.runId === null ? 'starting' : 'follow →'),
    ];
    return el('li', {}, launch.runId === null ? el('div', { class: 'run-row mono' }, ...parts) : el('a', { class: 'run-row mono', href: runPath(snapshot.id, launch.runId), title: 'Follow the events of this run' }, ...parts));
  });
  return [el('h2', { class: 'section-label mono' }, 'RUNNING NOW'), el('ul', { class: 'run-rows' }, ...rows)];
}

function documentsOf(snapshot: ProjectView): readonly FeatureInboxItem[] {
  return snapshot.documentLoop?.waiting ?? [];
}

/** The start view of a project: what waits for the operator, the pipeline, and what runs now. */
export function createInboxView(): InboxView {
  const lead = el('span', { class: 'muted' });
  const pipe = new Region(el('div', { class: 'pipeline' }));
  const turn = new Region(el('div', { class: 'turn', 'aria-live': 'polite' }));
  const live = new Region(el('section', { class: 'running', 'aria-label': 'Running now' }));
  const root = el('div', { class: 'view view-inbox' }, el('div', { class: 'view-head' }, el('h1', { class: 'view-title' }, 'Inbox'), helpButton('your-turn'), lead), createFirstVisitHint(), pipe.root, turn.root, live.root);
  return {
    root,
    update(snapshot) {
      lead.textContent = inboxLead(snapshot);
      const items = turnItems(snapshot);
      const titles = new Map(snapshot.tasks.map((task) => [task.id, task.title]));
      const plans = new Map(items.map((item) => [item.key, planFor(snapshot, item)]));
      const documents = documentsOf(snapshot);
      pipe.set(pipelineChips(snapshot).map((chip) => [chip.taskId, chip.tone, chip.label]), () => pipeline(snapshot));
      turn.set([items, documents, [...titles], [...plans], actionState.version], () => cards(snapshot.id, { items, documents }, titles, plans));
      live.set(snapshot.launches.map((launch) => [launch.id, launch.state, launch.runId, launch.startedAt, launch.worker, launch.task, loopLabelOf(snapshot, launch.task)]), () => running(snapshot));
    },
  };
}
