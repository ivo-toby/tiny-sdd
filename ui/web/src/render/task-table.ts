import type { Launch } from '../../../src/api/contract.js';
import { commandBlock, el, elapsedEl, mono, muted, pillEl, ids } from '../dom.js';
import { formatElapsed } from '../format.js';
import { helpButton } from '../help.js';
import { runPath, taskPath } from '../routes.js';
import type { TaskRow } from '../rows.js';

export function workerEl(worker: string, model: string | null): HTMLSpanElement {
  return el('span', { class: 'worker' }, mono(worker), model === null ? null : mono(model, 'worker-model muted'));
}

function runningBody(projectId: string, launch: Launch | null): Node {
  if (launch === null) {
    return muted('–');
  }
  const elapsed = elapsedEl(launch.startedAt, formatElapsed(Date.now() - Date.parse(launch.startedAt)));
  if (launch.runId === null) {
    return elapsed;
  }
  return el('a', { class: 'run-link', href: runPath(projectId, launch.runId), title: 'Follow the events of this run' }, elapsed, ' ', el('span', { class: 'muted' }, 'follow'));
}

function runningCell(projectId: string, row: TaskRow): HTMLTableCellElement {
  return el('td', { class: 'c-run', 'data-label': 'Running' }, runningBody(projectId, row.launch));
}

function taskRowEl(projectId: string, row: TaskRow, selected: string | null, active: boolean): HTMLTableRowElement {
  const { task } = row;
  const isSelected = task.id === selected;
  const link = el('a', { class: 'task-link', href: taskPath(projectId, task.id), 'data-key': task.id, tabindex: active ? '0' : '-1', ...(isSelected ? { 'aria-current': 'page' } : {}) }, el('span', { class: 'task-head' }, mono(task.id, 'task-id'), task.feature === null ? null : mono(task.feature, 'task-feature muted')), task.title === null ? null : el('span', { class: 'task-title', title: task.title }, task.title));
  return el(
    'tr',
    { class: isSelected ? 'selected' : '' },
    el('td', { class: 'c-task' }, link),
    el('td', { class: 'c-status' }, pillEl(row.pill)),
    el('td', { class: 'c-worker', 'data-label': 'Worker' }, row.worker === null ? muted('–') : workerEl(row.worker, row.model)),
    el('td', { class: 'c-waits', 'data-label': 'Waits for' }, row.waitsFor.length === 0 ? muted('–') : ids(row.waitsFor, (id) => taskPath(projectId, id))),
    runningCell(projectId, row),
  );
}

const HEADERS = ['Task', 'Status', 'Worker', 'Waits for', 'Running'];

function headerCell(name: string): HTMLElement {
  return el('th', { scope: 'col' }, name, name === 'Status' ? ' ' : null, name === 'Status' ? helpButton('statuses') : null, name === 'Worker' ? ' ' : null, name === 'Worker' ? helpButton('worker') : null);
}

function moveFocus(table: HTMLTableElement, key: string): boolean {
  const links = [...table.querySelectorAll<HTMLAnchorElement>('a.task-link')];
  const at = links.findIndex((link) => link === document.activeElement);
  const target = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: links.length - 1 }[key];
  const next = target === undefined ? undefined : links[Math.min(Math.max(target, 0), links.length - 1)];
  if (next === undefined) {
    return false;
  }
  for (const link of links) {
    link.tabIndex = link === next ? 0 : -1;
  }
  next.focus();
  return true;
}

export function taskTable(projectId: string, rows: readonly TaskRow[], selected: string | null): Node[] {
  if (rows.length === 0) {
    return [
      el('div', { class: 'panel empty' }, el('p', {}, 'This project has no tasks yet.'), el('p', { class: 'muted' }, 'Add one with:'), commandBlock('tinysdd task add --id ID --brief PATH --allow FILE[,FILE]', 'add a task')),
    ];
  }
  const first = rows.find((row) => row.task.id === selected)?.task.id ?? rows[0]?.task.id;
  const table = el(
    'table',
    { class: 'grid task-table', 'aria-label': 'Tasks' },
    el('thead', {}, el('tr', {}, ...HEADERS.map(headerCell))),
    el('tbody', {}, ...rows.map((row) => taskRowEl(projectId, row, selected, row.task.id === first))),
  );
  table.addEventListener('keydown', (event) => {
    if (!event.altKey && !event.ctrlKey && !event.metaKey && moveFocus(table, event.key)) {
      event.preventDefault();
    }
  });
  return [table];
}
