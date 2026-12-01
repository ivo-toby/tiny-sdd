import { fail, ok, type Result } from '../result.js';
import type { DiffFile, DiffRunData, DiffScope, DiffScopeName, DiffSet } from './contract.js';
import { DIFF_LIMITS, MAX_PATCH_BYTES } from './limits.js';
import { noPatch, readChain, type Chain, type RunRecord } from './lineage.js';
import { parsePatch } from './parse.js';
import { readRunBytes } from './run-files.js';
import { diffFromSnapshots } from './snapshot-diff.js';

function isAllowed(path: string, allowed: readonly string[]): boolean {
  return allowed.some((entry) => {
    const plain = entry.startsWith('./') ? entry.slice(2) : entry;
    return plain !== '' && (path === plain || path.startsWith(plain.endsWith('/') ? plain : `${plain}/`));
  });
}

function scopeOf(file: DiffFile, allowed: readonly string[] | null): DiffScope {
  if (allowed === null) {
    return 'unknown';
  }
  const paths = file.oldPath === null ? [file.path] : [file.path, file.oldPath];
  return paths.every((path) => isAllowed(path, allowed)) ? 'allowed' : 'outside';
}

export function withScope(set: DiffSet, allowed: readonly string[] | null): DiffSet {
  return { ...set, files: set.files.map((file) => ({ ...file, scope: scopeOf(file, allowed) })) };
}

interface PatchRead {
  readonly set: DiffSet;
  readonly notes: string[];
}

/** The run's own patch.diff; null when it is absent, or empty although the run changed files (the worker leaves it empty when the patch was too big). */
async function fromPatch(run: RunRecord): Promise<PatchRead | null> {
  const read = await readRunBytes(run.dir, 'patch.diff', MAX_PATCH_BYTES);
  if (!read.ok) {
    return null;
  }
  const empty = read.value.bytes.length === 0;
  if (empty && (run.patchTruncated || run.changed.length > 0)) {
    return null;
  }
  const parsed = parsePatch(read.value.bytes.toString('utf8'), DIFF_LIMITS);
  const notes = read.value.truncated ? [`patch.diff is larger than ${String(MAX_PATCH_BYTES)} bytes; only its start is shown.`] : [];
  return { set: { files: parsed.files, omittedFiles: parsed.omittedFiles, added: parsed.added, removed: parsed.removed }, notes };
}

interface Shown {
  readonly source: DiffRunData['source'];
  readonly set: DiffSet | null;
  readonly notes: readonly string[];
  readonly unavailable: DiffRunData['unavailable'];
}

async function ownDiff(run: RunRecord): Promise<Result<Shown>> {
  const patch = await fromPatch(run);
  if (patch !== null) {
    return ok({ source: 'patch', set: patch.set, notes: patch.notes, unavailable: null });
  }
  const derived = await diffFromSnapshots(run, run, DIFF_LIMITS);
  if (!derived.ok) {
    return noPatch(run.runId);
  }
  return ok({ source: 'snapshots', set: derived.value, notes: [`Run ${run.runId} has no usable patch.diff; the diff is computed from its retained before and after workspaces.`], unavailable: null });
}

function unavailable(code: string, message: string): Shown {
  return { source: null, set: null, notes: [], unavailable: { code, message } };
}

async function wholeTask(chain: Chain): Promise<Shown> {
  const [first] = chain.records;
  const last = chain.records.at(-1);
  if (first === undefined || last === undefined) {
    return unavailable('RUN_CHAIN_BROKEN', 'The run lineage is empty.');
  }
  if (!chain.complete) {
    return unavailable('RUN_CHAIN_BROKEN', `The whole-task change cannot be built: run ${chain.missing ?? 'a run of the lineage'} is no longer retained or cannot be read, so the state before the first run is unknown.`);
  }
  const derived = await diffFromSnapshots(first, last, DIFF_LIMITS);
  if (!derived.ok) {
    return unavailable('SNAPSHOTS_MISSING', `The whole-task change cannot be built: ${derived.error.message}`);
  }
  return { source: 'snapshots', set: derived.value, notes: [`Computed from the retained workspaces of ${String(chain.records.length)} runs: the state before run ${first.runId} against the end of run ${last.runId}.`], unavailable: null };
}

/** The diff of a run: its own change, or (scope `task`) the whole lineage back to the first run of the task. */
export async function diffOfRun(projectPath: string, runId: string, scope: DiffScopeName): Promise<Result<DiffRunData>> {
  const chain = await readChain(projectPath, runId);
  if (!chain.ok) {
    return chain;
  }
  const last = chain.value.records.at(-1);
  if (last === undefined) {
    return fail('RUN_NOT_FOUND', `No run ${runId} in this project.`);
  }
  const single = chain.value.records.length === 1 && chain.value.complete;
  const shown = scope === 'run' || single ? await ownDiff(last) : ok(await wholeTask(chain.value));
  if (!shown.ok) {
    return shown;
  }
  const { source, set, notes, unavailable: missing } = shown.value;
  return ok({
    runId,
    taskId: last.taskId,
    outcome: last.outcome,
    scope,
    baseRunId: last.baseRunId,
    chain: chain.value.records.map((record) => record.runId),
    source,
    allowed: last.allowed,
    set: set === null ? null : withScope(set, last.allowed),
    unavailable: missing,
    notes,
    limits: DIFF_LIMITS,
  });
}
