import type { Launch, ProjectSnapshotData } from '../../../src/api/contract.js';
import { el, elapsedEl, mono, muted, pillEl } from '../dom.js';
import { formatElapsed, formatSpan, formatTimestamp } from '../format.js';
import { isActive, modelOf, newestLaunches } from '../model.js';
import { runPath, taskPath } from '../routes.js';
import { launchPill } from '../rows.js';
import { workerEl } from './task-table.js';

function took(launch: Launch): Node {
  if (isActive(launch)) {
    return elapsedEl(launch.startedAt, formatElapsed(Date.now() - Date.parse(launch.startedAt)));
  }
  const span = launch.finishedAt === null ? undefined : formatSpan(launch.startedAt, launch.finishedAt);
  return span === undefined ? muted('–') : mono(span);
}

function row(snapshot: ProjectSnapshotData, launch: Launch): HTMLTableRowElement {
  const runCell = launch.runId === null ? muted('no run folder yet') : el('a', { class: 'mono run-link', href: runPath(snapshot.id, launch.runId), title: 'Open the events of this run' }, launch.runId);
  return el(
    'tr',
    {},
    el('td', { class: 'c-run-id' }, runCell),
    el('td', { class: 'c-task-id', 'data-label': 'Task' }, el('a', { class: 'mono', href: taskPath(snapshot.id, launch.task) }, launch.task)),
    el('td', { class: 'c-worker', 'data-label': 'Worker' }, workerEl(launch.worker, modelOf(snapshot, launch.worker))),
    el('td', { class: 'c-status' }, pillEl(launchPill(launch))),
    el('td', { class: 'c-time', 'data-label': 'Started' }, mono(formatTimestamp(launch.startedAt))),
    el('td', { class: 'c-time', 'data-label': 'Took' }, took(launch)),
  );
}

/** Every launch of the project, the newest first, each linking to its run. */
export function runsTable(snapshot: ProjectSnapshotData): Node[] {
  const launches = newestLaunches(snapshot);
  if (launches.length === 0) {
    return [el('div', { class: 'panel empty' }, el('p', {}, 'No worker has run in this project yet.'), el('p', { class: 'muted' }, 'A run appears here once a task is started from the inbox or the tasks view.'))];
  }
  const head = ['Run', 'Task', 'Worker', 'Status', 'Started', 'Took'];
  return [el('table', { class: 'grid runs-index', 'aria-label': 'Runs' }, el('thead', {}, el('tr', {}, ...head.map((name) => el('th', { scope: 'col' }, name)))), el('tbody', {}, ...launches.map((launch) => row(snapshot, launch))))];
}
