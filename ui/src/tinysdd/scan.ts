import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

export type WatchEvent =
  | { readonly type: 'tasks-changed' }
  | { readonly type: 'usage-changed' }
  | { readonly type: 'phases-changed' }
  | { readonly type: 'launch-changed'; readonly launchId: string }
  | { readonly type: 'run-started'; readonly runId: string }
  | { readonly type: 'run-finished'; readonly runId: string };

/** A directory to watch with fs.watch, and which names in it are worth a rescan. */
export interface DirectorySpec {
  readonly path: string;
  readonly accepts: (name: string) => boolean;
}

export interface ScanResult {
  /** Relative path (with `/`) to `mtimeMs:size`. */
  readonly signatures: ReadonlyMap<string, string>;
  readonly directories: DirectorySpec[];
}

const RUNS = 'runs';
const LAUNCH_DIR = /^launch-[a-f0-9-]+$/;
const RUN_DIR = /^worker-[0-9A-Za-z-]+$/;
const RESULT = 'result.json';
const RUNTIME = 'runtime.json';
const LAUNCH_FILES = ['request.json', RESULT, 'stop.json'];

function notLock(name: string): boolean {
  return !name.endsWith('.lock');
}

async function statSignature(path: string): Promise<string | undefined> {
  try {
    const info = await stat(path);
    return info.isFile() ? `${String(info.mtimeMs)}:${String(info.size)}` : undefined;
  } catch {
    return undefined;
  }
}

async function listDirectory(path: string): Promise<{ name: string; directory: boolean }[]> {
  try {
    return (await readdir(path, { withFileTypes: true })).map((entry) => ({ name: entry.name, directory: entry.isDirectory() }));
  } catch {
    return [];
  }
}

async function addFiles(signatures: Map<string, string>, root: string, relative: string, names: readonly string[]): Promise<void> {
  const found = await Promise.all(names.map(async (name) => ({ name, signature: await statSignature(join(root, relative, name)) })));
  for (const { name, signature } of found) {
    if (signature !== undefined) {
      signatures.set(`${relative}/${name}`, signature);
    }
  }
}

async function scanRuns(root: string, signatures: Map<string, string>, directories: DirectorySpec[]): Promise<void> {
  const runs = join(root, RUNS);
  const entries = await listDirectory(runs);
  const jsonl = entries.filter((entry) => !entry.directory && entry.name.endsWith('.jsonl')).map((entry) => entry.name);
  await addFiles(signatures, root, RUNS, ['controller.json', ...jsonl]);
  for (const sub of ['decisions', 'slice-test-review']) {
    directories.push({ path: join(runs, sub), accepts: notLock });
    const files = (await listDirectory(join(runs, sub))).filter((entry) => !entry.directory && entry.name.endsWith('.jsonl'));
    await addFiles(signatures, root, `runs/${sub}`, files.map((entry) => entry.name));
  }
  // Only runs without a result are watched: a finished run never changes again.
  for (const entry of entries.filter((item) => item.directory && RUN_DIR.test(item.name))) {
    // runtime.json marks a run that has started: a launch learns its run from it.
    await addFiles(signatures, root, `runs/${entry.name}`, [RESULT, RUNTIME]);
    if (!signatures.has(`runs/${entry.name}/${RESULT}`)) {
      directories.push({ path: join(runs, entry.name), accepts: (name) => name === RESULT || name === RUNTIME });
    }
  }
}

async function scanLaunches(root: string, signatures: Map<string, string>, directories: DirectorySpec[]): Promise<void> {
  const launches = join(root, 'launches');
  for (const entry of (await listDirectory(launches)).filter((item) => item.directory && LAUNCH_DIR.test(item.name))) {
    await addFiles(signatures, root, `launches/${entry.name}`, LAUNCH_FILES);
    if (!signatures.has(`launches/${entry.name}/${RESULT}`)) {
      directories.push({ path: join(launches, entry.name), accepts: (name) => LAUNCH_FILES.includes(name) });
    }
  }
}

/** Stats every file the daemon cares about under `<project>/.tinysdd` and lists the directories that exist. */
export async function scanProject(projectPath: string): Promise<ScanResult> {
  const signatures = new Map<string, string>();
  const directories: DirectorySpec[] = [];
  const tinysdd = join(projectPath, '.tinysdd');
  if ((await listDirectory(projectPath)).some((entry) => entry.name === '.tinysdd' && entry.directory)) {
    directories.push({ path: tinysdd, accepts: (name) => name === RUNS || name === 'launches' });
    directories.push({ path: join(tinysdd, RUNS), accepts: notLock }, { path: join(tinysdd, 'launches'), accepts: notLock });
    await scanRuns(tinysdd, signatures, directories);
    await scanLaunches(tinysdd, signatures, directories);
  } else {
    directories.push({ path: projectPath, accepts: (name) => name === '.tinysdd' });
  }
  return { signatures, directories };
}

const LAUNCH_FILE = /^launches\/(launch-[^/]+)\/[^/]+\.json$/;
const RUN_RESULT = /^runs\/(worker-[^/]+)\/result\.json$/;
const RUN_RUNTIME = /^runs\/(worker-[^/]+)\/runtime\.json$/;

const FIXED_KEYS: Readonly<Record<string, WatchEvent>> = {
  'runs/controller.json': { type: 'tasks-changed' },
  'runs/phases.jsonl': { type: 'phases-changed' },
  'runs/usage.jsonl': { type: 'usage-changed' },
  'runs/feature-events.jsonl': { type: 'usage-changed' },
};

const PATTERNS: readonly { readonly pattern: RegExp; readonly event: (id: string) => WatchEvent }[] = [
  { pattern: LAUNCH_FILE, event: (launchId) => ({ type: 'launch-changed', launchId }) },
  { pattern: RUN_RESULT, event: (runId) => ({ type: 'run-finished', runId }) },
  { pattern: RUN_RUNTIME, event: (runId) => ({ type: 'run-started', runId }) },
];

export function classify(key: string): WatchEvent | undefined {
  const fixed = Object.hasOwn(FIXED_KEYS, key) ? FIXED_KEYS[key] : undefined;
  if (fixed !== undefined) {
    return fixed;
  }
  for (const { pattern, event } of PATTERNS) {
    const id = pattern.exec(key)?.[1];
    if (id !== undefined) {
      return event(id);
    }
  }
  // Other ledgers (decisions, slice-test review) move what a task needs next.
  return key.endsWith('.jsonl') ? { type: 'tasks-changed' } : undefined;
}

/** One event per kind and id, however many files changed. */
export function diffEvents(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): WatchEvent[] {
  const changed = new Set<string>();
  for (const [key, signature] of after) {
    if (before.get(key) !== signature) {
      changed.add(key);
    }
  }
  for (const key of before.keys()) {
    if (!after.has(key)) {
      changed.add(key);
    }
  }
  const events = new Map<string, WatchEvent>();
  for (const key of [...changed].sort()) {
    const event = classify(key);
    if (event !== undefined) {
      events.set(JSON.stringify(event), event);
    }
  }
  return [...events.values()];
}
