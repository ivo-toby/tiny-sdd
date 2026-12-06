import type { DocumentFile } from '../../../src/api/feature-contract.js';
import { alignRendered, chooseQuote, sourceRange, type QuoteChoice, type Segment } from '../quote-map.js';

/** What a settled selection came to: the block it ends in, and the quote or the reason there is none. */
export interface Placed {
  readonly index: number;
  readonly choice: QuoteChoice;
}

interface Span {
  readonly body: HTMLElement;
  readonly from: number;
  readonly to: number;
}

/** Characters of a block's rendered text before the point; `Range.toString` counts text nodes only, as `textContent` does. */
function measure(body: Element, node: Node, offset: number): number {
  const range = document.createRange();
  range.selectNodeContents(body);
  range.setEnd(node, offset);
  return range.toString().length;
}

function spanOf(range: Range, body: HTMLElement): Span {
  return {
    body,
    from: body.contains(range.startContainer) ? measure(body, range.startContainer, range.startOffset) : 0,
    to: body.contains(range.endContainer) ? measure(body, range.endContainer, range.endOffset) : body.textContent.length,
  };
}

/** A selection that ends at the very start of the next block (a triple click) does not include it, nor does one that starts at the very end of its first. */
function usedSpans(spans: readonly Span[]): Span[] {
  if (spans.length < 2) {
    return [...spans];
  }
  return spans.filter((span, index) => !(index > 0 && span.to === 0) && !(index === 0 && span.from >= span.body.textContent.length));
}

function rangeIn(span: Span, segment: Segment, single: boolean, last: boolean): { start: number; end: number } | null {
  const map = alignRendered(segment.text, span.body.textContent);
  if (single) {
    return sourceRange(segment, map, span.from, span.to);
  }
  return last ? sourceRange(segment, map, 0, span.to) : sourceRange(segment, map, span.from, span.body.textContent.length);
}

function blockIndex(body: HTMLElement): number {
  return Number(body.closest('.doc-block')?.getAttribute('data-index') ?? '0');
}

/** The browser's selection when it is a non-empty one inside the blocks and outside the comment note. */
function selectedRange(blocks: HTMLElement): Range | null {
  const selection = document.getSelection();
  if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) {
    return null;
  }
  const range = selection.getRangeAt(0);
  const within = range.commonAncestorContainer;
  const inNote = within instanceof Element && within.closest('.doc-note') !== null;
  return blocks.contains(within) && !inNote ? range : null;
}

/** The source range of the first and of the last block of the selection; the quote runs from one to the other. */
function placeSpans(spans: readonly Span[], file: DocumentFile, infos: ReadonlyMap<Element, Segment>): Placed | null {
  const first = spans[0];
  const last = spans.at(-1);
  const startSegment = first === undefined ? undefined : infos.get(first.body);
  const endSegment = last === undefined ? undefined : infos.get(last.body);
  if (first === undefined || last === undefined || startSegment === undefined || endSegment === undefined) {
    return null;
  }
  const single = first === last;
  const start = rangeIn(first, startSegment, single, false);
  const end = single ? start : rangeIn(last, endSegment, false, true);
  const index = blockIndex(last.body);
  if (start === null || end === null) {
    return { index, choice: { ok: false, reason: 'empty' } };
  }
  return { index, choice: chooseQuote(file.text, { start: start.start, end: Math.max(start.start, end.end) }, startSegment) };
}

/**
 * The source quote of the browser's selection inside the blocks, or null when there is no usable selection.
 * The selection is mapped from the rendered text of its first and last block back to the file's own text.
 */
export function selectionQuote(blocks: HTMLElement, file: DocumentFile, infos: ReadonlyMap<Element, Segment>): Placed | null {
  const range = selectedRange(blocks);
  if (range === null) {
    return null;
  }
  const hit = [...blocks.querySelectorAll<HTMLElement>('.doc-block-body')].filter((body) => range.intersectsNode(body));
  return placeSpans(usedSpans(hit.map((body) => spanOf(range, body))), file, infos);
}
