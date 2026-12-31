import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { describeError, fail, isRecord, ok, type Result } from '../result.js';

export type Json = Record<string, unknown>;

/** A run folder that was checked to be a real directory directly under the project's `.tinysdd/runs/`. */
export interface RunDir {
  readonly id: string;
  /** The folder's real path; every read stays inside it. */
  readonly real: string;
}

export interface RunBytes {
  readonly bytes: Buffer;
  /** The file's size on disk when the read was cut at the limit; else the number of bytes read. */
  readonly size: number;
  readonly truncated: boolean;
}

function inside(root: string, target: string): boolean {
  const path = relative(root, target);
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

async function real(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch {
    return undefined;
  }
}

const NO_RUN = (runId: string): Result<never> => fail('RUN_NOT_FOUND', `No run ${runId} in this project.`);

/**
 * Opens a run folder. The folder must be a real directory (not a symlink) whose real path lies
 * under the real `.tinysdd/runs/` of the project, which itself must lie inside the project.
 * The caller validates the run id's shape first.
 */
export async function openRunDir(projectPath: string, runId: string): Promise<Result<RunDir>> {
  const root = await real(projectPath);
  const runs = root === undefined ? undefined : await real(join(root, '.tinysdd', 'runs'));
  if (root === undefined || runs === undefined || !inside(root, runs)) {
    return NO_RUN(runId);
  }
  const directory = join(runs, runId);
  try {
    if (!(await lstat(directory)).isDirectory()) {
      return NO_RUN(runId);
    }
  } catch {
    return NO_RUN(runId);
  }
  const resolved = await real(directory);
  return resolved !== undefined && inside(runs, resolved) ? ok({ id: runId, real: resolved }) : NO_RUN(runId);
}

/** A relative name made only of ordinary segments: no `..`, no empty or NUL part, not absolute. */
export function isPlainRelative(name: string): boolean {
  return name !== '' && !name.includes('\0') && !name.startsWith('/') && name.split('/').every((part) => part !== '' && part !== '..' && part !== '.');
}

async function readHead(path: string, limit: number): Promise<Result<RunBytes>> {
  try {
    const handle = await open(path, 'r');
    try {
      const info = await handle.stat();
      if (!info.isFile()) {
        return fail('FILE_OUTSIDE_PROJECT', 'Not a regular file.');
      }
      const buffer = Buffer.alloc(Math.min(info.size, limit) + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const truncated = bytesRead > limit;
      return ok({ bytes: buffer.subarray(0, Math.min(bytesRead, limit)), size: truncated ? info.size : bytesRead, truncated });
    } finally {
      await handle.close();
    }
  } catch (error) {
    return fail('FILE_NOT_FOUND', `The file cannot be read: ${describeError(error)}`);
  }
}

/** Reads at most `limit` bytes of a file inside the run folder, after resolving symlinks and checking the result stays inside. */
export async function readRunBytes(dir: RunDir, name: string, limit: number): Promise<Result<RunBytes>> {
  if (!isPlainRelative(name)) {
    return fail('FILE_OUTSIDE_PROJECT', `${name} is not a file inside the run.`);
  }
  const target = await real(join(dir.real, name));
  if (target === undefined) {
    return fail('FILE_NOT_FOUND', `${name} does not exist in run ${dir.id}.`);
  }
  return inside(dir.real, target) ? readHead(target, limit) : fail('FILE_OUTSIDE_PROJECT', `${name} is not a file inside the run.`);
}

const MAX_JSON_BYTES = 67_108_864;

/** A JSON object file of the run; null when absent, unreadable, too big or not an object. */
export async function readRunJson(dir: RunDir, name: string): Promise<Json | null> {
  const read = await readRunBytes(dir, name, MAX_JSON_BYTES);
  if (!read.ok || read.value.truncated) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(read.value.bytes.toString('utf8'));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

