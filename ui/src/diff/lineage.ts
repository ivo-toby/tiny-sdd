import { fail, isRecord, ok, type Result } from '../result.js';
import { openRunDir, readRunJson, type Json, type RunDir } from './run-files.js';

const MAX_CHAIN = 32;

/** What a run's `result.json` and `packet.json` say, as far as the diff needs. */
export interface RunRecord {
  readonly runId: string;
  readonly dir: RunDir;
  readonly taskId: string | null;
  readonly outcome: string | null;
  /** `baseRun.id` of the result: the run this one builds on. */
  readonly baseRunId: string | null;
  /** Paths the run changed, from `changedPaths`. */
  readonly changed: readonly string[];
  /** `packet.allowedPaths`; null when the packet could not be read. */
  readonly allowed: readonly string[] | null;
  /** `result.patch.truncated`: the patch was too big and patch.diff is empty. */
  readonly patchTruncated: boolean;
  readonly hasResult: boolean;
}

export interface Chain {
  /** The runs of the lineage, the first run of the task first, the asked run last. */
  readonly records: readonly RunRecord[];
  /** False when a run the chain names is missing or unreadable; `records` then starts after the gap. */
  readonly complete: boolean;
  readonly missing: string | null;
}

function strings(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((item): item is string => typeof item === 'string') ? value : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function changedOf(result: Json | null): string[] {
  const list = Array.isArray(result?.['changedPaths']) ? result['changedPaths'] : [];
  return list.flatMap((entry): string[] => (isRecord(entry) && typeof entry['path'] === 'string' ? [entry['path']] : []));
}

function patchTruncated(result: Json | null): boolean {
  const patch = result?.['patch'];
  return isRecord(patch) && patch['truncated'] === true;
}

/** The record of one run; fails only when the run folder does not exist. */
export async function readRecord(projectPath: string, runId: string): Promise<Result<RunRecord>> {
  const dir = await openRunDir(projectPath, runId);
  if (!dir.ok) {
    return dir;
  }
  const result = await readRunJson(dir.value, 'result.json');
  const packet = await readRunJson(dir.value, 'packet.json');
  const base = isRecord(result?.['baseRun']) ? text(result['baseRun']['id']) : null;
  return ok({
    runId,
    dir: dir.value,
    taskId: text(result?.['taskId']) ?? text(packet?.['taskId']),
    outcome: text(result?.['outcome']),
    baseRunId: base,
    changed: changedOf(result),
    allowed: strings(packet?.['allowedPaths']),
    patchTruncated: patchTruncated(result),
    hasResult: result !== null,
  });
}

const RUN_ID = /^worker-[A-Za-z0-9._-]+$/u;

/** The lineage of a run, following `baseRun.id` back to the first run; bounded and cycle-safe. */
export async function readChain(projectPath: string, runId: string): Promise<Result<Chain>> {
  const first = await readRecord(projectPath, runId);
  if (!first.ok) {
    return first;
  }
  const records: RunRecord[] = [first.value];
  const seen = new Set([runId]);
  let next = first.value.baseRunId;
  while (next !== null) {
    if (seen.has(next) || seen.size >= MAX_CHAIN || !RUN_ID.test(next)) {
      return ok({ records, complete: false, missing: next });
    }
    seen.add(next);
    const record = await readRecord(projectPath, next);
    if (!record.ok) {
      return ok({ records, complete: false, missing: next });
    }
    records.unshift(record.value);
    next = record.value.baseRunId;
  }
  return ok({ records, complete: true, missing: null });
}

export function noPatch(runId: string): Result<never> {
  return fail('RUN_OUTPUT_MISSING', `Run ${runId} has no patch.diff and no retained workspaces to compare, so there is no diff to show.`);
}
