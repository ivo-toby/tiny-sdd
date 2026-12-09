import type { DocumentFile, DocumentView as Document } from '../../../src/api/feature-contract.js';
import { redraw } from '../features-controller.js';
import { features, flagOf, setFlag } from '../features-store.js';
import { el, present } from '../dom.js';
import { isRendered } from './document-body.js';
import { problemNode } from './problem.js';


const FILES = 'Files of this document';
const HELP = 'muted help';

/** A text a person reads: the others are made for the checker and the workers. */
function readable(file: DocumentFile): boolean {
  return file.path.endsWith('.md');
}

/** The id of the part a file belongs to (`…/slices/<id>/…`), or null. */
function partOf(path: string): string | null {
  return /\/slices\/([^/]+)\//u.exec(path)?.[1] ?? null;
}

/** The parts in the order of the plan (`change.json`), so the briefs read in the order they are built. */
function partOrder(files: readonly DocumentFile[]): readonly string[] {
  const plan = files.find((file) => file.path.endsWith('/change.json'));
  const listed = plan === undefined ? [] : [...plan.text.matchAll(/\/slices\/([^/"]+)\/slice\.json/gu)].map((match) => match[1] ?? '');
  return listed.filter((id) => id !== '');
}

/** The texts to read first, the briefs of the parts in plan order; then the technical files. */
export function sortedFiles(files: readonly DocumentFile[]): { readonly read: readonly DocumentFile[]; readonly technical: readonly DocumentFile[] } {
  const order = partOrder(files);
  const rank = (file: DocumentFile): number => {
    const at = order.indexOf(partOf(file.path) ?? '');
    return at === -1 ? order.length : at;
  };
  const read = files.filter(readable);
  return { read: [...read].sort((a, b) => rank(a) - rank(b)), technical: files.filter((file) => !readable(file)) };
}

/** What a file is called on its button: a part by its number and name, another file by its path inside the change. */
export function fileLabel(file: DocumentFile, files: readonly DocumentFile[]): string {
  const part = partOf(file.path);
  if (part !== null && file.path.endsWith('/brief.md')) {
    const at = partOrder(files).indexOf(part);
    return at === -1 ? part : `${String(at + 1)} · ${part}`;
  }
  return file.path.replace(/^changes\/[^/]+\//u, '');
}

/** The file that is open: the one the reader picked, else the first text a person reads, else the first file. */
export function openFile(shown: Document, key: string): DocumentFile | undefined {
  const picked = features.drafts.get(`file:${key}`);
  return shown.files.find((file) => file.path === picked) ?? sortedFiles(shown.files).read[0] ?? shown.files[0];
}

interface Pick {
  readonly shown: Document;
  readonly key: string;
  readonly file: DocumentFile | undefined;
}

function fileButtons({ shown, key, file }: Pick, entries: readonly DocumentFile[], label: string): HTMLElement {
  const items = entries.map((entry) => {
    const button = el('button', { type: 'button', class: 'doc-file mono', 'aria-current': entry.path === file?.path ? 'true' : undefined }, fileLabel(entry, shown.files));
    button.addEventListener('click', () => {
      features.drafts.set(`file:${key}`, entry.path);
      redraw();
    });
    return el('li', {}, button);
  });
  return el('ul', { class: 'doc-files', 'aria-label': label }, ...items);
}

/** The technical files behind a disclosure: open while one of them is read, or when the reader opened it. */
function technicalFiles(shown: Document, key: string, file: DocumentFile | undefined, entries: readonly DocumentFile[]): Node | null {
  if (entries.length === 0) {
    return null;
  }
  const flag = `files:${key}`;
  const open = flagOf(flag) || entries.some((entry) => entry.path === file?.path);
  const summary = el('summary', {}, `Files for the checker and the workers (${String(entries.length)})`);
  const details = el('details', { class: 'feature-disclosure doc-files-technical', open: open ? '' : undefined }, summary, el('p', { class: HELP }, 'You do not need to read these. They hold the same plan in the form the checker and the workers use.'), fileButtons({ shown, key, file }, entries, 'Technical files of this document'));
  summary.addEventListener('click', () => {
    setFlag(flag, !details.open);
  });
  return details;
}

function fileList(shown: Document, key: string, file: DocumentFile | undefined): Node[] {
  if (shown.files.length < 2) {
    return [];
  }
  const { read, technical } = sortedFiles(shown.files);
  // Without a text to read there is nothing to hide the others behind.
  if (read.length === 0) {
    return [fileButtons({ shown, key, file }, shown.files, FILES)];
  }
  const lead = shown.doc === 'slices' && read.length > 1 ? el('p', { class: HELP }, `${String(read.length)} parts, in the order they are built. Read the brief of each one.`) : null;
  return present(lead, fileButtons({ shown, key, file }, read, FILES), technicalFiles(shown, key, file, technical));
}

function sourceToggle(file: DocumentFile, key: string, source: boolean): Node | null {
  if (!file.path.endsWith('.md')) {
    return null;
  }
  const toggle = el('button', { type: 'button', class: 'button small', 'aria-pressed': String(source) }, 'Show as plain text');
  toggle.addEventListener('click', () => {
    setFlag(`source:${key}`, !source);
    redraw();
  });
  return toggle;
}

export function fileBar(shown: Document, key: string, file: DocumentFile | undefined, source: boolean): Node[] {
  if (file === undefined) {
    return fileList(shown, key, file);
  }
  const sourceNote = source && file.path.endsWith('.md') && !isRendered(file, source) ? el('p', { class: HELP }, 'Plain text view: every line can be commented on, and the quote is exactly the text you see.') : null;
  return present(
    ...fileList(shown, key, file),
    el('div', { class: 'file-bar' }, el('p', { class: 'file-path muted' }, file.truncated ? 'Only the first part of this text is shown.' : ''), sourceToggle(file, key, source)),
    file.error === null ? null : problemNode(file.error),
    sourceNote,
  );
}

