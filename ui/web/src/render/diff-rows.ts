import type { DiffLine } from '../../../src/diff/contract.js';
import { el } from '../dom.js';
import type { DiffAnnotation, PlacedAnnotations } from '../diff/annotations.js';
import { FETCH_ALL_UP_TO, FETCH_LINES, type Gap, type Row, type SplitRow } from '../diff/model.js';
import type { FileLoads } from '../diff/store.js';

const MARK: Readonly<Record<DiffLine['kind'], string>> = { add: '+', del: '−', context: ' ' };
const WORD: Readonly<Record<DiffLine['kind'], string>> = { add: 'added', del: 'removed', context: 'unchanged' };

export interface RowHandlers {
  readonly onExpand: (gap: Gap) => void;
}

function numberCell(value: number | null, kind: DiffLine['kind'] = 'context'): HTMLTableCellElement {
  return el('td', { class: `diff-no diff-${kind}` }, value === null ? '' : String(value));
}

function codeNodes(line: DiffLine): Node[] {
  return [el('span', { class: 'diff-code' }, line.text), line.noNewline === true ? el('span', { class: 'diff-eof' }, ' ⏎ no newline at end of file') : null].filter((node) => node !== null);
}

function markCell(kind: DiffLine['kind']): HTMLTableCellElement {
  return el('td', { class: 'diff-mark' }, el('span', { 'aria-hidden': 'true' }, MARK[kind]), el('span', { class: 'visually-hidden' }, WORD[kind]));
}

function unifiedLine(line: DiffLine): HTMLTableRowElement {
  return el('tr', { class: `diff-row diff-${line.kind}` }, numberCell(line.oldNo, line.kind), numberCell(line.newNo, line.kind), markCell(line.kind), el('td', { class: 'diff-text' }, ...codeNodes(line)));
}

function kindOn(line: DiffLine, side: 'old' | 'new'): DiffLine['kind'] {
  if (side === 'old') {
    return line.kind === 'del' ? 'del' : 'context';
  }
  return line.kind === 'add' ? 'add' : 'context';
}

function sideCells(line: DiffLine | null, side: 'old' | 'new'): HTMLTableCellElement[] {
  if (line === null) {
    return [el('td', { class: 'diff-no diff-empty' }), el('td', { class: 'diff-text diff-empty' })];
  }
  const kind = kindOn(line, side);
  return [numberCell(side === 'old' ? line.oldNo : line.newNo, kind), el('td', { class: `diff-text diff-${kind}` }, el('span', { class: 'diff-sign', 'aria-hidden': 'true' }, MARK[kind]), el('span', { class: 'visually-hidden' }, WORD[kind]), ...codeNodes(line))];
}

function pairRow(left: DiffLine | null, right: DiffLine | null): HTMLTableRowElement {
  return el('tr', { class: 'diff-row diff-pair' }, ...sideCells(left, 'old'), ...sideCells(right, 'new'));
}

function headRow(text: string, columns: number): HTMLTableRowElement {
  return el('tr', { class: 'diff-hunk-head', tabindex: '-1', 'data-hunk': '' }, el('td', { class: 'diff-hunk-text', colspan: String(columns) }, text));
}

function hunkText(row: Extract<Row, { kind: 'head' }>): string {
  const { hunk } = row;
  return `@@ -${String(hunk.oldStart)},${String(hunk.oldLines)} +${String(hunk.newStart)},${String(hunk.newLines)} @@${hunk.section === '' ? '' : ` ${hunk.section}`}`;
}

function gapLabel(remaining: number | null, loaded: number): string {
  if (remaining === null) {
    return loaded === 0 ? 'Show lines below' : 'Show more lines below';
  }
  return remaining <= FETCH_ALL_UP_TO ? `Show ${String(remaining)} unchanged lines` : `Show the next ${String(FETCH_LINES)} of ${String(remaining)} unchanged lines`;
}

