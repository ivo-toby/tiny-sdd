// Records the fixtures that come from the real CLI: `npm run build && npm run record-fixtures` rewrites them in
// src/tinysdd/fixtures. The output is deterministic: ids, times, durations and absolute paths are normalised, so a
// second run changes nothing and contract-fixtures.test.ts can compare a fresh recording with the committed files.
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRecord } from '../result.js';
import { isolateMachine, makeEmptyProject } from './contract-rig.js';
import { makeTaskProject, RUN_FAILING, RUN_PASSING, TASK } from './contract-run.js';
import { runTinysddProcess } from './process.js';
import { FIXTURE_LAUNCH_ID, FIXTURE_PROJECT, REAL_CLI } from './stub-binary.js';

/** Where the committed fixtures live, found from the compiled file (dist/tinysdd) back to src/tinysdd/fixtures. */
export const FIXTURE_DIRECTORY = fileURLToPath(new URL('../../src/tinysdd/fixtures/', import.meta.url));
const PROJECT_PLACEHOLDER = '/projects/demo';
const TIME = '2026-12-01T10:00:00.000Z';
const VERIFY_ID = 'verify-2026-12-01T10-20-00-000Z-0a0a0a0a';
const FIXED_PID = 4242;
const FIXED_DIGEST = '11dcb3c52d08916005544a6a40bba7540a1aa5114cb7caebcf4d7142eee4ceb9';
const FIXED_DURATION_MS = 900;
const CLI_TIMEOUT_MS = 120_000;
const RUNNER_UNAVAILABLE = 'CHECK_RUNNER_UNAVAILABLE';

export type Recording = ReadonlyMap<string, string>;

function normaliseText(text: string, roots: readonly string[]): string {
  let result = text;
  for (const root of roots) {
    result = result.replaceAll(root, PROJECT_PLACEHOLDER);
  }
  return result
    .replaceAll(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/gu, TIME)
    .replaceAll(/verify-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-[0-9a-f]+/gu, VERIFY_ID);
}

function normalise(value: unknown, roots: readonly string[], key = ''): unknown {
  if (typeof value === 'string') {
    // The approval digest covers the time of the approval, so it differs on every recording.
    return key === 'approvalDigest' ? FIXED_DIGEST : normaliseText(value, roots);
  }
  if (typeof value === 'number') {
    return { pid: FIXED_PID, durationMs: FIXED_DURATION_MS }[key] ?? value;
  }
  if (Array.isArray(value)) {
    return value.map((item): unknown => normalise(item, roots, key));
  }
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, normalise(item, roots, name)]));
  }
  return value;
}

/** One command of the real CLI, as the envelope it printed (a refusal included), normalised. */
async function record(repo: string, args: readonly string[]): Promise<string> {
  const ran = await runTinysddProcess(REAL_CLI, ['--json', '--project', repo, ...args], CLI_TIMEOUT_MS);
  if (!ran.ok) {
    throw new Error(ran.error.message);
  }
  const roots = [...new Set([repo, realpathSync(repo)])];
  return `${JSON.stringify(normalise(JSON.parse(ran.value.stdout.trim()), roots))}\n`;
}

function isRunnerMissing(text: string): boolean {
  return text.includes(RUNNER_UNAVAILABLE);
}

async function recordVerifications(recording: Map<string, string>): Promise<void> {
  const repo = makeTaskProject();
  const passed = await record(repo, ['task', 'verify', `--id=${TASK}`, `--run=${RUN_PASSING}`]);
  if (isRunnerMissing(passed)) {
    return;
  }
  recording.set('verify-passed.json', passed);
  recording.set('verify-failed.json', await record(repo, ['task', 'verify', `--id=${TASK}`, `--run=${RUN_FAILING}`]));
}

/** Runs the real CLI in small projects and returns each recorded fixture by file name. */
export async function recordAll(): Promise<Recording> {
  isolateMachine();
  const recording = new Map<string, string>();
  const empty = makeEmptyProject();
  recording.set('change-help.json', await record(empty, ['change', '--help']));
  recording.set('change-list-empty.json', await record(empty, ['change', 'list']));
  recording.set('worker-help-new.json', await record(empty, ['worker', '--help']));
  recording.set('worker-set-help-new.json', await record(empty, ['worker', 'set', '--help']));
  cpSync(join(FIXTURE_PROJECT, 'launches'), join(empty, '.tinysdd', 'launches'), { recursive: true });
  recording.set('worker-status-finished.json', await record(empty, ['worker', 'status', `--id=${FIXTURE_LAUNCH_ID}`]));
  recording.set('worker-stop.json', await record(empty, ['worker', 'stop', `--id=${FIXTURE_LAUNCH_ID}`]));
  let approved = '';
  const repo = makeTaskProject((envelope) => {
    approved = `${JSON.stringify(normalise(envelope, []))}\n`;
  });
  recording.set('task-approve.json', normaliseText(approved, [repo, realpathSync(repo)]));
  await recordVerifications(recording);
  return recording;
}

/** Writes a recording over the committed fixtures. A fixture the machine cannot record (no check runner) stays as it is. */
export function writeRecording(recording: Recording, directory = FIXTURE_DIRECTORY): void {
  mkdirSync(directory, { recursive: true });
  for (const [name, text] of recording) {
    writeFileSync(join(directory, name), text);
  }
}

export function committed(name: string): string | undefined {
  const path = join(FIXTURE_DIRECTORY, name);
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const recording = await recordAll();
  writeRecording(recording);
  process.stdout.write(`recorded ${String(recording.size)} fixtures into ${FIXTURE_DIRECTORY}\n`);
}
