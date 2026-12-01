import type { DiffFile, DiffLimits } from '../../../src/diff/contract.js';
import { placeAnnotations, type DiffAnnotation } from '../diff/annotations.js';
import { rowsOf, splitRows, visibleLines, type Gap } from '../diff/model.js';
import type { FileLoads, Layout } from '../diff/store.js';
import { el, mono } from '../dom.js';
import { columnGroup, noteBox, splitBody, unifiedBody } from './diff-rows.js';

/** Files with more changed lines than this start closed, so a large change does not build thousands of rows at once. */
export const AUTO_CLOSE_LINES = 800;
const BYTES_PER_KB = 1024;

export interface FileView {
  readonly key: string;
  readonly runId: string;
  readonly layout: Layout;
  readonly open: boolean;
  readonly loads: FileLoads | undefined;
  readonly annotations: readonly DiffAnnotation[];
  readonly limits: DiffLimits;
  readonly onToggle: () => void;
  readonly onExpand: (gap: Gap) => void;
}

export function changedLines(file: DiffFile): number {
  return file.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
}

export function openByDefault(file: DiffFile): boolean {
  return changedLines(file) <= AUTO_CLOSE_LINES;
}

function countsOf(file: DiffFile): HTMLElement {
  const none = file.added === null || file.removed === null;
  return el(
    'span',
    { class: 'diff-counts mono' },
    el('span', { class: 'diff-plus' }, none ? '+?' : `+${String(file.added)}`),
    ' ',
    el('span', { class: 'diff-minus' }, none ? '−?' : `−${String(file.removed)}`),
  );
}

const STATUS_WORD: Readonly<Record<DiffFile['status'], string>> = { added: 'added', deleted: 'deleted', modified: 'modified', renamed: 'renamed', copied: 'copied' };

export function tagsOf(file: DiffFile): HTMLElement[] {
  const tags = [el('span', { class: 'tag diff-tag' }, STATUS_WORD[file.status])];
  if (file.scope === 'outside') {
    tags.push(el('span', { class: 'tag diff-tag diff-tag-bad' }, 'outside the allowed files'));
  }
  if (file.modeChange !== null) {
    tags.push(el('span', { class: 'tag diff-tag' }, `mode ${file.modeChange}`));
  }
  return tags;
}

function pathNodes(file: DiffFile): (Node | string)[] {
  return file.oldPath === null ? [mono(file.path, 'diff-path')] : [mono(file.oldPath, 'diff-path'), ' → ', mono(file.path, 'diff-path')];
}

function hiddenText(file: DiffFile, limits: DiffLimits): string {
  const counts = file.added === null || file.removed === null ? '' : ` ${String(file.added)} lines added, ${String(file.removed)} removed.`;
  switch (file.hidden) {
    case 'binary':
      return 'Binary file, not shown.';
    case 'too_large':
      return `Too large to show (limit ${String(limits.maxLinesPerFile)} changed lines or ${String(Math.round(limits.maxBytesPerFile / BYTES_PER_KB))} KB per file).${counts}`;
    case 'over_budget':
      return `Not shown: this page already shows ${String(limits.maxTotalLines)} lines.${counts}`;
    case 'unverified':
      return 'Not shown: the retained copy of this file does not match the snapshot the run recorded.';
    case 'unreadable':
      return 'Not shown: the retained copy of this file cannot be read.';
    case null:
      return '';
  }
}

function emptyText(file: DiffFile): string {
  if (file.modeChange !== null) {
    return `Only the mode changed (${file.modeChange}).`;
  }
  return file.status === 'renamed' || file.status === 'copied' ? 'No content change.' : 'No lines to show (an empty file).';
}

function tableOf(file: DiffFile, view: FileView): { readonly table: HTMLElement; readonly loose: readonly DiffAnnotation[]; readonly top: readonly DiffAnnotation[] } {
  const rows = rowsOf(file, view.loads?.loads ?? new Map());
  const placed = placeAnnotations(visibleLines(rows), file.path, view.annotations);
  const handlers = { onExpand: view.onExpand };
  const split = view.layout === 'split';
  const body = split ? splitBody(splitRows(rows), placed, view.loads, handlers) : unifiedBody(rows, placed, view.loads, handlers);
  const table = el('table', { class: `diff-table diff-${view.layout}`, 'aria-label': `Changes in ${file.path}` }, columnGroup(view.layout), body);
  return { table, loose: placed.loose, top: placed.top };
}

function looseNotes(notes: readonly DiffAnnotation[]): Node | null {
  if (notes.length === 0) {
    return null;
  }
  return el('div', { class: 'diff-loose' }, el('p', { class: 'muted' }, 'Notes on lines that are not shown here:'), ...notes.map((note) => el('div', { class: 'diff-loose-item' }, mono(`line ${String(note.line ?? 0)}`, 'muted'), ' ', noteBox(note))));
}

/** Notes on the file as a whole, at the top of its body. */
function topNotes(notes: readonly DiffAnnotation[]): Node | null {
  if (notes.length === 0) {
    return null;
  }
  return el('div', { class: 'diff-file-notes' }, ...notes.map(noteBox));
}

function bodyOf(file: DiffFile, view: FileView): Node[] {
  if (file.hidden !== null) {
    const mine = view.annotations.filter((note) => note.file === file.path);
    return [topNotes(mine.filter((note) => note.line === null)), el('p', { class: 'diff-message' }, hiddenText(file, view.limits)), looseNotes(mine.filter((note) => note.line !== null))].filter((node) => node !== null);
  }
  if (file.hunks.length === 0) {
    const mine = view.annotations.filter((note) => note.file === file.path);
    return [topNotes(mine.filter((note) => note.line === null)), el('p', { class: 'diff-message' }, emptyText(file)), looseNotes(mine.filter((note) => note.line !== null))].filter((node) => node !== null);
  }
  const { table, loose, top } = tableOf(file, view);
  return [topNotes(top), looseNotes(loose), el('div', { class: 'diff-scroll' }, table)].filter((node) => node !== null);
}

/** One file: its header with the counts and tags, and its diff (or why there is none). */
export function fileSection(file: DiffFile, view: FileView): HTMLElement {
  const toggle = el('button', { type: 'button', class: 'button small diff-toggle', 'aria-expanded': String(view.open), 'aria-label': `${view.open ? 'Hide' : 'Show'} changes in ${file.path}` }, view.open ? 'Hide' : 'Show');
  toggle.addEventListener('click', view.onToggle);
  const head = el('h3', { class: 'diff-file-head', tabindex: '-1', 'data-file-head': '' }, el('span', { class: 'diff-file-name' }, ...pathNodes(file)), ...tagsOf(file), countsOf(file), toggle);
  return el('section', { class: `diff-file${file.scope === 'outside' ? ' diff-file-outside' : ''}`, 'data-file-key': view.key }, head, view.open ? el('div', { class: 'diff-file-body' }, ...bodyOf(file, view)) : null);
}
