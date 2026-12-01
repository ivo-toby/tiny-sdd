import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { fail, isRecord, ok, type Result } from '../result.js';
import { startOfRun } from '../tinysdd/run-id.js';
import type { RunInfoData, RunLimits } from '../tinysdd/types.js';
import { readProjectFile } from './task-files.js';

const MAX_RUN_FILE_BYTES = 8_388_608;
const UNKNOWN = 'UNKNOWN';

type Json = Record<string, unknown>;

function runDirectory(runId: string): string {
  return join('.tinysdd', 'runs', runId);
}

async function isDirectory(projectPath: string, runId: string): Promise<boolean> {
  try {
    const info = await lstat(join(projectPath, runDirectory(runId)));
    return info.isDirectory();
  } catch {
    return false;
  }
}

/** The file as JSON, null when it is absent, unreadable or not an object; a failure only for a file too big to read whole. */
async function readJson(projectPath: string, runId: string, name: string): Promise<Result<Json | null>> {
  const read = await readProjectFile(projectPath, join(runDirectory(runId), name), MAX_RUN_FILE_BYTES, runDirectory(runId));
  if (!read.ok) {
    return ok(null);
  }
  if (read.value.truncated) {
    return fail('TINYSDD_READ_FAILED', `${name} of run ${runId} is larger than ${String(MAX_RUN_FILE_BYTES)} bytes.`);
  }
  try {
    const parsed: unknown = JSON.parse(read.value.text);
    return ok(isRecord(parsed) ? parsed : null);
  } catch {
    return ok(null);
  }
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' && value !== UNKNOWN ? value : null;
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function member(source: Json | null, key: string): Json | null {
  const value = source?.[key];
  return isRecord(value) ? value : null;
}

function workerOf(...sources: (Json | null)[]): string | null {
  for (const source of sources) {
    const name = text(member(source, 'workerSelection')?.['workerName']);
    if (name !== null) {
      return name;
    }
  }
  return null;
}

interface RunFiles {
  readonly runtime: Json | null;
  readonly result: Json | null;
  readonly packet: Json | null;
}

async function readRunFiles(projectPath: string, runId: string): Promise<Result<RunFiles>> {
  const runtime = await readJson(projectPath, runId, 'runtime.json');
  const result = await readJson(projectPath, runId, 'result.json');
  const packet = await readJson(projectPath, runId, 'packet.json');
  for (const read of [runtime, result, packet]) {
    if (!read.ok) {
      return read;
    }
  }
  return ok({ runtime: runtime.ok ? runtime.value : null, result: result.ok ? result.value : null, packet: packet.ok ? packet.value : null });
}

function limitsOf(runtime: Json | null): RunLimits {
  const limits = member(runtime, 'limits');
  return { maxToolCalls: count(limits?.['maxToolCalls']), maxCheckRuns: count(limits?.['maxCheckRuns']), timeoutMs: count(limits?.['timeoutMs']) };
}

function identityOf({ runtime, result }: RunFiles): Pick<RunInfoData, 'runner' | 'provider' | 'model' | 'worker'> {
  const resultModel = member(result, 'model');
  return {
    runner: runtime === null ? null : (text(runtime['adapter']) ?? 'pi'),
    provider: text(runtime?.['provider']) ?? text(resultModel?.['provider']),
    model: text(runtime?.['model']) ?? text(resultModel?.['id']),
    worker: workerOf(runtime, result),
  };
}

function infoOf(runId: string, files: RunFiles): RunInfoData {
  const { runtime, result, packet } = files;
  return {
    runId,
    taskId: text(result?.['taskId']) ?? text(packet?.['taskId']),
    startedAt: startOfRun(runId),
    ...identityOf(files),
    limits: limitsOf(runtime),
    outcome: text(result?.['outcome']),
    durationMs: count(member(member(result, 'observed'), 'processTermination')?.['elapsedMs']),
  };
}

/**
 * What `.tinysdd/runs/<run>/` retains: runtime.json (written before the worker
 * starts), packet.json and, once the run is over, result.json. Read-only; a
 * value none of them holds is null.
 */
export async function readRunInfo(projectPath: string, runId: string): Promise<Result<RunInfoData>> {
  if (!(await isDirectory(projectPath, runId))) {
    return fail('RUN_NOT_FOUND', `No run ${runId} in this project.`);
  }
  const files = await readRunFiles(projectPath, runId);
  return files.ok ? ok(infoOf(runId, files.value)) : files;
}
