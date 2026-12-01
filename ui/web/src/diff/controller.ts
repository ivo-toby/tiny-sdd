import * as reviewApi from '../review-api.js';
import * as api from './api.js';
import type { DiffAnnotation } from './annotations.js';
import { findingAnnotations } from './findings.js';
import { fetchSize, type Gap } from './model.js';
import { defaultScope, fileKey, formatHash, parseHash, type ChangesHash, type DiffSubject, type ScopeName } from './paths.js';
import { changes, loadsOf, resetChanges, type Layout } from './store.js';
import type { Route } from '../routes.js';
import { notify } from '../store.js';

const UNAUTHENTICATED = 'UNAUTHENTICATED';
const WIDE_QUERY = '(min-width: 1100px)';
const LAYOUT_KEY = 'tiny-sdd-ui.diff-layout';

export interface ChangesHooks {
  /** The session is gone: the controller shows the login view. */
  readonly authLost: () => void;
}

let hooks: ChangesHooks | undefined;
let watching = false;

function storedLayout(): Layout {
  try {
    return window.localStorage.getItem(LAYOUT_KEY) === 'split' ? 'split' : 'unified';
  } catch {
    return 'unified';
  }
}

function remember(layout: Layout): void {
  try {
    window.localStorage.setItem(LAYOUT_KEY, layout);
  } catch {
    // The choice then lasts until the page is closed.
  }
}

/** Side by side needs room: on a narrow screen the page shows the unified view whatever was chosen. */
export function isWide(): boolean {
  return window.matchMedia(WIDE_QUERY).matches;
}

export function effectiveLayout(): Layout {
  return isWide() ? changes.layout : 'unified';
}

function redraw(): void {
  changes.version += 1;
  notify();
}

function redrawFile(key: string): void {
  changes.dirty.add(key);
  notify();
}

function lostSession(code: string): boolean {
  if (code === UNAUTHENTICATED) {
    hooks?.authLost();
    return true;
  }
  return false;
}

async function load(key: string, projectId: string, subject: DiffSubject): Promise<void> {
  if (subject.kind === 'feature') {
    const reply = await api.getFeatureDiff(projectId, subject.id);
    if (changes.key !== key) {
      return;
    }
    changes.feature = reply.ok ? reply.data : null;
    changes.error = reply.ok || lostSession(reply.error.code) ? null : reply.error;
  } else {
    const reply = await api.getRunOrTaskDiff(projectId, subject, changes.scope);
    if (changes.key !== key) {
      return;
    }
    changes.run = reply.ok ? reply.data : null;
    changes.error = reply.ok || lostSession(reply.error.code) ? null : reply.error;
  }
  redraw();
  startFindings(key, projectId);
}

function startFindings(key: string, projectId: string): void {
  const taskId = changes.run?.taskId ?? null;
  if (changes.run !== null && taskId !== null) {
    void loadFindings(key, projectId, taskId, changes.run.runId);
  }
}

/** The findings of the review loop for the run on the page, when it has a review round; a missing review shows nothing. */
async function loadFindings(key: string, projectId: string, taskId: string, runId: string): Promise<void> {
  const reply = await reviewApi.getTaskReview(projectId, taskId);
  if (changes.key !== key) {
    return;
  }
  if (!reply.ok) {
    lostSession(reply.error.code);
    return;
  }
  setDiffAnnotations(findingAnnotations(reply.data.loop, runId));
}

function scopeFor(subject: DiffSubject, hash: ChangesHash): ScopeName {
  if (subject.kind === 'feature') {
    return 'task';
  }
  return hash.scope ?? defaultScope(subject);
}

function selectedOf(hash: ChangesHash, subject: DiffSubject): string | null {
  if (hash.file === null) {
    return null;
  }
  return fileKey(subject.kind === 'feature' ? hash.task : null, hash.file);
}

function watchWidth(): void {
  if (!watching) {
    watching = true;
    changes.layout = storedLayout();
    window.matchMedia(WIDE_QUERY).addEventListener('change', () => {
      if (changes.key !== null) {
        redraw();
      }
    });
    window.addEventListener('hashchange', () => {
      if (changes.key !== null) {
        syncHash();
      }
    });
  }
}

