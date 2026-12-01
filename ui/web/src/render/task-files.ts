import type { TaskFileView } from '../../../src/api/contract.js';
import { parseChecks } from '../checks.js';
import { el, mono, muted } from '../dom.js';

const PREVIEW_LINES = 40;
const PREVIEW_CHARS = 4000;

function unreadable(name: string, view: Extract<TaskFileView, { error: unknown }>): Node {
  return el('p', { class: 'file-error' }, `The ${name} ${view.path} cannot be read: ${view.error.message} `, mono(view.error.code, 'muted'));
}

function truncatedNote(): Node {
  return muted('The file is longer than 256 KiB; this is its start.');
}

const MS_PER_SECOND = 1000;

function timeout(timeoutMs: number | null): string {
  return timeoutMs === null ? 'default' : `${String(timeoutMs / MS_PER_SECOND)} s`;
}

/** The checks as a table when the manifest parses, else the file as it is. */
export function checkLines(view: TaskFileView): Node[] {
  if ('error' in view) {
    return [unreadable('checks manifest', view)];
  }
  const checks = parseChecks(view.text);
  const source = el('p', { class: 'file-path' }, mono(view.path, 'muted'));
  if (checks === undefined) {
    return [source, el('pre', { class: 'prose' }, view.text), view.truncated ? truncatedNote() : null].filter((node) => node !== null);
  }
  const rows = checks.map((check) => el('tr', {}, el('td', {}, mono(check.id)), el('td', { 'data-label': 'Command' }, el('code', { class: 'mono wrap' }, check.command)), el('td', { 'data-label': 'Timeout' }, mono(timeout(check.timeoutMs)))));
  const head = ['Check', 'Command', 'Timeout'];
  return [source, el('table', { class: 'grid checks-table' }, el('thead', {}, el('tr', {}, ...head.map((name) => el('th', { scope: 'col' }, name)))), el('tbody', {}, ...rows))];
}

export interface BriefOptions {
  readonly expanded: boolean;
  readonly onToggle: () => void;
}

function toggleButton(options: BriefOptions, lineCount: number): HTMLButtonElement {
  const text = options.expanded ? 'Show less' : `Show all (${String(lineCount)} lines)`;
  const button = el('button', { type: 'button', class: 'button small', 'aria-expanded': String(options.expanded) }, text);
  button.addEventListener('click', options.onToggle);
  return button;
}

/** The brief as wrapped plain text; a long one shows its start and a Show all button. */
export function briefNodes(view: TaskFileView | null, options: BriefOptions): Node[] {
  if (view === null) {
    return [muted('This task names no brief file.')];
  }
  if ('error' in view) {
    return [unreadable('brief', view)];
  }
  const lines = view.text.split('\n');
  const long = lines.length > PREVIEW_LINES || view.text.length > PREVIEW_CHARS;
  const shown = long && !options.expanded ? lines.slice(0, PREVIEW_LINES).join('\n').slice(0, PREVIEW_CHARS) : view.text;
  const toggle = long ? toggleButton(options, lines.length) : null;
  return [el('p', { class: 'file-path' }, mono(view.path, 'muted')), el('pre', { class: 'prose' }, shown), view.truncated ? truncatedNote() : null, toggle].filter((node) => node !== null);
}
