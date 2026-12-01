import type { Align } from './ast.js';

/** The cells of one table row; `\|` is a literal pipe. */
export function splitRow(line: string): string[] {
  const text = line.trim();
  const cells: string[] = [];
  let current = '';
  let at = text.startsWith('|') ? 1 : 0;
  while (at < text.length) {
    const char = text[at] ?? '';
    if (char === '\\' && text[at + 1] === '|') {
      current += '|';
      at += 2;
    } else {
      if (char === '|') {
        cells.push(current.trim());
        current = '';
      } else {
        current += char;
      }
      at += 1;
    }
  }
  if (current.trim() !== '' || !text.endsWith('|')) {
    cells.push(current.trim());
  }
  return cells;
}

function sideOf(left: boolean, right: boolean): Align {
  if (left && right) {
    return 'center';
  }
  if (left) {
    return 'left';
  }
  return right ? 'right' : null;
}

/** `undefined` when the cell is not a delimiter cell (`---`, `:--`, `:-:`, `--:`). */
function alignOf(cell: string): Align | undefined {
  const left = cell.startsWith(':');
  const right = cell.endsWith(':');
  const dashes = cell.slice(left ? 1 : 0, cell.length - (right ? 1 : 0));
  return dashes !== '' && dashes.replaceAll('-', '') === '' ? sideOf(left, right) : undefined;
}

/** The column alignments when `delimiter` is the delimiter row of a table whose header is `header`; else null. */
export function tableAlign(header: string, delimiter: string): Align[] | null {
  if (!header.includes('|') || !delimiter.includes('-')) {
    return null;
  }
  const aligns = splitRow(delimiter).map(alignOf);
  const complete = aligns.every((align) => align !== undefined);
  return complete && aligns.length === splitRow(header).length ? aligns.map((align) => align ?? null) : null;
}
