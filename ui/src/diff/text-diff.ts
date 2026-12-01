import type { DiffHunk, DiffLine } from './contract.js';

/** Unchanged lines kept around a change, like `git diff`. */
export const CONTEXT_LINES = 3;
/** Edit distance up to which the diff is minimal; past it the changed middle is shown as one replacement. */
export const MAX_EDIT_DISTANCE = 1000;

type Op = 'eq' | 'add' | 'del';

export interface TextDiff {
  readonly hunks: DiffHunk[];
  readonly added: number;
  readonly removed: number;
}

/** Lines with their line break kept, so a last line without one differs from the same line with one. */
export function splitLines(text: string): string[] {
  const lines: string[] = [];
  let at = 0;
  while (at < text.length) {
    const end = text.indexOf('\n', at);
    const stop = end === -1 ? text.length : end + 1;
    lines.push(text.slice(at, stop));
    at = stop;
  }
  return lines;
}

function equalRun(a: readonly string[], b: readonly string[], from: number, fromB: number): number {
  let length = 0;
  while (from + length < a.length && fromB + length < b.length && a[from + length] === b[fromB + length]) {
    length += 1;
  }
  return length;
}

interface Frontier {
  /** Furthest x reached on each diagonal k, at index k + offset. */
  readonly v: Int32Array;
  readonly offset: number;
}

/** True when the path for diagonal `k` comes down from diagonal k + 1 (an insertion) rather than along from k - 1. */
function comesDown(v: Int32Array, offset: number, k: number, d: number): boolean {
  return k === -d || (k !== d && (v[k - 1 + offset] ?? 0) < (v[k + 1 + offset] ?? 0));
}

/** Extends diagonal `k` of step `d` as far as the lines match; returns the x it reaches. */
function advance(frontier: Frontier, k: number, d: number, sides: readonly [readonly string[], readonly string[]]): number {
  const { v, offset } = frontier;
  const start = comesDown(v, offset, k, d) ? (v[k + 1 + offset] ?? 0) : (v[k - 1 + offset] ?? 0) + 1;
  const x = start + equalRun(sides[0], sides[1], start, start - k);
  v[k + offset] = x;
  return x;
}

const FRONTIER_PADDING = 3;

/** Myers' O(ND) algorithm with the trace kept for the walk back; null past `limit` edits. */
function myers(a: readonly string[], b: readonly string[], limit: number): Op[] | null {
  const max = Math.min(a.length + b.length, limit);
  const frontier: Frontier = { v: new Int32Array(2 * max + FRONTIER_PADDING), offset: max + 1 };
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d += 1) {
    trace.push(frontier.v.slice());
    for (let k = -d; k <= d; k += 2) {
      const x = advance(frontier, k, d, [a, b]);
      if (x >= a.length && x - k >= b.length) {
        return walkBack(trace, { n: a.length, m: b.length, last: d, offset: frontier.offset });
      }
    }
  }
  return null;
}

interface Walk {
  readonly n: number;
  readonly m: number;
  readonly last: number;
  readonly offset: number;
}

function pushEqual(ops: Op[], count: number): void {
  for (let index = 0; index < count; index += 1) {
    ops.push('eq');
  }
}

function walkBack(trace: readonly Int32Array[], walk: Walk): Op[] {
  const ops: Op[] = [];
  let x = walk.n;
  let y = walk.m;
  for (let d = walk.last; d > 0; d -= 1) {
    const before = trace[d] ?? new Int32Array();
    const k = x - y;
    const prevK = comesDown(before, walk.offset, k, d) ? k + 1 : k - 1;
    const prevX = before[prevK + walk.offset] ?? 0;
    const prevY = prevX - prevK;
    const run = Math.min(x - prevX, y - prevY);
    pushEqual(ops, run);
    ops.push(x - run === prevX ? 'add' : 'del');
    x = prevX;
    y = prevY;
  }
  pushEqual(ops, Math.min(x, y));
  return ops.reverse();
}

