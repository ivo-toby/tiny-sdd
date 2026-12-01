import type { DiffFeatureData, DiffRunData, DiffSet } from '../../../src/diff/contract.js';
import { chooseScope, effectiveLayout, isWide, setLayout, toggleAnnotations } from '../diff/controller.js';
import { changesPath, type DiffSubject } from '../diff/paths.js';
import type { Changes } from '../diff/store.js';
import { el, mono } from '../dom.js';
import { runPath, taskPath } from '../routes.js';

export function totalsOf(set: DiffSet | null): string {
  if (set === null) {
    return '';
  }
  const more = set.omittedFiles === 0 ? '' : ` (${String(set.omittedFiles)} more not listed)`;
  return `${String(set.files.length)} ${set.files.length === 1 ? 'file' : 'files'}${more}, +${String(set.added)} −${String(set.removed)}`;
}

/** Events and Changes of a run as two tabs; the current one is not a link. */
export function runTabs(projectId: string, runId: string, current: 'events' | 'changes'): HTMLElement {
  const tab = (name: 'events' | 'changes', text: string, href: string): HTMLElement =>
    current === name ? el('span', { class: 'run-tab', 'aria-current': 'page' }, text) : el('a', { class: 'run-tab', href }, text);
  return el('nav', { class: 'run-tabs', 'aria-label': 'Views of this run' }, tab('events', 'Events', runPath(projectId, runId)), tab('changes', 'Changes', changesPath(projectId, { kind: 'run', id: runId })));
}

function pressed(button: HTMLButtonElement, on: boolean): HTMLButtonElement {
  button.setAttribute('aria-pressed', String(on));
  return button;
}

function choice(text: string, on: boolean, act: () => void): HTMLButtonElement {
  const button = pressed(el('button', { type: 'button', class: 'button small diff-choice' }, text), on);
  button.addEventListener('click', () => {
    act();
  });
  return button;
}

/** "This run" / "Whole task", for a run that builds on another. */
function scopeSwitch(changes: Changes): HTMLElement {
  return el('div', { class: 'diff-switch', role: 'group', 'aria-label': 'What the diff covers' }, choice('This run', changes.scope === 'run', () => { chooseScope('run'); }), choice('Whole task', changes.scope === 'task', () => { chooseScope('task'); }));
}

function layoutSwitch(changes: Changes): HTMLElement {
  const layout = isWide() ? effectiveLayout() : 'unified';
  return el('div', { class: 'diff-switch diff-layout-switch', role: 'group', 'aria-label': 'Layout' }, choice('Unified', layout === 'unified', () => { setLayout('unified'); }), choice('Side by side', layout === 'split' && changes.layout === 'split', () => { setLayout('split'); }));
}

const KEYS_HINT = 'Keys: ] and [ next and previous file, n and p next and previous hunk.';

/** Shows or hides the review findings; only offered when the run has some. */
function notesSwitch(changes: Changes): HTMLElement | null {
  if (changes.annotations.length === 0) {
    return null;
  }
  const count = changes.annotations.length;
  return el('div', { class: 'diff-switch diff-notes-switch', role: 'group', 'aria-label': 'Review findings' }, choice(`Review findings (${String(count)})`, changes.showAnnotations, toggleAnnotations));
}

export function toolbar(changes: Changes, revision: boolean): HTMLElement {
  return el('div', { class: 'diff-toolbar' }, revision ? scopeSwitch(changes) : null, layoutSwitch(changes), notesSwitch(changes), el('span', { class: 'muted diff-keys' }, KEYS_HINT));
}

function runLink(projectId: string, runId: string): Node {
  return el('a', { class: 'mono', href: runPath(projectId, runId) }, runId);
}

const SOURCE_TEXT: Readonly<Record<NonNullable<DiffRunData['source']> | 'none', string>> = { patch: 'From patch.diff', snapshots: 'Computed from the retained workspaces', none: '' };

function coverage(data: DiffRunData): string {
  if (data.scope === 'task' && data.chain.length > 1) {
    return `The whole task: ${String(data.chain.length)} runs`;
  }
  return data.baseRunId === null ? 'This run' : 'This run only, against the run it builds on';
}

/** What the diff of a run or task covers and where it comes from, in a few facts. */
export function runFacts(projectId: string, data: DiffRunData, subject: DiffSubject): Node[] {
  const facts: Node[] = [];
  if (data.taskId !== null) {
    facts.push(el('span', {}, 'Task ', el('a', { class: 'mono', href: taskPath(projectId, data.taskId) }, data.taskId)));
  }
  if (subject.kind === 'task') {
    facts.push(el('span', {}, 'Run ', runLink(projectId, data.runId)));
  }
  if (data.baseRunId !== null) {
    facts.push(el('span', {}, 'Builds on ', el('a', { class: 'mono', href: changesPath(projectId, { kind: 'run', id: data.baseRunId }) }, data.baseRunId)));
  }
  facts.push(el('span', {}, coverage(data)), el('span', {}, SOURCE_TEXT[data.source ?? 'none']));
  facts.push(el('span', { class: 'diff-totals mono' }, totalsOf(data.set)));
  return facts;
}

export function featureFacts(data: DiffFeatureData): Node[] {
  return [el('span', {}, `${String(data.groups.length)} ${data.groups.length === 1 ? 'task' : 'tasks'} with an applied or accepted run`), el('span', { class: 'diff-totals mono' }, `${String(data.fileCount)} files, +${String(data.added)} −${String(data.removed)}`)];
}

function problem(text: string, code: string | null): HTMLElement {
  return el('div', { class: 'run-notice run-notice-bad', role: 'status' }, text, code === null ? null : ' ', code === null ? null : mono(code, 'muted'));
}

function note(text: string): HTMLElement {
  return el('p', { class: 'run-notice', role: 'status' }, text);
}

/** What the page has to say about the data: a scope that cannot be built, cut patches, files left out, unchecked paths. */
export function runNotices(data: DiffRunData): Node[] {
  const nodes: Node[] = [];
  if (data.unavailable !== null) {
    nodes.push(problem(data.unavailable.message, data.unavailable.code));
  }
  nodes.push(...data.notes.map(note));
  if (data.set !== null && data.set.omittedFiles > 0) {
    nodes.push(note(`${String(data.set.omittedFiles)} more files changed but are not listed here (limit ${String(data.limits.maxFiles)} files).`));
  }
  if (data.set !== null && data.allowed === null) {
    nodes.push(note('The run kept no readable packet, so its paths are not checked against the allowed files.'));
  }
  return nodes;
}

export function featureNotices(data: DiffFeatureData): Node[] {
  const nodes: Node[] = data.skipped.map((skip) => note(`Task ${skip.taskId} is not in this list: ${skip.reason}`));
  if (data.overlaps.length > 0) {
    nodes.push(note(`More than one task changes ${data.overlaps.join(', ')}; each task shows its own change.`));
  }
  return nodes;
}

export function failureNotice(changes: Changes): Node[] {
  const { error } = changes;
  return error === null ? [] : [problem(`The changes cannot be shown: ${error.message}`, error.code)];
}
