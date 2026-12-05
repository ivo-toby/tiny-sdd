import type { ProjectSnapshotData, ProjectSummary } from '../../../src/api/contract.js';
import { commandBlock, el, mono, muted } from '../dom.js';
import { formatClock } from '../format.js';
import { ADD_PROJECT_COMMAND, isRepairable, unavailableFix } from '../hints.js';
import { isActive } from '../model.js';
import { Region } from '../region.js';
import { ADD_PATH, SETTINGS_PATH, projectPath, repairPath } from '../routes.js';
import type { State } from '../store.js';
import { turnItems, yourTurnCount } from '../turn.js';

export interface ProjectsView {
  readonly root: HTMLElement;
  update(state: State): void;
}

interface Counts {
  readonly turn: number;
  readonly running: number;
}

function countsOf(snapshot: ProjectSnapshotData | undefined): Counts | null {
  if (snapshot === undefined) {
    return null;
  }
  return { turn: yourTurnCount(turnItems(snapshot)), running: snapshot.launches.filter(isActive).length };
}

function turnBody(counts: Counts | null): Node {
  if (counts === null) {
    return muted('–');
  }
  return counts.turn > 0 ? el('span', { class: 'pill pill-turn' }, `${String(counts.turn)} waits for you`) : muted('none');
}

function turnCell(counts: Counts | null): HTMLTableCellElement {
  return el('td', { class: 'c-turn', 'data-label': 'Your turn' }, turnBody(counts));
}

function availableRow(project: ProjectSummary, snapshot: ProjectSnapshotData | undefined): HTMLTableRowElement {
  const counts = countsOf(snapshot);
  const stamp = project.refreshedAt;
  return el(
    'tr',
    {},
    el('td', { class: 'c-name' }, el('a', { class: 'strong', href: projectPath(project.id), 'data-key': project.id }, project.name)),
    el('td', { class: 'c-path' }, el('span', { class: 'scroll-inline' }, mono(project.path, 'muted'))),
    el('td', { class: 'c-avail', 'data-label': 'State' }, el('span', { class: 'pill pill-ok' }, 'available')),
    turnCell(counts),
    el('td', { class: 'c-count', 'data-label': 'Running' }, mono(counts === null ? '–' : String(counts.running))),
    el('td', { class: 'c-time', 'data-label': 'Refreshed' }, mono(stamp === null ? '–' : formatClock(stamp))),
  );
}

function unavailableRows(project: ProjectSummary): HTMLTableRowElement[] {
  const reason = project.reason;
  const fix = reason === undefined ? null : unavailableFix(reason.code, project.id, project.path);
  return [
    el(
      'tr',
      { class: 'is-unavailable' },
      el('td', { class: 'c-name' }, el('span', { class: 'strong' }, project.name)),
      el('td', { class: 'c-path' }, el('span', { class: 'scroll-inline' }, mono(project.path, 'muted'))),
      el('td', { class: 'c-avail', 'data-label': 'State' }, el('span', { class: 'pill pill-blocked' }, 'unavailable')),
      el(
        'td',
        { class: 'c-fix', colspan: '3' },
        reason === undefined ? null : el('p', { class: 'reason' }, reason.message, ' ', mono(reason.code, 'muted')),
        reason !== undefined && isRepairable(reason.code) && el('p', {}, el('a', { class: 'button small', href: repairPath(project.id) }, `Repair ${project.name}`)),
        fix === null ? null : commandBlock(fix, `fix ${project.name}`),
      ),
    ),
  ];
}

function table(state: State, projects: readonly ProjectSummary[]): HTMLElement {
  const head = ['Project', 'Path', 'State', 'Your turn', 'Running', 'Refreshed'];
  const rows = projects.flatMap((project) => (project.available ? [availableRow(project, state.snapshots.get(project.id))] : unavailableRows(project)));
  return el(
    'table',
    { class: 'grid projects-table' },
    el('thead', {}, el('tr', {}, ...head.map((name) => el('th', { scope: 'col' }, name)))),
    el('tbody', {}, ...rows),
  );
}

function addLink(): HTMLElement {
  return el('a', { class: 'button primary', href: ADD_PATH }, 'Add project');
}

function empty(): HTMLElement {
  return el(
    'div',
    { class: 'panel empty' },
    el('p', {}, 'No project is registered yet.'),
    el('p', {}, addLink()),
    el('p', { class: 'muted' }, 'Or register a project folder with:'),
    commandBlock(ADD_PROJECT_COMMAND, 'register a project'),
  );
}

function body(state: State): Node[] {
  if (state.projects === null) {
    const error = state.projectsError;
    return [el('p', { class: 'muted' }, ...(error === null ? ['Loading projects…'] : [`The project list cannot be read: ${error.message} `, mono(error.code, 'muted')]))];
  }
  return [state.projects.length === 0 ? empty() : table(state, state.projects)];
}

export function createProjectsView(): ProjectsView {
  const content = new Region(el('div', { class: 'projects-body' }));
  const root = el('section', { class: 'page-section' }, el('div', { class: 'page-head' }, el('h1', {}, 'Projects'), el('span', { class: 'page-head-actions' }, el('a', { class: 'button', href: SETTINGS_PATH }, 'Settings'), addLink())), content.root);
  return {
    root,
    update(state) {
      content.set([state.projects, state.projectsError?.code, [...state.snapshots.values()].map((snapshot) => [snapshot.id, snapshot.eventId, snapshot.refreshedAt])], () => body(state));
    },
  };
}
