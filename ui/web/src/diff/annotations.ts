import type { DiffLine } from '../../../src/diff/contract.js';

/**
 * A note shown in the diff: for example a finding of the review loop. `file` is the path as the diff
 * names it (null: the note belongs to no file), `line` the line number in the new file (null: the note
 * belongs to the file as a whole), `label` a short heading (a class, a reviewer) and `text` the note.
 * All of it is shown as text.
 */
export interface DiffAnnotation {
  readonly file: string | null;
  readonly line: number | null;
  readonly label: string;
  readonly text: string;
}

export interface PlacedAnnotations {
  /** Notes by the new-side line number they belong under, for lines that are on the page. */
  readonly byLine: ReadonlyMap<number, readonly DiffAnnotation[]>;
  /** Notes of the file without a line: shown at the top of the file. */
  readonly top: readonly DiffAnnotation[];
  /** Notes whose line is not on the page (collapsed or outside every hunk). */
  readonly loose: readonly DiffAnnotation[];
}

/** Sorts the notes of one file into those at the top, those under a visible new-side line and those whose line is not shown. */
export function placeAnnotations(visible: readonly DiffLine[], file: string, annotations: readonly DiffAnnotation[]): PlacedAnnotations {
  const shown = new Set(visible.flatMap((line) => (line.newNo === null ? [] : [line.newNo])));
  const byLine = new Map<number, DiffAnnotation[]>();
  const top: DiffAnnotation[] = [];
  const loose: DiffAnnotation[] = [];
  for (const note of annotations) {
    if (note.file !== file) {
      continue;
    }
    if (note.line === null) {
      top.push(note);
    } else if (shown.has(note.line)) {
      byLine.set(note.line, [...(byLine.get(note.line) ?? []), note]);
    } else {
      loose.push(note);
    }
  }
  return { byLine, top, loose };
}

/** The notes that have no place in any file of the diff: no file, or a file the diff does not touch. */
export function unplacedAnnotations(paths: readonly string[], annotations: readonly DiffAnnotation[]): DiffAnnotation[] {
  const known = new Set(paths);
  return annotations.filter((note) => note.file === null || !known.has(note.file));
}
