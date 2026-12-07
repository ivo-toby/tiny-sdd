import type { ProjectSnapshotData } from '../../../src/api/contract.js';
import type { FeatureInboxItem } from '../../../src/api/feature-contract.js';
import { actionState } from '../action-state.js';
import { featureCard, taskCard, type CardSpec } from '../card-spec.js';
import { cards, forcedStarts, pruneCards } from '../card-state.js';
import { ensureChange } from '../change-summary.js';
import { elapsedEl, el } from '../dom.js';
import { runToAccept } from '../facts-model.js';
import { formatElapsed } from '../format.js';
import { helpButton } from '../help.js';
import { activeLaunchesOf, modelOf, type ProjectView } from '../model.js';
import { Region } from '../region.js';
import { loopLabel, loopOf } from '../review-model.js';
import { runPath } from '../routes.js';
import { inboxLead } from '../shell-model.js';
import { boardOf, stageOf } from '../stage-model.js';
import { turnItems } from '../turn.js';
import { boardNodes } from './board.js';
import { createFirstVisitHint } from './first-visit.js';
import { documentCard } from './inbox-documents.js';
import { taskCardEl } from './task-card.js';

export interface InboxView {
  readonly root: HTMLElement;
  update(snapshot: ProjectSnapshotData): void;
}

interface Waiting {
  readonly specs: readonly CardSpec[];
  readonly documents: readonly FeatureInboxItem[];
}

function cardNodes(projectId: string, { specs, documents }: Waiting): Node[] {
  if (specs.length === 0 && documents.length === 0) {
    return [el('p', { class: 'quiet' }, 'Nothing waits for you.')];
  }
  return [el('ul', { class: 'turn-list' }, ...documents.map((item) => documentCard(projectId, item)), ...specs.map((spec) => taskCardEl(projectId, spec)))];
}

function boardKey(snapshot: ProjectSnapshotData): unknown {
  return boardOf(snapshot);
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

/** The cards the operator is asked about, one per part or feature, in the order of urgency. */
function specsOf(snapshot: ProjectSnapshotData): CardSpec[] {
  const items = turnItems(snapshot, forcedStarts(snapshot.id));
  return items.flatMap((item) => {
    const task = item.taskId === null ? undefined : snapshot.tasks.find((candidate) => candidate.id === item.taskId);
    if (item.taskId === null) {
      return featureCard(snapshot.id, snapshot, item) ?? [];
    }
    return task === undefined ? [] : [taskCard(snapshot.id, snapshot, item, task)];
  });
}

/** Starts reading the size of the change for every part that waits for the operator's OK. */
function readChanges(snapshot: ProjectSnapshotData): void {
  for (const task of snapshot.tasks) {
    if (stageOf(snapshot, task).step === 'accept') {
      ensureChange(snapshot.id, runToAccept(snapshot, task, loopOf(snapshot, task.id)));
    }
  }
}

/** The start view of a project: the board, what waits for the operator, and what runs now. */
export function createInboxView(): InboxView {
  const lead = el('span', { class: 'muted' });
  const board = new Region(el('section', { class: 'board', 'aria-label': 'Where everything is' }));
  const turn = new Region(el('div', { class: 'turn', 'aria-live': 'polite' }));
  const live = new Region(el('section', { class: 'running', 'aria-label': 'Running now' }));
  const root = el('div', { class: 'view view-inbox' }, el('div', { class: 'view-head' }, el('h1', { class: 'view-title' }, 'Inbox'), helpButton('your-turn'), lead), createFirstVisitHint(), board.root, turn.root, live.root);
  return {
    root,
    update(snapshot) {
      pruneCards(snapshot.id, snapshot);
      readChanges(snapshot);
      lead.textContent = inboxLead(snapshot);
      const specs = specsOf(snapshot);
      const documents = documentsOf(snapshot);
      const withCard = new Set(specs.flatMap((spec) => (spec.taskId === null ? [] : [spec.taskId])));
      board.set([boardKey(snapshot), [...withCard]], () => boardNodes(snapshot, withCard));
      turn.set([specs, documents, actionState.version, [...cards.parked]], () => cardNodes(snapshot.id, { specs, documents }));
      live.set(snapshot.launches.map((launch) => [launch.id, launch.state, launch.runId, launch.startedAt, launch.worker, launch.task, loopLabelOf(snapshot, launch.task)]), () => running(snapshot));
    },
  };
}
