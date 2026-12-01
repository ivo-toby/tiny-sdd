// The wire shapes of the diff routes, shared by the daemon and the page.
// A declaration file with no imports on purpose, like api/contract.d.ts: import it with `import type` only.

export type DiffLineKind = 'context' | 'add' | 'del';

export interface DiffLine {
  readonly kind: DiffLineKind;
  /** The line number in the old file; null for an added line. */
  readonly oldNo: number | null;
  /** The line number in the new file; null for a removed line. */
  readonly newNo: number | null;
  /** The line without its line break (and without a trailing carriage return). */
  readonly text: string;
  /** The file has no line break after this line ("\ No newline at end of file"). */
  readonly noNewline?: true;
}

export interface DiffHunk {
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  /** The text after the second `@@` (git puts the enclosing function there); may be empty. */
  readonly section: string;
  readonly lines: readonly DiffLine[];
}

export type DiffFileStatus = 'added' | 'deleted' | 'modified' | 'renamed' | 'copied';

/**
 * Whether the path is among the task's allowed files: `outside` when the run's packet lists allowed
 * paths and this path is not under one, `unknown` when no packet could be read.
 */
export type DiffScope = 'allowed' | 'outside' | 'unknown';

/** Why a file has no hunks: `binary`, `too_large` (over a per-file limit), `over_budget` (the response's line budget ran out), `unverified` (the retained file does not match its snapshot), `unreadable`. */
export type DiffHidden = 'binary' | 'too_large' | 'over_budget' | 'unverified' | 'unreadable';

export interface DiffFile {
  /** The path after the change (before it for a deleted file). */
  readonly path: string;
  /** The path before a rename or copy; null otherwise. */
  readonly oldPath: string | null;
  readonly status: DiffFileStatus;
  readonly scope: DiffScope;
  /** `100644 -> 100755` style mode change, null when none. */
  readonly modeChange: string | null;
  /** Counts of changed lines; null when the file was not read (too large to diff from snapshots). */
  readonly added: number | null;
  readonly removed: number | null;
  readonly hidden: DiffHidden | null;
  readonly hunks: readonly DiffHunk[];
}

export interface DiffLimits {
  readonly maxFiles: number;
  readonly maxLinesPerFile: number;
  readonly maxBytesPerFile: number;
  readonly maxTotalLines: number;
}

export interface DiffSet {
  readonly files: readonly DiffFile[];
  /** Files past `maxFiles` that are not listed. */
  readonly omittedFiles: number;
  /** Totals over every file, listed or not, where the counts are known. */
  readonly added: number;
  readonly removed: number;
}

export type DiffScopeName = 'run' | 'task';

/** `patch` is the run's own patch.diff; `snapshots` is computed from retained before/after workspaces. */
export type DiffSource = 'patch' | 'snapshots';

export interface DiffRunData {
  /** The run whose retained `workspace-after` holds the new side; the lines route reads from it. */
  readonly runId: string;
  readonly taskId: string | null;
  readonly outcome: string | null;
  /** What the diff covers: this run's own change, or the whole task (first run of its chain to this run). */
  readonly scope: DiffScopeName;
  /** The run this run builds on (`--base-run`); null for a first run. */
  readonly baseRunId: string | null;
  /** The runs of the lineage, the first run first, this run last. */
  readonly chain: readonly string[];
  /** Null when `unavailable` is set. */
  readonly source: DiffSource | null;
  /** The allowed paths of the run's packet; null when it could not be read. */
  readonly allowed: readonly string[] | null;
  readonly set: DiffSet | null;
  /** Set when the asked scope cannot be shown; says why instead of guessing. */
  readonly unavailable: { readonly code: string; readonly message: string } | null;
  /** The patch was cut or missing, so a smaller or derived diff is shown. */
  readonly notes: readonly string[];
  readonly limits: DiffLimits;
}

export interface DiffGroup {
  readonly taskId: string;
  readonly title: string | null;
  readonly data: DiffRunData;
}

export interface DiffSkippedTask {
  readonly taskId: string;
  readonly reason: string;
}

export interface DiffFeatureData {
  readonly feature: string;
  readonly groups: readonly DiffGroup[];
  readonly skipped: readonly DiffSkippedTask[];
  /** Paths more than one task's group changes. */
  readonly overlaps: readonly string[];
  readonly added: number;
  readonly removed: number;
  readonly fileCount: number;
}

/** A range of lines of a changed file's new side, from the run's retained `workspace-after`. */
export interface DiffLinesData {
  readonly path: string;
  /** The first line number returned (from 1). */
  readonly from: number;
  readonly lines: readonly string[];
  /** The file ends at or before the last returned line. */
  readonly eof: boolean;
}
