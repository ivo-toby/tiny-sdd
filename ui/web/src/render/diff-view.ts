import type { DiffFile, DiffLimits, DiffRunData } from '../../../src/diff/contract.js';
import { effectiveLayout, expandGap, toggleFile } from '../diff/controller.js';
import { unplacedAnnotations } from '../diff/annotations.js';
import { fileKey, type DiffSubject } from '../diff/paths.js';
import { changes } from '../diff/store.js';
import { el, mono } from '../dom.js';
import { noteBox } from './diff-rows.js';
import { Region } from '../region.js';
import { featurePath, taskPath } from '../routes.js';
import type { State } from '../store.js';
import { fileSection, openByDefault, type FileView } from './diff-file.js';
import { failureNotice, featureFacts, featureNotices, runFacts, runNotices, runTabs, toolbar } from './diff-head.js';
import { installDiffKeys } from './diff-keys.js';
import { sidebarNodes } from './diff-sidebar.js';

export interface ChangesView {
  readonly root: HTMLElement;
  update(state: State): void;
}

interface Entry {
  readonly file: DiffFile;
  readonly group: string | null;
  readonly runId: string;
  readonly limits: DiffLimits;
}

function shownAnnotations(): typeof changes.annotations {
  return changes.showAnnotations ? changes.annotations : [];
}

/** Findings that name no file, or one this diff does not touch, in a list above the files. */
function unplacedNodes(): Node[] {
  const paths = (changes.run?.set?.files ?? []).map((file) => file.path);
  const notes = unplacedAnnotations(paths, shownAnnotations());
  if (notes.length === 0) {
    return [];
  }
  return [
    el(
      'div',
      { class: 'diff-unplaced', 'data-key': 'diff-unplaced' },
      el('p', { class: 'muted' }, 'Review findings that name no file shown in this diff:'),
      ...notes.map((note) => el('div', { class: 'diff-loose-item' }, note.file === null ? null : mono(note.file, 'muted'), ' ', noteBox(note))),
    ),
  ];
}

function isRevision(data: DiffRunData | null): boolean {
  return data !== null && (data.baseRunId !== null || data.chain.length > 1);
}

function titleOf(): Node[] {
  const { subject } = changes;
  if (subject === null) {
    return [];
  }
  const noun = subject.kind === 'run' ? 'run' : subject.kind;
  return [el('h1', { class: 'run-title' }, 'Changes of ', noun, ' ', mono(subject.id, 'run-id'))];
}

function factNodes(projectId: string, subject: DiffSubject): Node[] {
  if (changes.run !== null) {
    return runFacts(projectId, changes.run, subject);
  }
  return changes.feature === null ? [] : featureFacts(changes.feature);
}

function navNode(projectId: string, subject: DiffSubject): Node {
  if (subject.kind === 'run') {
    return runTabs(projectId, subject.id, 'changes');
  }
  if (subject.kind === 'task') {
    return el('a', { class: 'back-link', href: taskPath(projectId, subject.id) }, '\u2190 Task ', mono(subject.id));
  }
  return el('a', { class: 'back-link', href: featurePath(projectId, subject.id) }, '\u2190 Back to the feature');
}

function headNodes(): Node[] {
  const { subject, projectId } = changes;
  if (subject === null || projectId === null) {
    return [];
  }
  return [navNode(projectId, subject), ...titleOf(), el('p', { class: 'run-who diff-facts' }, ...factNodes(projectId, subject)), toolbar(changes, isRevision(changes.run))];
}

function noticeNodes(): Node[] {
  if (changes.error !== null) {
    return failureNotice(changes);
  }
  if (changes.run !== null) {
    return runNotices(changes.run);
  }
  return changes.feature === null ? [] : featureNotices(changes.feature);
}

/** The page of one diff: a header, the file list and the files. */
class View implements ChangesView {
  readonly root: HTMLElement;
  private readonly head = new Region(el('header', { class: 'run-head' }));
  private readonly notices = new Region(el('div', { class: 'run-notices', 'aria-live': 'polite' }));
  private readonly unplaced = new Region(el('div', { class: 'diff-unplaced-region' }));
  private readonly nav = new Region(el('nav', { class: 'diff-nav', 'aria-label': 'Files in this diff' }));
  private readonly files = el('div', { class: 'diff-files' });
  private readonly entries = new Map<string, Entry>();
  private drawn = -1;
  private scrolledTo: string | null = null;
  private lastKey: string | null = null;