function script(a: readonly string[], b: readonly string[], limit: number): Op[] {
  const prefix = equalRun(a, b, 0, 0);
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) {
    suffix += 1;
  }
  const middleA = a.slice(prefix, a.length - suffix);
  const middleB = b.slice(prefix, b.length - suffix);
  const middle = myers(middleA, middleB, limit) ?? [...middleA.map((): Op => 'del'), ...middleB.map((): Op => 'add')];
  return [...Array.from({ length: prefix }, (): Op => 'eq'), ...middle, ...Array.from({ length: suffix }, (): Op => 'eq')];
}

function lineText(raw: string): string {
  const text = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
  return text.endsWith('\r') ? text.slice(0, -1) : text;
}

function rowOf(kind: DiffLine['kind'], raw: string, oldNo: number | null, newNo: number | null): DiffLine {
  const text = lineText(raw);
  return raw.endsWith('\n') ? { kind, oldNo, newNo, text } : { kind, oldNo, newNo, text, noNewline: true };
}

function rowsOf(ops: readonly Op[], a: readonly string[], b: readonly string[]): DiffLine[] {
  const rows: DiffLine[] = [];
  let x = 0;
  let y = 0;
  for (const op of ops) {
    if (op === 'eq') {
      rows.push(rowOf('context', a[x] ?? '', x + 1, y + 1));
      x += 1;
      y += 1;
    } else if (op === 'del') {
      rows.push(rowOf('del', a[x] ?? '', x + 1, null));
      x += 1;
    } else {
      rows.push(rowOf('add', b[y] ?? '', null, y + 1));
      y += 1;
    }
  }
  return rows;
}

/** Index ranges [from, to) of the rows to show: every change with `context` rows around it, close ranges merged. */
function ranges(rows: readonly DiffLine[], context: number): [number, number][] {
  const found: [number, number][] = [];
  rows.forEach((row, index) => {
    if (row.kind === 'context') {
      return;
    }
    const from = Math.max(index - context, 0);
    const to = Math.min(index + context + 1, rows.length);
    const last = found.at(-1);
    if (last !== undefined && from <= last[1]) {
      last[1] = to;
    } else {
      found.push([from, to]);
    }
  });
  return found;
}

interface Before {
  /** Rows of the old side, and of the new side, before each row index. */
  readonly old: Int32Array;
  readonly new: Int32Array;
}

function countBefore(rows: readonly DiffLine[]): Before {
  const old = new Int32Array(rows.length + 1);
  const next = new Int32Array(rows.length + 1);
  rows.forEach((row, index) => {
    old[index + 1] = (old[index] ?? 0) + (row.kind === 'add' ? 0 : 1);
    next[index + 1] = (next[index] ?? 0) + (row.kind === 'del' ? 0 : 1);
  });
  return { old, new: next };
}

function hunkOf(rows: readonly DiffLine[], [from, to]: readonly [number, number], before: Before): DiffHunk {
  const lines = rows.slice(from, to);
  const oldLines = (before.old[to] ?? 0) - (before.old[from] ?? 0);
  const newLines = (before.new[to] ?? 0) - (before.new[from] ?? 0);
  const oldFirst = (before.old[from] ?? 0) + 1;
  const newFirst = (before.new[from] ?? 0) + 1;
  return { oldStart: oldLines === 0 ? oldFirst - 1 : oldFirst, oldLines, newStart: newLines === 0 ? newFirst - 1 : newFirst, newLines, section: '', lines };
}

/** The line diff of two texts as hunks with context, in the shape a parsed patch has. */
export function diffTexts(oldText: string, newText: string, limit: number = MAX_EDIT_DISTANCE): TextDiff {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const rows = rowsOf(script(a, b, limit), a, b);
  const before = countBefore(rows);
  const added = rows.filter((row) => row.kind === 'add').length;
  const removed = rows.filter((row) => row.kind === 'del').length;
  return { hunks: ranges(rows, CONTEXT_LINES).map((range) => hunkOf(rows, range, before)), added, removed };
}

