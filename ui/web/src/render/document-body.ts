import type { DocumentFile } from '../../../src/api/feature-contract.js';
import { el } from '../dom.js';
import { renderMarkdown } from '../markdown/dom.js';
import { blockQuote, lineSegments, markdownSegments, refusalText, type QuoteChoice, type Segment } from '../quote-map.js';
import { CommentNote, preview, type Pending } from './document-note.js';
import { selectionQuote } from './document-selection.js';

export interface BodyModel {
  /** Identifies the document, so a draft belongs to it. */
  readonly key: string;
  readonly file: DocumentFile;
  /** True shows the file as written, one line per row; false renders Markdown. */
  readonly source: boolean;
  /** Quotes of the comment threads, whose blocks are marked. */
  readonly quotes: readonly string[];
}

export interface BodyHandlers {
  /** The operator sent a comment on `quote` of `file`; true when it was accepted. */
  readonly onComment: (file: string, quote: string, text: string) => Promise<boolean>;
}

export interface DocumentBody {
  readonly root: HTMLElement;
  show(model: BodyModel): void;
  /** Reads the browser's selection; call it when the selection settled. */
  readSelection(): void;
  /** Drops a pending comment (Escape, or another document). */
  dismiss(): void;
}

/** Markdown is rendered per block (from blank line to blank line); JSON and every file in source view are shown line by line. */
export function isRendered(file: DocumentFile, source: boolean): boolean {
  return !source && file.path.endsWith('.md');
}

function overlaps(text: string, segment: Segment, quote: string): boolean {
  const at = text.indexOf(quote);
  return quote !== '' && at >= 0 && at < segment.end && at + quote.length > segment.start;
}

function pendingOf(file: string, index: number, choice: QuoteChoice): Pending {
  return choice.ok ? { file, quote: choice.quote, after: index, problem: null } : { file, quote: null, after: index, problem: refusalText(choice.reason) };
}

interface Built {
  readonly nodes: readonly HTMLElement[];
  readonly infos: ReadonlyMap<Element, Segment>;
}

function commentButton(label: string, onClick: () => void): HTMLButtonElement {
  const button = el('button', { type: 'button', class: 'doc-block-comment', 'aria-label': `Comment on this block: ${label === '' ? 'empty line' : label}` }, 'comment');
  button.addEventListener('click', onClick);
  return button;
}

/** One block per segment: its text (rendered or as written), a line number in source view, and its comment control. */
function buildBlocks(model: BodyModel, onBlock: (index: number, choice: QuoteChoice) => void): Built {
  const { file } = model;
  const rendered = isRendered(file, model.source);
  const infos = new Map<Element, Segment>();
  const segments = rendered ? markdownSegments(file.text) : lineSegments(file.text);
  const nodes = segments.map((segment, index) => {
    const content = rendered ? renderMarkdown(segment.text) : el('span', { class: 'doc-line-text' }, segment.text);
    const body = el('div', { class: `doc-block-body${rendered ? '' : ' doc-source mono'}` }, content);
    infos.set(body, segment);
    const marked = model.quotes.some((quote) => overlaps(file.text, segment, quote));
    const control = segment.text.trim() === '' ? null : commentButton(preview(segment.text), () => {
      onBlock(index, blockQuote(file.text, segment));
    });
    return el('div', { class: `doc-block${marked ? ' has-thread' : ''}${rendered ? '' : ' doc-line'}`, 'data-index': String(index) }, rendered ? null : el('span', { class: 'doc-lineno mono', 'aria-hidden': 'true' }, String(index + 1)), body, control);
  });
  return { nodes, infos };
}

/** The document text as blocks, with the comment controls: a selection of any text, or a comment control on a block. */
export function createDocumentBody(handlers: BodyHandlers): DocumentBody {
  const blocks = el('div', { class: 'doc-blocks' });
  const root = el('div', { class: 'doc-body' }, blocks);
  let built: Built = { nodes: [], infos: new Map() };
  let model: BodyModel | undefined;
  let shownKey = '';
  const note = new CommentNote({ container: blocks, anchor: (index) => built.nodes[Math.min(index, built.nodes.length - 1)], keyOf: () => model?.key ?? '', onComment: handlers.onComment });
  const show = (next: BodyModel): void => {
    model = next;
    const key = JSON.stringify([next.key, next.file.path, next.file.sha256, next.source, next.quotes]);
    if (key === shownKey) {
      return;
    }
    shownKey = key;
    built = buildBlocks(next, (index, choice) => {
      note.show(pendingOf(next.file.path, index, choice), true);
    });
    blocks.classList.toggle('doc-source-view', !isRendered(next.file, next.source));
    blocks.replaceChildren(...built.nodes);
    if (note.file !== null && note.file !== next.file.path) {
      note.dismiss();
    } else {
      note.place();
    }
  };
  const readSelection = (): void => {
    const placed = model === undefined ? null : selectionQuote(blocks, model.file, built.infos);
    if (model === undefined || placed === null || (placed.choice.ok && note.quote === placed.choice.quote)) {
      return;
    }
    note.show(pendingOf(model.file.path, placed.index, placed.choice), false);
  };
  return { root, show, readSelection, dismiss: note.dismiss };
}
