import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { describeError, errnoCode, fail, isRecord, ok, type Result } from '../result.js';
import { parseLaunch } from './parse-launch.js';
import { startOfRun } from './run-id.js';
import type { Launch, LaunchState } from './types.js';

const LAUNCH_ID = /^launch-[a-f0-9-]{36}$/;
const RUN_ID = /^worker-[0-9A-Za-z-]+$/;
const WORKING: readonly LaunchState[] = ['starting', 'running', 'stopping'];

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

async function taskOfRun(projectPath: string, runId: string): Promise<unknown> {
  const packet = await readJson(join(projectPath, '.tinysdd', 'runs', runId, 'packet.json'));
  return isRecord(packet) ? packet['taskId'] : undefined;
}

async function runNames(projectPath: string): Promise<string[]> {
  try {
    const entries = await readdir(join(projectPath, '.tinysdd', 'runs'), { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory() && RUN_ID.test(entry.name)).map((entry) => entry.name).sort();
  } catch {
    return [];
  }
}

/**
 * A launch records its run only in result.json, so a launch that is still working
 * has no run id. The run is the first run folder of the same task that began after
 * the launch was requested (and before the task's next launch), which the launcher
 * has stamped with that task's id in packet.json. This is a match, not a record.
 */
async function withDiscoveredRuns(projectPath: string, launches: readonly Launch[]): Promise<Launch[]> {
  const working = launches.filter((launch) => launch.runId === null && WORKING.includes(launch.state));
  if (working.length === 0) {
    return [...launches];
  }
  const names = await runNames(projectPath);
  const found = new Map<string, string>();
  for (const launch of working) {
    const next = launches.filter((other) => other.task === launch.task && other.startedAt > launch.startedAt).map((other) => other.startedAt).sort()[0];
    for (const name of names) {
      const began = startOfRun(name);
      if (began !== null && began >= launch.startedAt && (next === undefined || began < next) && (await taskOfRun(projectPath, name)) === launch.task) {
        found.set(launch.id, name);
        break;
      }
    }
  }
  return launches.map((launch) => {
    const runId = found.get(launch.id);
    return runId === undefined ? launch : { ...launch, runId };
  });
}

/**
 * Reads `.tinysdd/launches/launch-<uuid>/` (request.json, result.json,
 * stop.json), because no CLI command lists launches. A directory without a
 * readable request.json is skipped: the launcher creates it before it writes
 * the request. Oldest launch first.
 */
export async function readLaunches(projectPath: string): Promise<Result<Launch[]>> {
  const root = launchesDirectory(projectPath);
  let names: string[];
  try {
    names = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory() && LAUNCH_ID.test(entry.name)).map((entry) => entry.name);
  } catch (error) {
    return errnoCode(error) === 'ENOENT' || errnoCode(error) === 'ENOTDIR'
      ? ok([])
      : fail('TINYSDD_READ_FAILED', `Cannot read ${root}: ${describeError(error)}`);
  }
  const read = (await Promise.all(names.map((name) => readOne(join(root, name))))).filter((launch): launch is Launch => launch !== undefined);
  const launches = await withDiscoveredRuns(projectPath, read);
  return ok(launches.sort((a, b) => a.startedAt.localeCompare(b.startedAt) !== 0 ? a.startedAt.localeCompare(b.startedAt) : a.id.localeCompare(b.id)));
}
