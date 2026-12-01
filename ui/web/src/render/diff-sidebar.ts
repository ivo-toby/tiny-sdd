import type { DiffFile, DiffRunData } from '../../../src/diff/contract.js';
import { defaultScope, fileKey, formatHash } from '../diff/paths.js';
import type { Changes } from '../diff/store.js';
import { el, mono } from '../dom.js';

function hrefOf(changes: Changes, group: string | null, path: string): string {
  const { subject } = changes;
  const scope = subject === null || changes.scope === defaultScope(subject) ? null : changes.scope;
  return formatHash({ scope, task: group, file: path });
}

function itemOf(changes: Changes, file: DiffFile, group: string | null): HTMLElement {
  const key = fileKey(group, file.path);
  const counts = file.added === null || file.removed === null ? '+? −?' : `+${String(file.added)} −${String(file.removed)}`;
  const flag = file.scope === 'outside' ? el('span', { class: 'diff-nav-flag' }, 'outside the allowed files') : null;
  const link = el('a', { class: 'diff-nav-link', href: hrefOf(changes, group, file.path), ...(changes.selected === key ? { 'aria-current': 'location' } : {}) }, mono(file.path, 'diff-nav-path'), el('span', { class: 'diff-nav-meta' }, el('span', { class: 'mono' }, counts), ' ', file.status === 'modified' ? null : el('span', { class: 'muted' }, file.status), flag === null ? null : ' ', flag));
  return el('li', {}, link);
}

function listOf(changes: Changes, data: DiffRunData, group: string | null): HTMLElement {
  const files = data.set?.files ?? [];
  return files.length === 0 ? el('p', { class: 'muted diff-nav-empty' }, 'No files.') : el('ul', { class: 'diff-nav-list' }, ...files.map((file) => itemOf(changes, file, group)));
}

/** The files on the left (or on top on a narrow screen), with counts; for a feature one list per task. */
export function sidebarNodes(changes: Changes): Node[] {
  if (changes.run !== null) {
    return [el('h2', { class: 'diff-nav-title' }, 'Files'), listOf(changes, changes.run, null)];
  }
  const groups = changes.feature?.groups ?? [];
  return [el('h2', { class: 'diff-nav-title' }, 'Files'), ...groups.flatMap((group) => [el('h3', { class: 'diff-nav-group' }, mono(group.taskId)), listOf(changes, group.data, group.taskId)])];
}
