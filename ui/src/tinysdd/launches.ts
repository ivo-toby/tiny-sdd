import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { describeError, errnoCode, isRecord } from '../result.js';
import { tinysddFail, tinysddOk, type TinysddResult } from './errors.js';
import { parseLaunch } from './parse-launch.js';
import type { Launch, LaunchState } from './types.js';

const LAUNCH_ID = /^launch-[a-f0-9-]{36}$/;

export function launchesDirectory(projectPath: string): string {
  return join(projectPath, '.tinysdd', 'launches');
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return undefined;
  }
}

function pidAlive(pid: unknown): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errnoCode(error) === 'EPERM';
  }
}

async function modifiedAt(path: string): Promise<string | null> {
  try {
    return (await stat(path)).mtime.toISOString();
  } catch {
    return null;
  }
}

interface LaunchFiles {
  readonly request: Record<string, unknown>;
  readonly result: unknown;
  readonly stop: unknown;
}

/** Same rules as `tinysdd worker status`, plus `starting` for a request that has no pid yet. */
function stateOf(files: LaunchFiles): LaunchState {
  if (files.result !== undefined) {
    return 'finished';
  }
  const pid = files.request['pid'];
  if (!pidAlive(pid)) {
    return pid === undefined && files.request['status'] === 'starting' ? 'starting' : 'interrupted';
  }
  return files.stop === undefined ? 'running' : 'stopping';
}

async function readOne(directory: string): Promise<Launch | undefined> {
  const request = await readJson(join(directory, 'request.json'));
  if (!isRecord(request)) {
    return undefined;
  }
  const files: LaunchFiles = {
    request,
    result: await readJson(join(directory, 'result.json')),
    stop: await readJson(join(directory, 'stop.json')),
  };
  const stopRequestedAt = isRecord(files.stop) && typeof files.stop['requestedAt'] === 'string' ? files.stop['requestedAt'] : null;
  const parsed = parseLaunch({
    request,
    result: files.result,
    state: stateOf(files),
    stopRequestedAt,
    finishedAt: files.result === undefined ? null : await modifiedAt(join(directory, 'result.json')),
  });
  return parsed.ok ? parsed.value : undefined;
}

/**
 * Reads `.tinysdd/launches/launch-<uuid>/` (request.json, result.json,
 * stop.json), because no CLI command lists launches. A directory without a
 * readable request.json is skipped: the launcher creates it before it writes
 * the request. Oldest launch first.
 */
export async function readLaunches(projectPath: string): Promise<TinysddResult<Launch[]>> {
  const root = launchesDirectory(projectPath);
  let names: string[];
  try {
    names = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory() && LAUNCH_ID.test(entry.name)).map((entry) => entry.name);
  } catch (error) {
    return errnoCode(error) === 'ENOENT' || errnoCode(error) === 'ENOTDIR'
      ? tinysddOk([])
      : tinysddFail('TINYSDD_READ_FAILED', `Cannot read ${root}: ${describeError(error)}`);
  }
  const launches = (await Promise.all(names.map((name) => readOne(join(root, name))))).filter((launch): launch is Launch => launch !== undefined);
  return tinysddOk(launches.sort((a, b) => a.startedAt.localeCompare(b.startedAt) !== 0 ? a.startedAt.localeCompare(b.startedAt) : a.id.localeCompare(b.id)));
}
