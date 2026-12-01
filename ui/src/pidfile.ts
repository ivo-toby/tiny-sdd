import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { describeError, errnoCode, fail, isRecord, ok, type Result } from './result.js';

export interface PidInfo {
  readonly pid: number;
  readonly host: string;
  readonly port: number;
  readonly startedAt: string;
  readonly version: string;
  readonly tinysdd: { readonly version: string; readonly path: string };
}

export type PidState =
  | { readonly state: 'absent' }
  | { readonly state: 'running'; readonly info: PidInfo }
  | { readonly state: 'stale' };

const PRIVATE_FILE_MODE = 0o600;
const PRIVATE_DIR_MODE = 0o700;
const MAX_ACQUIRE_ATTEMPTS = 3;

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return errnoCode(error) === 'EPERM';
  }
}

function parsePidInfo(value: unknown): PidInfo | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { pid, host, port, startedAt, version, tinysdd } = value;
  if (
    typeof pid !== 'number' ||
    typeof host !== 'string' ||
    typeof port !== 'number' ||
    typeof startedAt !== 'string' ||
    typeof version !== 'string' ||
    !isRecord(tinysdd) ||
    typeof tinysdd['version'] !== 'string' ||
    typeof tinysdd['path'] !== 'string'
  ) {
    return undefined;
  }
  return { pid, host, port, startedAt, version, tinysdd: { version: tinysdd['version'], path: tinysdd['path'] } };
}

function readInfo(file: string): Result<PidInfo | undefined | 'absent'> {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    return errnoCode(error) === 'ENOENT'
      ? ok('absent')
      : fail('PIDFILE_IO', `Cannot read pid file ${file}: ${describeError(error)}`);
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return ok(parsePidInfo(parsed));
  } catch {
    return ok(undefined);
  }
}

export function inspectPidFile(file: string): Result<PidState> {
  const read = readInfo(file);
  if (!read.ok) {
    return read;
  }
  if (read.value === 'absent') {
    return ok({ state: 'absent' });
  }
  if (read.value === undefined || !isProcessAlive(read.value.pid)) {
    return ok({ state: 'stale' });
  }
  return ok({ state: 'running', info: read.value });
}

function alreadyRunning(info: PidInfo): Result<never> {
  return fail('ALREADY_RUNNING', `tiny-sdd-ui is already running (pid ${String(info.pid)}, http://${info.host}:${String(info.port)}).`);
}

function removeIfPresent(file: string): Result<void> {
  try {
    unlinkSync(file);
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') {
      return fail('PIDFILE_IO', `Cannot remove ${file}: ${describeError(error)}`);
    }
  }
  return ok(undefined);
}

/**
 * The content is written to a temporary file first and hard-linked into place:
 * the link fails when the pid file exists, so two starts cannot both win and a
 * reader never sees a half-written file.
 */
export function acquirePidFile(file: string, info: PidInfo): Result<void> {
  const temporary = `${file}.${String(info.pid)}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true, mode: PRIVATE_DIR_MODE });
    writeFileSync(temporary, `${JSON.stringify(info)}\n`, { mode: PRIVATE_FILE_MODE });
    return linkWithRetry(file, temporary);
  } catch (error) {
    return fail('PIDFILE_IO', `Cannot write pid file ${file}: ${describeError(error)}`);
  } finally {
    // A leftover temporary file is harmless, so its removal result is not reported.
    void removeIfPresent(temporary);
  }
}

function linkWithRetry(file: string, temporary: string): Result<void> {
  for (let attempt = 0; attempt < MAX_ACQUIRE_ATTEMPTS; attempt += 1) {
    try {
      linkSync(temporary, file);
      return ok(undefined);
    } catch (error) {
      if (errnoCode(error) !== 'EEXIST') {
        throw error;
      }
    }
    const state = inspectPidFile(file);
    if (!state.ok) {
      return state;
    }
    if (state.value.state === 'running') {
      return alreadyRunning(state.value.info);
    }
    const removed = removeIfPresent(file);
    if (!removed.ok) {
      return removed;
    }
  }
  return fail('PIDFILE_IO', `Cannot take over pid file ${file}.`);
}

/** Removes the file only when this process owns it. */
export function releasePidFile(file: string, ownerPid: number): void {
  const read = readInfo(file);
  if (read.ok && read.value !== 'absent' && read.value?.pid === ownerPid) {
    void removeIfPresent(file);
  }
}

export function removeStalePidFile(file: string): Result<void> {
  return removeIfPresent(file);
}
