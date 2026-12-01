import type { DiffLine } from '../../../src/diff/contract.js';

/**
 * A note shown at a line of the new side of a file's diff: for example a finding of the review loop.
 * `file` is the path as the diff names it, `line` the line number in the new file, `label` a short
 * heading (a severity, a reviewer) and `text` the note. All of it is shown as text.
 */
export interface DiffAnnotation {
  readonly file: string;
  readonly line: number;
  readonly label: string;
  readonly text: string;
}

export interface PlacedAnnotations {
  /** Notes by the new-side line number they belong under, for lines that are on the page. */
  readonly byLine: ReadonlyMap<number, readonly DiffAnnotation[]>;
  /** Notes whose line is not on the page (collapsed or outside every hunk). */
  readonly loose: readonly DiffAnnotation[];
}

/** Sorts the notes of one file into those that have a visible new-side line and those that have not. */
export function placeAnnotations(visible: readonly DiffLine[], file: string, annotations: readonly DiffAnnotation[]): PlacedAnnotations {
  const shown = new Set(visible.flatMap((line) => (line.newNo === null ? [] : [line.newNo])));
  const byLine = new Map<number, DiffAnnotation[]>();
  const loose: DiffAnnotation[] = [];
  for (const note of annotations) {
    if (note.file !== file) {
      continue;
    }
    if (shown.has(note.line)) {
      byLine.set(note.line, [...(byLine.get(note.line) ?? []), note]);
    } else {
      loose.push(note);
    }
  }
  return { byLine, loose };
}