function gapRow(row: Extract<Row, { kind: 'gap' }>, loads: FileLoads | undefined, handlers: RowHandlers, columns: number): HTMLTableRowElement {
  const busy = loads?.busy.has(row.gap.index) === true;
  const error = loads?.errors.get(row.gap.index);
  const button = el('button', { type: 'button', class: 'button small diff-expand', 'data-gap': String(row.gap.index) }, busy ? 'Loading…' : gapLabel(row.remaining, row.loaded));
  button.disabled = busy;
  button.addEventListener('click', () => {
    handlers.onExpand(row.gap);
  });
  return el('tr', { class: 'diff-gap' }, el('td', { colspan: String(columns) }, button, error === undefined ? null : el('span', { class: 'diff-gap-error', role: 'status' }, ` ${error}`)));
}

function endRow(columns: number): HTMLTableRowElement {
  return el('tr', { class: 'diff-gap' }, el('td', { colspan: String(columns), class: 'muted' }, 'End of file'));
}

/** A note under a line, drawn as text only. */
export function noteBox(note: DiffAnnotation): HTMLElement {
  return el('div', { class: 'diff-note-box' }, el('strong', { class: 'diff-note-label' }, note.label), ' ', el('span', { class: 'diff-note-text' }, note.text));
}

function noteRow(notes: readonly DiffAnnotation[], columns: number): HTMLTableRowElement {
  return el('tr', { class: 'diff-note' }, el('td', { colspan: String(columns) }, ...notes.map(noteBox)));
}

function notesAt(line: DiffLine | null, placed: PlacedAnnotations): readonly DiffAnnotation[] | undefined {
  const at = line?.newNo ?? null;
  return at === null ? undefined : placed.byLine.get(at);
}

const UNIFIED_COLUMNS = 4;
const SPLIT_COLUMNS = 4;

/** Column widths, fixed up front: with a fixed table layout the first row decides, and that may be a hunk head. */
export function columnGroup(layout: 'unified' | 'split'): HTMLElement {
  const cols = layout === 'unified' ? ['no', 'no', 'mark', 'text'] : ['no', 'text', 'no', 'text'];
  return el('colgroup', {}, ...cols.map((name) => el('col', { class: `diff-col-${name}` })));
}

export function unifiedBody(rows: readonly Row[], placed: PlacedAnnotations, loads: FileLoads | undefined, handlers: RowHandlers): HTMLTableSectionElement {
  const body = el('tbody');
  for (const row of rows) {
    if (row.kind === 'head') {
      body.append(headRow(hunkText(row), UNIFIED_COLUMNS));
    } else if (row.kind === 'gap') {
      body.append(gapRow(row, loads, handlers, UNIFIED_COLUMNS));
    } else if (row.kind === 'end') {
      body.append(endRow(UNIFIED_COLUMNS));
    } else {
      body.append(unifiedLine(row.line));
      const notes = notesAt(row.line, placed);
      if (notes !== undefined) {
        body.append(noteRow(notes, UNIFIED_COLUMNS));
      }
    }
  }
  return body;
}

export function splitBody(rows: readonly SplitRow[], placed: PlacedAnnotations, loads: FileLoads | undefined, handlers: RowHandlers): HTMLTableSectionElement {
  const body = el('tbody');
  for (const row of rows) {
    if (row.kind === 'head') {
      body.append(headRow(hunkText(row), SPLIT_COLUMNS));
    } else if (row.kind === 'gap') {
      body.append(gapRow(row, loads, handlers, SPLIT_COLUMNS));
    } else if (row.kind === 'end') {
      body.append(endRow(SPLIT_COLUMNS));
    } else {
      body.append(pairRow(row.left, row.right));
      const notes = notesAt(row.right, placed);
      if (notes !== undefined) {
        body.append(noteRow(notes, SPLIT_COLUMNS));
      }
    }
  }
  return body;
}
