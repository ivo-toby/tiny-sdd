import type { DiffHunk, DiffLine } from './contract.js';

/** A hunk while its lines arrive; the counts of its header say when it is complete. */
export class OpenHunk {
  private readonly rows: DiffLine[] = [];
  private oldNo: number;
  private newNo: number;
  private oldLeft: number;
  private newLeft: number;

  constructor(
    private readonly header: { readonly oldStart: number; readonly oldLines: number; readonly newStart: number; readonly newLines: number; readonly section: string },
  ) {
    this.oldNo = header.oldStart;
    this.newNo = header.newStart;
    this.oldLeft = header.oldLines;
    this.newLeft = header.newLines;
  }

  get lines(): DiffLine[] {
    return this.rows;
  }

  /** True when the counts of the header are used up. */
  get done(): boolean {
    return this.oldLeft === 0 && this.newLeft === 0;
  }

  /** The kind the next patch line would have in this hunk, null when the hunk takes no such line. */
  kindOf(line: string): DiffLine['kind'] | null {
    const mark = line.charAt(0);
    if (mark === '+') {
      return this.newLeft > 0 ? 'add' : null;
    }
    if (mark === '-') {
      return this.oldLeft > 0 ? 'del' : null;
    }
    return (mark === ' ' || line === '') && this.oldLeft > 0 && this.newLeft > 0 ? 'context' : null;
  }

  /** Numbers the line, advances the counts, and returns the line (it is not stored; the caller decides). */
  next(kind: DiffLine['kind'], text: string): DiffLine {
    const line: DiffLine = { kind, oldNo: kind === 'add' ? null : this.oldNo, newNo: kind === 'del' ? null : this.newNo, text };
    if (kind !== 'add') {
      this.oldNo += 1;
      this.oldLeft -= 1;
    }
    if (kind !== 'del') {
      this.newNo += 1;
      this.newLeft -= 1;
    }
    return line;
  }

  clear(): void {
    this.rows.length = 0;
  }

  toHunk(): DiffHunk {
    return { ...this.header, lines: this.rows };
  }
}
