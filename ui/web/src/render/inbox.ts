import type { ProjectSnapshotData } from '../../../src/api/contract.js';
import { actionState } from '../action-state.js';
import { cards, pruneCards } from '../card-state.js';
import { readChanges } from '../card-list.js';
import { elapsedEl, el } from '../dom.js';
import { PHASE_LABEL } from '../feature-steps.js';
import { formatElapsed } from '../format.js';
import { helpButton } from '../help.js';
import { inboxGroups, type InboxGroup } from '../inbox-groups.js';
import { activeLaunchesOf, modelOf } from '../model.js';
import { Region } from '../region.js';
import { loopLabel, loopOf } from '../review-model.js';
import { runPath } from '../routes.js';
import { inboxLead } from '../shell-model.js';
import { createFirstVisitHint } from './first-visit.js';
import { documentCard, interviewCardEl } from './inbox-documents.js';
import { taskCardEl } from './task-card.js';

export interface InboxView {
  readonly root: HTMLElement;
  update(snapshot: ProjectSnapshotData): void;
}

function groupEl(projectId: string, group: InboxGroup): HTMLElement {
  return el(
    'section',
    { class: `inbox-group inbox-group-${group.phase}`, 'aria-label': group.title, 'data-group': group.key },
    el('header', { class: 'inbox-group-head' }, el('h2', { class: 'inbox-group-title' }, group.title), el('span', { class: `phase-badge phase-${group.phase} mono` }, PHASE_LABEL[group.phase]), el('a', { class: 'inbox-group-link', href: group.href }, `${group.linkText} →`)),
    el('ul', { class: 'turn-list' }, ...group.interviews.map((interview) => interviewCardEl(projectId, interview)), ...group.documents.map((item) => documentCard(projectId, item)), ...group.specs.map((spec) => taskCardEl(projectId, spec))),
  );
}

function groupNodes(projectId: string, groups: readonly InboxGroup[]): Node[] {
  return groups.length === 0 ? [el('p', { class: 'quiet' }, 'Nothing waits for you.')] : groups.map((group) => groupEl(projectId, group));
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

/** What waits for the operator, for all features together and grouped per feature, and what runs now. */
export function createInboxView(): InboxView {
  const lead = el('span', { class: 'muted' });
  const turn = new Region(el('div', { class: 'turn', 'aria-live': 'polite' }));
  const live = new Region(el('section', { class: 'running', 'aria-label': 'Running now' }));
  const root = el('div', { class: 'view view-inbox' }, el('div', { class: 'view-head' }, el('h1', { class: 'view-title' }, 'Inbox'), helpButton('your-turn'), lead), createFirstVisitHint(), turn.root, live.root);
  return {
    root,
    update(snapshot) {
      pruneCards(snapshot.id, snapshot);
      readChanges(snapshot);
      lead.textContent = inboxLead(snapshot);
      const groups = inboxGroups(snapshot);
      turn.set([groups, actionState.version, [...cards.parked]], () => groupNodes(snapshot.id, groups));
      live.set(snapshot.launches.map((launch) => [launch.id, launch.state, launch.runId, launch.startedAt, launch.worker, launch.task, loopLabelOf(snapshot, launch.task)]), () => running(snapshot));
    },
  };
}
