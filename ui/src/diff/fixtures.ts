import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const BEFORE = 'workspace-before';
const AFTER = 'workspace-after';

type Files = Readonly<Record<string, string | Buffer>>;

export interface DiffRunSpec {
  readonly taskId?: string;
  /** Files of `workspace-before/` and `workspace-after/`. */
  readonly before: Files;
  readonly after: Files;
  readonly allowed?: readonly string[] | null;
  /** The run this one builds on. */
  readonly baseRun?: string;
  /** Written as patch.diff instead of the output of `git diff --no-index`; null writes none. */
  readonly patch?: string | null;
  readonly outcome?: string;
  /** Leave result.json out, like a run that has not ended. */
  readonly noResult?: boolean;
  readonly noSnapshots?: boolean;
  readonly patchTruncated?: boolean;
}

function put(root: string, files: Files): void {
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

function snapshotOf(files: Files): Record<string, object> {
  const snapshot: Record<string, object> = {};
  for (const [path, content] of Object.entries(files)) {
    const parts = path.split('/');
    for (let depth = 1; depth < parts.length; depth += 1) {
      snapshot[parts.slice(0, depth).join('/')] = { kind: 'directory', sha256: null, size: null };
    }
    const bytes = Buffer.from(content);
    snapshot[path] = { kind: 'file', sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
  }
  return snapshot;
}

function changeOf(old: string | Buffer | undefined, next: string | Buffer | undefined): string {
  if (old === undefined) {
    return 'created';
  }
  return next === undefined ? 'deleted' : 'modified';
}

function changesOf(before: Files, after: Files): { path: string; change: string }[] {
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return paths.flatMap((path) => {
    const old = before[path];
    const next = after[path];
    if (old !== undefined && next !== undefined && Buffer.from(old).equals(Buffer.from(next))) {
      return [];
    }
    return [{ path, change: changeOf(old, next) }];
  });
}

/** The patch the worker writes: `git diff --no-index --binary --no-color --no-prefix` of the two workspaces, run in the run folder. */
export function gitPatch(directory: string): string {
  const ran = spawnSync('git', ['diff', '--no-index', '--binary', '--no-color', '--no-prefix', '--', BEFORE, AFTER], { cwd: directory, encoding: 'utf8' });
  return ran.stdout;
}

function writeEvidence(directory: string, runId: string, spec: DiffRunSpec): void {
  if (spec.noSnapshots !== true) {
    writeFileSync(join(directory, 'before-snapshot.json'), JSON.stringify(snapshotOf(spec.before)));
    writeFileSync(join(directory, 'after-snapshot.json'), JSON.stringify(snapshotOf(spec.after)));
  }
  const patch = spec.patch === undefined ? gitPatch(directory) : spec.patch;
  if (patch !== null) {
    writeFileSync(join(directory, 'patch.diff'), patch);
  }
  const taskId = spec.taskId ?? 'T-002';
  if (spec.noResult !== true) {
    const result = {
      schemaVersion: 1,
      runId,
      taskId,
      outcome: spec.outcome ?? 'completed',
      changedPaths: changesOf(spec.before, spec.after),
      patch: { available: true, truncated: spec.patchTruncated === true },
      ...(spec.baseRun === undefined ? {} : { baseRun: { id: spec.baseRun, paths: [] } }),
    };
    writeFileSync(join(directory, 'result.json'), JSON.stringify(result));
  }
  const allowed = spec.allowed === undefined ? changesOf(spec.before, spec.after).map((change) => change.path) : spec.allowed;
  writeFileSync(join(directory, 'packet.json'), JSON.stringify({ taskId, ...(allowed === null ? {} : { allowedPaths: allowed }) }));
}

/** Writes a run folder the way a worker leaves it: workspaces, snapshots, patch.diff, result.json and packet.json. */
export function writeDiffRun(project: string, runId: string, spec: DiffRunSpec): string {
  const directory = join(project, '.tinysdd', 'runs', runId);
  for (const [side, files] of [[BEFORE, spec.before], [AFTER, spec.after]] as const) {
    mkdirSync(join(directory, side), { recursive: true });
    put(join(directory, side), files);
  }
  writeEvidence(directory, runId, spec);
  return directory;
}
