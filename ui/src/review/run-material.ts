import { join } from 'node:path';
import { readProjectFile } from '../api/task-files.js';
import { fail, isRecord, ok, type Result } from '../result.js';
import { isRunId } from '../tinysdd/client.js';

const MAX_BRIEF_BYTES = 65_536;
const MAX_PATCH_BYTES = 262_144;
const MAX_JSON_BYTES = 67_108_864;
const MAX_LISTED = 200;

export interface ObservedCheck {
  readonly checkId: string | null;
  /** `passed`, `failed`, `timed_out`, `cancelled`, or the error code of a check that could not run. */
  readonly outcome: string;
  readonly exitCode: number | null;
}

/** What the retained run folder says about a run: the input of a review. All text is untrusted. */
export interface RunMaterial {
  readonly runId: string;
  readonly taskId: string | null;
  readonly outcome: string | null;
  readonly brief: { readonly path: string; readonly text: string; readonly truncated: boolean } | null;
  readonly allowed: readonly string[];
  readonly protectedPaths: readonly string[];
  readonly contextPath: string | null;
  readonly checksPath: string | null;
  readonly patch: { readonly text: string; readonly truncated: boolean } | null;
  readonly changed: readonly { readonly path: string; readonly change: string }[];
  readonly scopeViolations: readonly string[];
  readonly observedChecks: readonly ObservedCheck[];
  /** The run this one builds on (a revision), when it records one. */
  readonly baseRunId: string | null;
}

type Json = Record<string, unknown>;

export function runFolder(runId: string): string {
  return join('.tinysdd', 'runs', runId);
}

async function readJson(projectPath: string, runId: string, name: string): Promise<Json | null> {
  const read = await readProjectFile(projectPath, join(runFolder(runId), name), MAX_JSON_BYTES, runFolder(runId));
  if (!read.ok || read.value.truncated) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(read.value.text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(0, MAX_LISTED) : [];
}

function member(source: Json | null, key: string): Json | null {
  const value = source?.[key];
  return isRecord(value) ? value : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function changes(result: Json | null): { path: string; change: string }[] {
  const list = Array.isArray(result?.['changedPaths']) ? result['changedPaths'] : [];
  return list.slice(0, MAX_LISTED).flatMap((item) => (isRecord(item) && typeof item['path'] === 'string' ? [{ path: item['path'], change: text(item['change']) ?? 'changed' }] : []));
}

function violations(result: Json | null): string[] {
  const list = Array.isArray(result?.['scopeViolations']) ? result['scopeViolations'] : [];
  return list.slice(0, MAX_LISTED).flatMap((item) => (isRecord(item) && typeof item['path'] === 'string' ? [`${item['path']}: ${text(item['reason']) ?? 'outside the scope'}`] : []));
}

function observed(result: Json | null): ObservedCheck[] {
  const runs = member(result, 'workerObservedChecks')?.['runs'];
  if (!Array.isArray(runs)) {
    return [];
  }
  return runs.slice(0, MAX_LISTED).flatMap((item): ObservedCheck[] => {
    if (!isRecord(item)) {
      return [];
    }
    const error = member(item, 'error');
    const code = typeof item['exitCode'] === 'number' ? item['exitCode'] : null;
    return [{ checkId: text(item['checkId']), outcome: text(item['outcome']) ?? text(error?.['code']) ?? 'unknown', exitCode: code }];
  });
}

function patchOf(read: Result<{ readonly text: string; readonly truncated: boolean }>): RunMaterial['patch'] {
  return read.ok ? { text: read.value.text, truncated: read.value.truncated } : null;
}

function briefOf(packet: Json | null): RunMaterial['brief'] {
  const brief = member(packet, 'brief');
  const body = brief?.['text'];
  if (typeof body !== 'string') {
    return null;
  }
  return { path: text(brief?.['path']) ?? 'the brief', text: body.slice(0, MAX_BRIEF_BYTES), truncated: body.length > MAX_BRIEF_BYTES };
}

function packetFields(packet: Json | null): Pick<RunMaterial, 'brief' | 'allowed' | 'protectedPaths' | 'contextPath' | 'checksPath'> {
  return {
    brief: briefOf(packet),
    allowed: strings(packet?.['allowedPaths']),
    protectedPaths: strings(packet?.['protectedPaths']),
    contextPath: text(member(packet, 'context')?.['path']),
    checksPath: text(member(packet, 'checks')?.['path']),
  };
}

/** Reads the run's `packet.json`, `result.json` and `patch.diff`, each bounded and kept inside the run folder. */
export async function loadRunMaterial(projectPath: string, runId: string): Promise<Result<RunMaterial>> {
  if (!isRunId(runId)) {
    return fail('REVIEW_NOT_POSSIBLE', `${runId} is not a run id.`);
  }
  const [packet, result] = await Promise.all([readJson(projectPath, runId, 'packet.json'), readJson(projectPath, runId, 'result.json')]);
  if (result === null) {
    return fail('REVIEW_NOT_POSSIBLE', `Run ${runId} has no readable result.json, so there is nothing to review.`);
  }
  const patch = await readProjectFile(projectPath, join(runFolder(runId), 'patch.diff'), MAX_PATCH_BYTES, runFolder(runId));
  return ok({
    runId,
    taskId: text(result['taskId']) ?? text(packet?.['taskId']),
    outcome: text(result['outcome']),
    ...packetFields(packet),
    patch: patchOf(patch),
    changed: changes(result),
    scopeViolations: violations(result),
    observedChecks: observed(result),
    baseRunId: text(member(result, 'baseRun')?.['id']),
  });
}
