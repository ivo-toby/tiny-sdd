import { readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { isRecord } from './result.js';
import type { PidInfo } from './pidfile.js';

const HEALTH_TIMEOUT_MS = 2000;
const WILDCARD_TO_LOOPBACK: Readonly<Record<string, string>> = { '0.0.0.0': '127.0.0.1', '::': '::1' };

export function connectHost(host: string): string {
  const reachable = WILDCARD_TO_LOOPBACK[host] ?? host;
  return reachable.includes(':') ? `[${reachable}]` : reachable;
}

/** The pid `/health` reports: a number, `'absent'` when the answer has none, `undefined` when nothing answered. */
async function healthPid(info: PidInfo): Promise<number | 'absent' | undefined> {
  try {
    const response = await fetch(`http://${connectHost(info.host)}:${String(info.port)}/health`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    const body: unknown = await response.json();
    return isRecord(body) && typeof body['pid'] === 'number' ? body['pid'] : 'absent';
  } catch {
    return undefined;
  }
}

function realOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Linux only: does the process run `entryFile`? A relative argument is resolved against the process's own cwd. */
export function runsEntryFile(pid: number, entryFile: string): boolean {
  try {
    const args = readFileSync(`/proc/${String(pid)}/cmdline`, 'utf8').split('\0');
    const cwd = readlinkSync(`/proc/${String(pid)}/cwd`);
    const wanted = realOrSelf(entryFile);
    return args.some((arg) => arg !== '' && realOrSelf(isAbsolute(arg) ? arg : resolve(cwd, arg)) === wanted);
  } catch {
    return false;
  }
}

/**
 * True only when the recorded pid is this daemon: /health on the recorded
 * address names the same pid, or, when nothing answers, /proc says the process
 * runs the daemon entry file.
 */
export async function isRecordedDaemon(info: PidInfo, entryFile: string): Promise<boolean> {
  const reported = await healthPid(info);
  if (typeof reported === 'number') {
    return reported === info.pid;
  }
  return runsEntryFile(info.pid, entryFile);
}
