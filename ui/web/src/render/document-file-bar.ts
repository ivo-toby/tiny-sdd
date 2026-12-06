import type { DocumentFile, DocumentView as Document } from '../../../src/api/feature-contract.js';
import { redraw } from '../features-controller.js';
import { features, setFlag } from '../features-store.js';
import { el, mono, present } from '../dom.js';
import { isRendered } from './document-body.js';

const FILE_ERROR = 'file-error';

/** The file that is open: the one the reader picked, else the first. */
export function openFile(shown: Document, key: string): DocumentFile | undefined {
  const picked = features.drafts.get(`file:${key}`);
  return shown.files.find((file) => file.path === picked) ?? shown.files[0];
}

function fileList(shown: Document, key: string, file: DocumentFile | undefined): Node | null {
  if (shown.files.length < 2) {
    return null;
  }
  const items = shown.files.map((entry) => {
    const button = el('button', { type: 'button', class: 'doc-file mono', 'aria-current': entry.path === file?.path ? 'true' : undefined }, entry.path.replace(/^changes\/[^/]+\//u, ''));
    button.addEventListener('click', () => {
      features.drafts.set(`file:${key}`, entry.path);
      redraw();
    });
    return el('li', {}, button);
  });
  return el('ul', { class: 'doc-files', 'aria-label': 'Files of this document' }, ...items);
}

function sourceToggle(file: DocumentFile, key: string, source: boolean): Node | null {
  if (!file.path.endsWith('.md')) {
    return null;
  }
  const toggle = el('button', { type: 'button', class: 'button small', 'aria-pressed': String(source) }, 'Show source');
  toggle.addEventListener('click', () => {
    setFlag(`source:${key}`, !source);
    redraw();
  });
  return toggle;
}

export function fileBar(shown: Document, key: string, file: DocumentFile | undefined, source: boolean): Node[] {
  if (file === undefined) {
    return present(fileList(shown, key, file));
  }
  const sourceNote = source && file.path.endsWith('.md') && !isRendered(file, source) ? el('p', { class: 'muted help' }, 'Source view: every line can be commented on, and the quote is exactly the text you see.') : null;
  return present(
    fileList(shown, key, file),
    el('div', { class: 'file-bar' }, el('p', { class: 'file-path' }, mono(file.path, 'muted'), file.truncated ? ' (cut at 256 KiB)' : ''), sourceToggle(file, key, source)),
    file.error === null ? null : el('p', { class: FILE_ERROR }, `${file.error.message} `, mono(file.error.code, 'muted')),
    sourceNote,
  );
}