/** The address fragment of the open page may name another scope or file. */
function syncHash(): void {
  const { subject, projectId } = changes;
  if (subject === null || projectId === null) {
    return;
  }
  const hash = parseHash(window.location.hash);
  const scope = scopeFor(subject, hash);
  if (scope !== changes.scope) {
    open(projectId, subject, hash);
    return;
  }
  const selected = selectedOf(hash, subject);
  if (selected !== changes.selected) {
    changes.selected = selected;
    redraw();
  }
}

function open(projectId: string, subject: DiffSubject, hash: ChangesHash): void {
  const scope = scopeFor(subject, hash);
  const key = `${projectId}|${subject.kind}|${subject.id}|${scope}`;
  resetChanges();
  Object.assign(changes, { key, projectId, subject, scope, selected: selectedOf(hash, subject) });
  void load(key, projectId, subject);
}

/** Brings the changes page in line with a route; called on every route change. */
export function syncChanges(route: Route, next: ChangesHooks): void {
  hooks = next;
  if (route.name !== 'changes') {
    if (changes.key !== null) {
      resetChanges();
    }
    return;
  }
  watchWidth();
  const hash = parseHash(window.location.hash);
  const scope = scopeFor(route.subject, hash);
  const key = `${route.projectId}|${route.subject.kind}|${route.subject.id}|${scope}`;
  if (key === changes.key) {
    syncHash();
  } else {
    open(route.projectId, route.subject, hash);
  }
}

export function toggleAnnotations(): void {
  changes.showAnnotations = !changes.showAnnotations;
  redraw();
}

export function setLayout(layout: Layout): void {
  changes.layout = layout;
  remember(layout);
  redraw();
}

export function toggleFile(key: string): void {
  if (!changes.toggled.delete(key)) {
    changes.toggled.add(key);
  }
  redrawFile(key);
}

/** The scope of the open page, written into the address; the controller then reloads. */
export function chooseScope(scope: 'run' | 'task'): void {
  const hash = parseHash(window.location.hash);
  window.location.hash = formatHash({ ...hash, scope, file: null, task: null });
}

/** Remembers the file the keyboard moved to, and puts it in the address without adding a history entry. */
export function selectFile(key: string, hash: ChangesHash): void {
  changes.selected = key;
  window.history.replaceState(window.history.state, '', `${window.location.pathname}${formatHash(hash)}`);
}

/** Fetches the next lines of an unchanged stretch of a file from the run's retained workspace. */
export async function expandGap(file: { readonly key: string; readonly runId: string; readonly path: string }, gap: Gap): Promise<void> {
  const state = loadsOf(file.key);
  const { projectId } = changes;
  const have = state.loads.get(gap.index)?.lines ?? [];
  if (state.busy.has(gap.index) || projectId === null) {
    return;
  }
  const openKey = changes.key;
  state.busy.add(gap.index);
  state.errors.delete(gap.index);
  redrawFile(file.key);
  const count = fetchSize(gap, have.length);
  const reply = await api.getLines(projectId, { runId: file.runId, path: file.path, from: gap.from + have.length, count });
  if (changes.key !== openKey) {
    return;
  }
  state.busy.delete(gap.index);
  if (reply.ok) {
    state.loads.set(gap.index, { lines: [...have, ...reply.data.lines], done: reply.data.eof });
  } else if (!lostSession(reply.error.code)) {
    state.errors.set(gap.index, reply.error.message);
  }
  redrawFile(file.key);
}

/**
 * The hook for notes on lines: replaces the notes shown in the diff. Each note names a file (the path
 * as the diff shows it), a line of the new side, a short label and a text; all of it is drawn as text.
 * A note whose line is not on the page, or has none, is listed at the top of its file; a note without a
 * file (or for a file the diff does not touch) is listed above the files.
 */
export function setDiffAnnotations(annotations: readonly DiffAnnotation[]): void {
  changes.annotations = annotations;
  if (changes.key !== null) {
    redraw();
  }
}
