import { createHash } from 'node:crypto';
import { fail, isRecord, ok, type Result } from '../result.js';
import type { DiffFile, DiffHidden, DiffLimits, DiffSet } from './contract.js';
import type { RunRecord } from './lineage.js';
import { readRunBytes, readRunJson, type RunBytes } from './run-files.js';
import { diffTexts } from './text-diff.js';

interface Entry {
  readonly sha256: string;
  readonly size: number;
}

type Entries = ReadonlyMap<string, Entry>;

const BINARY_SNIFF_BYTES = 8000;

/** The files of a retained snapshot (`before-snapshot.json`, `after-snapshot.json`); directories are not listed. */
async function readEntries(run: RunRecord, name: string): Promise<Result<Entries>> {
  const json = await readRunJson(run.dir, name);
  if (json === null) {
    return fail('RUN_OUTPUT_MISSING', `Run ${run.runId} did not keep ${name}.`);
  }
  const entries = new Map<string, Entry>();
  for (const [path, value] of Object.entries(json)) {
    if (isRecord(value) && value['kind'] === 'file' && typeof value['sha256'] === 'string' && typeof value['size'] === 'number') {
      entries.set(path, { sha256: value['sha256'], size: value['size'] });
    }
  }
  return ok(entries);
}

function changedPaths(before: Entries, after: Entries): string[] {
  const paths = new Set([...before.keys(), ...after.keys()]);
  return [...paths].filter((path) => before.get(path)?.sha256 !== after.get(path)?.sha256).sort();
}

interface Side {
  readonly run: RunRecord;
  readonly folder: 'workspace-before' | 'workspace-after';
  readonly entry: Entry | undefined;
  readonly path: string;
}

function digest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The bytes of one side: empty for a side that does not exist, a `hidden` reason when it cannot be shown. */
async function readSide(side: Side, limits: DiffLimits): Promise<Result<RunBytes> | DiffHidden> {
  if (side.entry === undefined) {
    return ok({ bytes: Buffer.alloc(0), size: 0, truncated: false });
  }
  if (side.entry.size > limits.maxBytesPerFile) {
    return 'too_large';
  }
  const read = await readRunBytes(side.run.dir, `${side.folder}/${side.path}`, limits.maxBytesPerFile);
  if (!read.ok) {
    return 'unreadable';
  }
  return read.value.truncated || digest(read.value.bytes) !== side.entry.sha256 ? 'unverified' : read;
}

function isBinary(bytes: Buffer): boolean {
  return bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0);
}

function hiddenFile(path: string, status: DiffFile['status'], hidden: DiffHidden): DiffFile {
  return { path, oldPath: null, status, scope: 'unknown', modeChange: null, added: null, removed: null, hidden, hunks: [] };
}

function statusOf(before: Entry | undefined, after: Entry | undefined): DiffFile['status'] {
  if (before === undefined) {
    return 'added';
  }
  return after === undefined ? 'deleted' : 'modified';
}

function lineCount(file: DiffFile): number {
  return file.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
}

interface Comparison {
  readonly first: RunRecord;
  readonly last: RunRecord;
  readonly before: Entries;
  readonly after: Entries;
  readonly limits: DiffLimits;
}

/** The diff of one path between the first run's start and the last run's end. */
async function fileDiff(compare: Comparison, path: string): Promise<DiffFile> {
  const oldEntry = compare.before.get(path);
  const newEntry = compare.after.get(path);
  const status = statusOf(oldEntry, newEntry);
  const old = await readSide({ run: compare.first, folder: 'workspace-before', entry: oldEntry, path }, compare.limits);
  const next = await readSide({ run: compare.last, folder: 'workspace-after', entry: newEntry, path }, compare.limits);
  if (typeof old === 'string') {
    return hiddenFile(path, status, old);
  }
  if (typeof next === 'string') {
    return hiddenFile(path, status, next);
  }
  if (!old.ok || !next.ok) {
    return hiddenFile(path, status, 'unreadable');
  }
  if (isBinary(old.value.bytes) || isBinary(next.value.bytes)) {
    return hiddenFile(path, status, 'binary');
  }
  const diff = diffTexts(old.value.bytes.toString('utf8'), next.value.bytes.toString('utf8'));
  return { path, oldPath: null, status, scope: 'unknown', modeChange: null, added: diff.added, removed: diff.removed, hidden: null, hunks: diff.hunks };
}

function within(file: DiffFile, limits: DiffLimits, used: number): DiffFile {
  const lines = lineCount(file);
  if (lines > limits.maxLinesPerFile) {
    return { ...file, hidden: 'too_large', hunks: [] };
  }
  return used + lines > limits.maxTotalLines ? { ...file, hidden: 'over_budget', hunks: [] } : file;
}

/**
 * The change between the start of `first` (its `before-snapshot.json` and `workspace-before/`) and the end
 * of `last` (its `after-snapshot.json` and `workspace-after/`). A file is listed when its recorded hash differs,
 * and every file read is checked against the hash of its snapshot. A rename shows as a deleted and an added file.
 */
export async function diffFromSnapshots(first: RunRecord, last: RunRecord, limits: DiffLimits): Promise<Result<DiffSet>> {
  const before = await readEntries(first, 'before-snapshot.json');
  const after = await readEntries(last, 'after-snapshot.json');
  if (!before.ok) {
    return before;
  }
  if (!after.ok) {
    return after;
  }
  const paths = changedPaths(before.value, after.value);
  const compare: Comparison = { first, last, before: before.value, after: after.value, limits };
  const files: DiffFile[] = [];
  let used = 0;
  for (const path of paths.slice(0, limits.maxFiles)) {
    const file = within(await fileDiff(compare, path), limits, used);
    used += lineCount(file);
    files.push(file);
  }
  const known = files.filter((file) => file.added !== null);
  return ok({
    files,
    omittedFiles: Math.max(paths.length - limits.maxFiles, 0),
    added: known.reduce((sum, file) => sum + (file.added ?? 0), 0),
    removed: known.reduce((sum, file) => sum + (file.removed ?? 0), 0),
  });
}
