import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assertInternalPath, canonicalProjectRoot, tinyError } from './fs-utils.mjs';
import { workerRunner } from './runners/index.mjs';

export const EVENTS_DEFAULT_LIMIT = 500;
export const EVENTS_MAX_LIMIT = 2000;
// The same shape the controller accepts for a worker run id.
const RUN_ID_PATTERN = /^worker-[0-9A-Za-z-]+$/u;

async function readIfPresent(path, parse) {
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
  if (info.isSymbolicLink() || !info.isFile()) throw tinyError('INVALID_FILE', `expected a regular file: ${path}`);
  try {
    return parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

const parseJson = (text) => {
  try { return JSON.parse(text); } catch { return null; }
};

/**
 * Raw events of a retained stdout.jsonl, in file order. A trailing segment
 * without a newline is a line the worker may still be writing: it counts only
 * once it parses, and then it yields the same event it will yield when complete.
 */
function* rawEvents(text) {
  const lines = text.split(/\r?\n/u);
  for (const line of lines) {
    if (!line.trim()) continue;
    const event = parseJson(line);
    if (event && typeof event === 'object') yield event;
  }
}

/** Normalized events of one run, with 1-based indexes that stay stable while the file grows. */
export function normalizeRunEvents(runner, text, { outcome = null } = {}) {
  const events = [];
  for (const raw of rawEvents(text)) {
    for (const event of runner.normalizeEvent(raw)) events.push({ index: events.length + 1, ...event });
  }
  if (outcome !== null) events.push({ index: events.length + 1, time: null, kind: 'outcome', outcome });
  return events;
}

/**
 * Read-only: takes no lock, creates nothing and reads result.json before
 * stdout.jsonl, so a run seen as finished has all its output.
 */
export async function readWorkerEvents(project, runId, { after = 0, limit = EVENTS_DEFAULT_LIMIT } = {}) {
  if (typeof runId !== 'string' || !RUN_ID_PATTERN.test(runId)) {
    throw tinyError('INVALID_RUN_ID', 'run id must be a TinySDD worker run id such as worker-2026-01-01T00-00-00-000Z-0a1b2c3d');
  }
  const root = await canonicalProjectRoot(project);
  const directory = await assertInternalPath(root, ['.tinysdd', 'runs', runId], { allowMissing: true });
  let info = null;
  try {
    info = await lstat(directory);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (!info?.isDirectory()) throw tinyError('RUN_NOT_FOUND', `run not found: ${runId}`, { runId });
  const result = await readIfPresent(join(directory, 'result.json'), parseJson);
  const text = await readIfPresent(join(directory, 'stdout.jsonl'), (value) => value);
  if (text === null) throw tinyError('RUN_OUTPUT_MISSING', `run ${runId} has no retained stdout.jsonl`, { runId });
  const runtime = await readIfPresent(join(directory, 'runtime.json'), parseJson);
  // Runs from before the runner was recorded were Pi runs.
  const adapter = typeof runtime?.adapter === 'string' ? runtime.adapter : 'pi';
  const runner = workerRunner(adapter);
  if (!runner) throw tinyError('RUN_RUNNER_UNKNOWN', `run ${runId} was produced by an unregistered runner: ${adapter}`, { runId, runner: adapter });
  const finished = result !== null && typeof result === 'object';
  const outcome = finished && typeof result.outcome === 'string' ? result.outcome : null;
  const all = normalizeRunEvents(runner, text, { outcome });
  const page = all.filter((event) => event.index > after).slice(0, limit);
  const nextCursor = page.length > 0 ? page.at(-1).index : after;
  const hasMore = nextCursor < (all.at(-1)?.index ?? 0);
  return { runId, runner: runner.type, events: page, nextCursor, hasMore, complete: finished && !hasMore, outcome };
}
