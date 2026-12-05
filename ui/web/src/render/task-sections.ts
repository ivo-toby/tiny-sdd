import type { Launch, Task, TaskFileView } from '../../../src/api/contract.js';
import { checkLines } from './task-files.js';
import { helpHeading } from '../help.js';
import type { HelpKey } from '../help-texts.js';
import { el, elapsedEl, ids, label, mono, muted, pillEl } from '../dom.js';
import { formatElapsed, formatSpan, formatTimestamp } from '../format.js';
import { isActive, modelOf, type ProjectView } from '../model.js';
import { workerEl } from './task-table.js';
import { runPath, taskPath } from '../routes.js';
import { launchPill, statusPill } from '../rows.js';
import { verificationCell } from './verification.js';

export type Section = HTMLElement;

function section(title: string, help: HelpKey | null, ...body: (Node | string | null)[]): Section {
  return el('section', { class: 'detail-section' }, help === null ? label(title) : helpHeading(title, help), ...body);
}

function pathList(paths: readonly string[]): Node {
  if (paths.length === 0) {
    return muted('none');
  }
  return el('ul', { class: 'path-list' }, ...paths.map((path) => el('li', {}, el('code', { class: 'mono' }, path))));
}

export function pathsSection(task: Task): Section[] {
  return [section('Allowed paths', 'allowed', pathList(task.allow)), section('Protected paths', 'protected', pathList(task.protect))];
}

export function dependenciesSection(projectId: string, task: Task): Section {
  const link = (id: string): string => taskPath(projectId, id);
  const rows = [
    el('div', { class: 'kv' }, el('dt', {}, 'Depends on'), el('dd', {}, task.dependsOn.length === 0 ? muted('none') : ids(task.dependsOn, link))),
    el('div', { class: 'kv' }, el('dt', {}, 'Dependents'), el('dd', {}, task.dependents.length === 0 ? muted('none') : ids(task.dependents, link))),
  ];
  return section('Dependencies', 'dependencies', el('dl', { class: 'kv-list' }, ...rows));
}

export function approvalSection(task: Task): Section {
  const approval = task.approval;
  if (approval === null) {
    return section('Approval', 'approve', muted('Not approved yet.'));
  }
  const state = freshness(approval.current);
  return section(
    'Approval',
    'approve',
    el('p', {}, state, ' ', mono(approval.by), ' ', muted(formatTimestamp(approval.approvedAt))),
    el('p', { class: 'reason' }, approval.reason),
    approval.current ? null : muted('The inputs changed after this approval. Approve the task again.'),
  );
}

function runRow(projectId: string, launch: Launch, task: Task, view: ProjectView): HTMLTableRowElement {
  const active = isActive(launch);
  const end = launch.finishedAt;
  const span = end === null ? undefined : formatSpan(launch.startedAt, end);
  const duration = active ? elapsedEl(launch.startedAt, formatElapsed(Date.now() - Date.parse(launch.startedAt))) : mono(span ?? '–');
  const run = launch.runId;
  return el(
    'tr',
    {},
    el('td', { class: 'c-run-id' }, run === null ? muted('no run yet') : el('a', { class: 'mono run-link', href: runPath(projectId, run), title: 'Open the events of this run' }, run), run !== null && task.applied?.runId === run ? el('span', { class: 'tag' }, 'applied') : null),
    el('td', { 'data-label': 'Worker' }, workerEl(launch.worker, modelOf(view, launch.worker))),
    el('td', { 'data-label': 'Outcome' }, pillEl(launchPill(launch)), launch.errorCode === null ? null : mono(` ${launch.errorCode}`, 'muted'), launch.errorMessage === null ? null : el('p', { class: 'launch-message' }, launch.errorMessage)),
    el('td', { 'data-label': 'Duration' }, duration),
    verificationCell(projectId, task, launch),
  );
}

export function runsSection(projectId: string, task: Task, launches: readonly Launch[], view: ProjectView): Section {
  if (launches.length === 0) {
    return section('Runs', 'run', muted('No worker has run this task.'));
  }
  const head = ['Run', 'Worker', 'Outcome', 'Duration', 'Checks'];
  return section(
    'Runs',
    'run',
    el('table', { class: 'grid runs-table' }, el('thead', {}, el('tr', {}, ...head.map((name) => el('th', { scope: 'col' }, name)))), el('tbody', {}, ...launches.map((launch) => runRow(projectId, launch, task, view)))),
  );
}

function verdictPill(verdict: string): Node {
  const known = verdict === 'accepted' || verdict === 'blocked';
  return pillEl(known ? statusPill(verdict) : { tone: 'muted', label: verdict });
}

function freshness(current: boolean | null): Node | null {
  if (current === null) {
    return null;
  }
  return pillEl(current ? { tone: 'ok', label: 'current' } : { tone: 'stale', label: 'stale' });
}

export function reviewSection(task: Task): Section {
  const review = task.review;
  if (review === null) {
    return section('Review', 'review', muted(task.applied === null ? 'No review yet.' : 'The applied run has no review yet.'));
  }
  const fresh = freshness(review.current);
  return section('Review', 'review', el('p', {}, verdictPill(review.verdict), ' ', fresh, ' ', mono(review.by), ' ', muted(formatTimestamp(review.reviewedAt))), review.appliedFromRun === null ? null : el('p', { class: 'muted' }, 'Reviewed run ', mono(review.appliedFromRun.runId)));
}

export function closureSection(projectId: string, task: Task): Section | null {
  const closure = task.closure;
  if (closure === null) {
    return null;
  }
  return section(
    closure.kind === 'superseded' ? 'Superseded' : 'Closed',
    closure.kind === 'superseded' ? 'status:superseded' : 'status:closed',
    el('p', {}, mono(closure.by), ' ', muted(formatTimestamp(closure.closedAt))),
    el('p', { class: 'reason' }, closure.reason),
    closure.supersededBy.length === 0 ? null : el('p', {}, 'Replaced by ', ids(closure.supersededBy, (id) => taskPath(projectId, id))),
  );
}

export function checksSection(view: TaskFileView | null): Section {
  if (view === null) {
    return section('Checks', 'checks', muted('This task declares no checks manifest.'));
  }
  return section('Checks', 'checks', ...checkLines(view));
}
