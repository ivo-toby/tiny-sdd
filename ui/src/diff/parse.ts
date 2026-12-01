import type { DiffFile, DiffLimits, DiffLine } from './contract.js';
import { FileBuilder } from './file-builder.js';
import { OpenHunk } from './hunk.js';
import { gitHeaderNames, headerName } from './paths.js';

export interface ParsedPatch {
  readonly files: DiffFile[];
  readonly omittedFiles: number;
  readonly added: number;
  readonly removed: number;
}

const HUNK_HEADER = /^@@ -(\d{1,9})(?:,(\d{1,9}))? \+(\d{1,9})(?:,(\d{1,9}))? @@(.*)$/su;
const MAX_SECTION_CHARS = 200;
const GIT_HEADER = 'diff --git ';
const OLD_MARK = '--- ';
const NEW_MARK = '+++ ';

function stripReturn(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

function hunkOf(line: string): OpenHunk | null {
  const match = HUNK_HEADER.exec(line);
  if (match === null) {
    return null;
  }
  const [, oldStart, oldLines, newStart, newLines, section] = match;
  return new OpenHunk({ oldStart: Number(oldStart), oldLines: Number(oldLines ?? '1'), newStart: Number(newStart), newLines: Number(newLines ?? '1'), section: (section ?? '').trim().slice(0, MAX_SECTION_CHARS) });
}

/** A single-pass reader of a unified or git diff. Lines are visited once; nothing is searched twice. */
class PatchParser {
  private readonly files: DiffFile[] = [];
  private omitted = 0;
  private totalAdded = 0;
  private totalRemoved = 0;
  private totalStored = 0;
  private builder: FileBuilder | null = null;
  private hunk: OpenHunk | null = null;
  /** The lines of the hunk that closed last, so a "\ No newline" marker can reach its line. */
  private lastLines: DiffLine[] | null = null;

  constructor(private readonly limits: DiffLimits) {}

  run(text: string): ParsedPatch {
    let at = 0;
    while (at < text.length) {
      const end = text.indexOf('\n', at);
      const stop = end === -1 ? text.length : end;
      this.line(stripReturn(text.slice(at, stop)));
      at = stop + 1;
    }
    this.finishFile();
    return { files: this.files, omittedFiles: this.omitted, added: this.totalAdded, removed: this.totalRemoved };
  }

  private line(line: string): void {
    if (this.hunk !== null && this.hunkLine(this.hunk, line)) {
      return;
    }
    this.headerLine(line);
  }

  private current(): FileBuilder {
    this.builder ??= new FileBuilder(this.limits, this.limits.maxTotalLines - this.totalStored);
    return this.builder;
  }

  private headerLine(line: string): void {
    if (line.startsWith('\\')) {
      this.markNoNewline();
      return;
    }
    this.lastLines = null;
    if (line.startsWith(GIT_HEADER)) {
      this.finishFile();
      this.current().gitNames = gitHeaderNames(line.slice(GIT_HEADER.length));
    } else if (line.startsWith('@@ ')) {
      this.openHunk(line);
    } else if (line.startsWith(OLD_MARK)) {
      this.oldLine(line.slice(OLD_MARK.length));
    } else if (line.startsWith(NEW_MARK)) {
      this.current().newName = headerName(line.slice(NEW_MARK.length));
    } else {
      this.builder?.applyMeta(line);
    }
  }

  /** A `---` line starts a new file when the one before it has hunks, or has its own `---` and no git header. */
  private oldLine(name: string): void {
    const b = this.builder;
    if (b !== null && (b.hunkCount > 0 || (b.oldName !== undefined && b.gitNames === null))) {
      this.finishFile();
    }
    this.current().oldName = headerName(name);
  }

  private openHunk(line: string): void {
    const hunk = hunkOf(line);
    if (hunk === null) {
      return;
    }
    this.current();
    this.hunk = hunk;
    if (hunk.done) {
      this.closeHunk();
    }
  }

  /** True when the line belonged to the open hunk. */
  private hunkLine(hunk: OpenHunk, line: string): boolean {
    const kind = hunk.kindOf(line);
    if (kind === null) {
      if (!line.startsWith('\\')) {
        this.closeHunk();
      }
      return false;
    }
    const taken = hunk.next(kind, line.slice(1));
    this.totalAdded += kind === 'add' ? 1 : 0;
    this.totalRemoved += kind === 'del' ? 1 : 0;
    this.current().add(hunk, taken);
    if (hunk.done) {
      this.closeHunk();
    }
    return true;
  }

  private closeHunk(): void {
    const hunk = this.hunk;
    this.hunk = null;
    if (hunk !== null) {
      this.lastLines = this.current().keep(hunk);
    }
  }

  private markNoNewline(): void {
    const lines = this.hunk === null ? this.lastLines : this.hunk.lines;
    const last = lines?.at(-1);
    if (lines !== null && last !== undefined) {
      lines[lines.length - 1] = { ...last, noNewline: true };
    }
  }

  private finishFile(): void {
    this.closeHunk();
    const b = this.builder;
    this.builder = null;
    this.lastLines = null;
    if (b?.meaningful() !== true) {
      return;
    }
    this.totalStored += b.kept;
    if (this.files.length < this.limits.maxFiles) {
      this.files.push(b.toFile());
    } else {
      this.omitted += 1;
    }
  }
}

/** Reads a unified or git-style diff into files and hunks, keeping at most what `limits` allows and counting the rest. */
export function parsePatch(text: string, limits: DiffLimits): ParsedPatch {
  return new PatchParser(limits).run(text);
}
