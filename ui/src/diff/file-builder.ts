import type { DiffFile, DiffFileStatus, DiffHidden, DiffHunk, DiffLimits, DiffLine } from './contract.js';
import type { OpenHunk } from './hunk.js';
import { headerName, stripPrefixes, stripSidePrefix, stripWorkspacePrefix, UNKNOWN_PATH } from './paths.js';

/** The header lines that say how a file was made, removed, moved or changed in mode, by the text each starts with. */
const META = {
  created: 'new file mode ',
  deleted: 'deleted file mode ',
  oldMode: 'old mode ',
  newMode: 'new mode ',
  renameFrom: 'rename from ',
  renameTo: 'rename to ',
  copyFrom: 'copy from ',
  copyTo: 'copy to ',
} as const;
type MetaKey = (typeof META)[keyof typeof META];
const META_KEYS: readonly MetaKey[] = Object.values(META);

interface Names {
  readonly path: string;
  readonly oldPath: string | null;
}

/** What one file's header and hunks have said so far. */
export class FileBuilder {
  oldName: string | null | undefined;
  newName: string | null | undefined;
  gitNames: readonly [string, string] | null = null;
  private readonly meta = new Map<MetaKey, string>();
  private binary = false;
  private hunks: DiffHunk[] = [];
  private added = 0;
  private removed = 0;
  private hidden: DiffHidden | null = null;
  private bytes = 0;
  /** Lines of this file kept in the response. */
  stored = 0;

  /** `budgetLeft` is how many lines the files before this one left of the response's line budget. */
  constructor(
    private readonly limits: DiffLimits,
    private readonly budgetLeft: number,
  ) {}

  get hunkCount(): number {
    return this.hunks.length;
  }

  get kept(): number {
    return this.hidden === null ? this.stored : 0;
  }

  meaningful(): boolean {
    return this.gitNames !== null || this.oldName !== undefined || this.newName !== undefined || this.binary || this.hunks.length > 0;
  }

  /** Takes a header line that says how the file was made, renamed, copied or changed in mode, or that it is binary. */
  applyMeta(line: string): void {
    if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
      this.binary = true;
      return;
    }
    const key = META_KEYS.find((candidate) => line.startsWith(candidate));
    if (key !== undefined) {
      this.meta.set(key, line.slice(key.length));
    }
  }

  /** A name a meta line gave, with quotes undone. */
  private named(key: MetaKey): string | undefined {
    const value = this.meta.get(key);
    return value === undefined ? undefined : (headerName(value) ?? value);
  }

  /** Counts a line of `hunk` and keeps it unless a limit is passed; past one the file is hidden and only counted. */
  add(hunk: OpenHunk, line: DiffLine): void {
    if (line.kind === 'add') {
      this.added += 1;
    } else if (line.kind === 'del') {
      this.removed += 1;
    }
    if (this.hidden !== null) {
      return;
    }
    this.stored += 1;
    this.bytes += line.text.length + 1;
    if (this.stored > this.limits.maxLinesPerFile || this.bytes > this.limits.maxBytesPerFile) {
      this.hide('too_large', hunk);
    } else if (this.stored > this.budgetLeft) {
      this.hide('over_budget', hunk);
    } else {
      hunk.lines.push(line);
    }
  }

  private hide(reason: DiffHidden, hunk: OpenHunk): void {
    this.hidden = reason;
    this.hunks = [];
    hunk.clear();
  }

  /** Keeps a finished hunk; returns its lines, or null when the file is hidden. */
  keep(hunk: OpenHunk): DiffLine[] | null {
    if (this.hidden !== null) {
      return null;
    }
    this.hunks.push(hunk.toHunk());
    return hunk.lines;
  }

  private status(): DiffFileStatus {
    if (this.meta.has(META.created) || this.oldName === null) {
      return 'added';
    }
    if (this.meta.has(META.deleted) || this.newName === null) {
      return 'deleted';
    }
    if (this.meta.has(META.renameFrom)) {
      return 'renamed';
    }
    return this.meta.has(META.copyFrom) ? 'copied' : 'modified';
  }

  private modeChange(): string | null {
    const old = this.meta.get(META.oldMode);
    const next = this.meta.get(META.newMode);
    return old !== undefined && next !== undefined && old !== next ? `${old} -> ${next}` : null;
  }

  private sides(): { readonly old: string | null; readonly new: string | null } | null {
    if (this.oldName !== undefined && this.newName !== undefined) {
      return stripPrefixes(this.oldName, this.newName);
    }
    return this.gitNames === null ? null : stripPrefixes(this.gitNames[0], this.gitNames[1]);
  }

  private movedNames(sides: ReturnType<FileBuilder['sides']>): Names {
    const from = this.named(META.renameFrom) ?? this.named(META.copyFrom);
    const to = this.named(META.renameTo) ?? this.named(META.copyTo) ?? sides?.new ?? UNKNOWN_PATH;
    return { path: stripWorkspacePrefix(to), oldPath: from === undefined ? null : stripWorkspacePrefix(from) };
  }

  private names(status: DiffFileStatus): Names {
    const sides = this.sides();
    const [gitOld, gitNew] = this.gitNames ?? [UNKNOWN_PATH, UNKNOWN_PATH];
    if (status === 'renamed' || status === 'copied') {
      return this.movedNames(sides);
    }
    if (status === 'deleted') {
      return { path: sides?.old ?? stripSidePrefix(gitOld), oldPath: null };
    }
    return { path: sides?.new ?? (status === 'added' ? stripSidePrefix(gitNew) : UNKNOWN_PATH), oldPath: null };
  }

  toFile(): DiffFile {
    const status = this.status();
    const hidden: DiffHidden | null = this.binary ? 'binary' : this.hidden;
    return {
      ...this.names(status),
      status,
      scope: 'unknown',
      modeChange: this.modeChange(),
      added: this.binary ? null : this.added,
      removed: this.binary ? null : this.removed,
      hidden,
      hunks: hidden === null ? this.hunks : [],
    };
  }
}