  constructor() {
    this.root = el('section', { class: 'changes' }, this.head.root, this.notices.root, this.unplaced.root, el('div', { class: 'diff-layout' }, this.nav.root, this.files));
    installDiffKeys(this.root);
  }

  private viewOf(entry: Entry): FileView {
    const key = fileKey(entry.group, entry.file.path);
    const base = openByDefault(entry.file) || changes.selected === key;
    return {
      key,
      runId: entry.runId,
      layout: effectiveLayout(),
      open: changes.toggled.has(key) ? !base : base,
      loads: changes.loads.get(key),
      annotations: shownAnnotations(),
      limits: entry.limits,
      onToggle: () => {
        toggleFile(key);
      },
      onExpand: (gap) => {
        void expandGap({ key, runId: entry.runId, path: entry.file.path }, gap);
      },
    };
  }

  private section(entry: Entry): HTMLElement {
    return fileSection(entry.file, this.viewOf(entry));
  }

  private groups(): { readonly group: string | null; readonly title: string | null; readonly data: DiffRunData }[] {
    if (changes.run !== null) {
      return [{ group: null, title: null, data: changes.run }];
    }
    return (changes.feature?.groups ?? []).map((group) => ({ group: group.taskId, title: group.title, data: group.data }));
  }

  private groupNodes(): Node[] {
    this.entries.clear();
    return this.groups().flatMap(({ group, title, data }) => {
      const head = group === null ? null : el('h2', { class: 'diff-group-head' }, mono(group), ` ${title ?? ''}`.trimEnd());
      const sections = (data.set?.files ?? []).map((file) => {
        const entry: Entry = { file, group, runId: data.runId, limits: data.limits };
        this.entries.set(fileKey(group, file.path), entry);
        return this.section(entry);
      });
      const empty = data.set?.files.length === 0 ? el('p', { class: 'diff-message' }, 'This change touches no files.') : null;
      return [head, ...sections, empty].filter((node) => node !== null);
    });
  }

  private redrawDirty(): void {
    for (const key of changes.dirty) {
      const entry = this.entries.get(key);
      const old = [...this.files.querySelectorAll('[data-file-key]')].find((node) => node.getAttribute('data-file-key') === key);
      if (entry !== undefined && old !== undefined) {
        const focused = document.activeElement instanceof HTMLElement && old.contains(document.activeElement) ? document.activeElement.getAttribute('data-gap') : null;
        const fresh = this.section(entry);
        old.replaceWith(fresh);
        if (focused !== null) {
          fresh.querySelector<HTMLElement>(`[data-gap="${focused}"]`)?.focus();
        }
      }
    }
    changes.dirty.clear();
  }

  private scrollToSelected(): void {
    if (changes.selected === null || changes.selected === this.scrolledTo) {
      return;
    }
    const section = [...this.files.querySelectorAll('[data-file-key]')].find((node) => node.getAttribute('data-file-key') === changes.selected);
    if (section !== undefined) {
      this.scrolledTo = changes.selected;
      section.scrollIntoView({ block: 'start' });
      section.querySelector<HTMLElement>('[data-file-head]')?.focus({ preventScroll: true });
    }
  }

  private redrawAll(): void {
    if (this.lastKey !== changes.key) {
      this.lastKey = changes.key;
      this.scrolledTo = null;
    }
    this.drawn = changes.version;
    const loaded = changes.run !== null || changes.feature !== null;
    const waiting = el('p', { class: 'muted' }, changes.error === null ? 'Loading the changes\u2026' : '');
    this.files.replaceChildren(...(loaded ? this.groupNodes() : [waiting]));
    changes.dirty.clear();
  }

  update(state: State): void {
    if (state.route.name !== 'changes' || changes.key === null) {
      return;
    }
    this.head.set([changes.key, changes.version, changes.layout, changes.showAnnotations], headNodes);
    this.unplaced.set([changes.key, changes.version, changes.showAnnotations], unplacedNodes);
    this.notices.set([changes.key, changes.version], noticeNodes);
    this.nav.set([changes.key, changes.version, changes.selected], () => sidebarNodes(changes));
    if (this.drawn === changes.version && this.files.childElementCount > 0) {
      this.redrawDirty();
    } else {
      this.redrawAll();
    }
    this.scrollToSelected();
  }
}

export function createChangesView(): ChangesView {
  return new View();
}
