import type { DiffFile, DiffHunk, DiffLine } from '../../../src/diff/contract.js';

/** A stretch of unchanged lines the patch does not carry: before the first hunk, between two hunks, or after the last. */
export interface Gap {
  /** The index of the hunk it comes before; the stretch after the last hunk has the hunk count. */
  readonly index: number;
  /** The first new-side line of the stretch. */
  readonly from: number;
  /** The number of lines; null after the last hunk, where the file's length is not known. */
  readonly count: number | null;
  /** New line number minus old line number inside the stretch. */
  readonly offset: number;
}

/** Lines fetched for a gap, from its first line down. `done` is set once the file's end was reached. */
export interface GapLoad {
  readonly lines: readonly string[];
  readonly done: boolean;
}

export type Row =
  | { readonly kind: 'head'; readonly hunk: DiffHunk; readonly index: number }
  | { readonly kind: 'line'; readonly line: DiffLine }
  | { readonly kind: 'gap'; readonly gap: Gap; readonly remaining: number | null; readonly loaded: number }
  | { readonly kind: 'end' };

export type SplitRow = Exclude<Row, { readonly kind: 'line' }> | { readonly kind: 'pair'; readonly left: DiffLine | null; readonly right: DiffLine | null };

function firstNew(hunk: DiffHunk): number {
  return hunk.newLines === 0 ? hunk.newStart + 1 : hunk.newStart;
}

function lastNew(hunk: DiffHunk): number {
  return hunk.newLines === 0 ? hunk.newStart : hunk.newStart + hunk.newLines - 1;
}

function lastOld(hunk: DiffHunk): number {
  return hunk.oldLines === 0 ? hunk.oldStart : hunk.oldStart + hunk.oldLines - 1;
}

/** Whether a file's unchanged lines can be fetched: it has hunks and exists after the change. */
export function expandable(file: DiffFile): boolean {
  return file.hidden === null && file.hunks.length > 0 && file.status !== 'added' && file.status !== 'deleted';
}

/** The stretches of unchanged lines around and between the hunks of a file; empty ones are left out. */
export function gapsOf(file: DiffFile): Gap[] {
  if (!expandable(file)) {
    return [];
  }
  const gaps: Gap[] = [];
  const hunks = file.hunks;
  for (let index = 0; index <= hunks.length; index += 1) {
    const before = hunks[index - 1];
    const after = hunks[index];
    const from = before === undefined ? 1 : lastNew(before) + 1;
    const count = after === undefined ? null : firstNew(after) - from;
    if (count === null || count > 0) {
      gaps.push({ index, from, count, offset: before === undefined ? 0 : lastNew(before) - lastOld(before) });
    }
  }
  return gaps;
}

function loadedLines(gap: Gap, load: GapLoad | undefined): DiffLine[] {
  return (load?.lines ?? []).map((text, at): DiffLine => ({ kind: 'context', oldNo: gap.from + at - gap.offset, newNo: gap.from + at, text }));
}

function gapRows(gap: Gap | undefined, load: GapLoad | undefined): Row[] {
  if (gap === undefined) {
    return [];
  }
  const lines = loadedLines(gap, load);
  const rows: Row[] = lines.map((line): Row => ({ kind: 'line', line }));
  const remaining = gap.count === null ? null : gap.count - lines.length;
  if (gap.count === null && load?.done === true) {
    rows.push({ kind: 'end' });
  } else if (remaining === null || remaining > 0) {
    rows.push({ kind: 'gap', gap, remaining, loaded: lines.length });
  }
  return rows;
}

/** The rows of a file in order: each hunk with its lines, and the stretches between them with what was fetched of them. */
export function rowsOf(file: DiffFile, loads: ReadonlyMap<number, GapLoad>): Row[] {
  const gaps = new Map(gapsOf(file).map((gap) => [gap.index, gap]));
  const rows: Row[] = [];
  file.hunks.forEach((hunk, index) => {
    rows.push(...gapRows(gaps.get(index), loads.get(index)), { kind: 'head', hunk, index }, ...hunk.lines.map((line): Row => ({ kind: 'line', line })));
  });
  if (file.hunks.length > 0) {
    rows.push(...gapRows(gaps.get(file.hunks.length), loads.get(file.hunks.length)));
  }
  return rows;
}

/** Side by side: a run of removed lines meets the run of added lines that follows it, line by line; unchanged lines are on both sides. */
export function splitRows(rows: readonly Row[]): SplitRow[] {
  const out: SplitRow[] = [];
  let removed: DiffLine[] = [];
  let added: DiffLine[] = [];
  const flush = (): void => {
    for (let at = 0; at < Math.max(removed.length, added.length); at += 1) {
      out.push({ kind: 'pair', left: removed[at] ?? null, right: added[at] ?? null });
    }
    removed = [];
    added = [];
  };
  for (const row of rows) {
    if (row.kind === 'line' && row.line.kind === 'del') {
      removed.push(row.line);
    } else if (row.kind === 'line' && row.line.kind === 'add') {
      added.push(row.line);
    } else if (row.kind === 'line') {
      flush();
      out.push({ kind: 'pair', left: row.line, right: row.line });
    } else {
      flush();
      out.push(row);
    }
  }
  flush();
  return out;
}

/** The lines on the new side that are on the page, for placing annotations. */
export function visibleLines(rows: readonly Row[]): DiffLine[] {
  return rows.flatMap((row) => (row.kind === 'line' ? [row.line] : []));
}

/** How many lines to fetch for a gap in one request. */
export const FETCH_LINES = 100;
export const FETCH_ALL_UP_TO = 200;

/** The number of lines one click on a gap fetches: the whole stretch when it is short, else the next hundred. */
export function fetchSize(gap: Gap, loaded: number): number {
  if (gap.count === null) {
    return FETCH_LINES;
  }
  const remaining = gap.count - loaded;
  return remaining <= FETCH_ALL_UP_TO ? remaining : FETCH_LINES;
}
