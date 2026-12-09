import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { describeError, fail, ok, type Result } from '../result.js';

/** Path to hash (project-relative), or the marker of a file that is gone. */
export type Fingerprint = ReadonlyMap<string, string>;

const GIT_TIMEOUT_MS = 30_000;
const MAX_BUFFER = 67_108_864;
const GONE = 'gone';
const NOT_A_FILE = 'not-a-file';
/** At most this many changed files are hashed; more than that is itself reported as a change. */
const MAX_FILES = 5000;
/** The daemon writes this itself after each model turn (`usage record`, #273): a project that does not ignore `.tinysdd/runs/` must not see it as the writer's doing. */
const OWN_LEDGER = '.tinysdd/runs/usage.jsonl';

function listFiles(projectPath: string): Promise<Result<string[]>> {
  return new Promise((resolve) => {
    execFile('git', ['-c', 'core.quotepath=off', 'ls-files', '-z', '--modified', '--deleted', '--others', '--exclude-standard'], { cwd: projectPath, timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_BUFFER, encoding: 'utf8' }, (error, stdout) => {
      if (error !== null) {
        resolve(fail('FEATURE_GUARD_UNAVAILABLE', `Cannot ask git which files changed in ${projectPath}: ${describeError(error)}. The writer is only started when the daemon can see what it changes.`));
        return;
      }
      resolve(ok([...new Set(stdout.split('\0').filter((name) => name !== ''))]));
    });
  });
}

function hashFile(path: string): Promise<string> {
  return new Promise((resolve) => {
    const hash = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', () => {
      resolve(GONE);
    });
    stream.on('end', () => {
      resolve(hash.digest('hex'));
    });
  });
}

async function markOf(projectPath: string, name: string): Promise<string> {
  try {
    const info = await lstat(join(projectPath, name));
    if (info.isSymbolicLink()) {
      return `link:${info.mtimeMs.toString()}`;
    }
    return info.isFile() ? await hashFile(join(projectPath, name)) : NOT_A_FILE;
  } catch {
    return GONE;
  }
}

function inside(name: string, allowed: readonly string[]): boolean {
  return allowed.some((prefix) => name === prefix.replace(/\/$/u, '') || name.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`));
}

/**
 * What git sees as changed (modified, deleted or untracked and not ignored) outside `allowed`, with a hash of each file. The folders in
 * `allowed` are project-relative prefixes. Ignored files (`.gitignore`) are not seen; that is a stated limit of the check.
 */
export async function fingerprintOutside(projectPath: string, allowed: readonly string[]): Promise<Result<Fingerprint>> {
  const listed = await listFiles(projectPath);
  if (!listed.ok) {
    return listed;
  }
  const names = listed.value.filter((name) => !inside(name, allowed) && !name.startsWith(OWN_LEDGER)).sort();
  const marks = new Map<string, string>();
  for (const name of names.slice(0, MAX_FILES)) {
    marks.set(name, await markOf(projectPath, name));
  }
  if (names.length > MAX_FILES) {
    marks.set(`(${String(names.length - MAX_FILES)} more files)`, String(names.length));
  }
  return ok(marks);
}

/** The paths whose state differs between the two fingerprints: changed, added, or no longer listed. Sorted. */
export function outsideChanges(before: Fingerprint, after: Fingerprint): string[] {
  const paths = new Set([...before.keys(), ...after.keys()]);
  return [...paths].filter((path) => before.get(path) !== after.get(path)).sort();
}
