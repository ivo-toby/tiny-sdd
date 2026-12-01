import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { isSafeName } from '../conversations/index-store.js';
import { writeFileAtomic } from '../projects/registry.js';
import { describeError, errnoCode, fail, isRecord, ok, type Result } from '../result.js';
import { isSeverity, type Finding, type Severity, type SeverityCounts, type Verdict } from './findings.js';

/**
 * Where a task's loop is. The first five are steps the daemon works on, the rest end the loop.
 * - `reviewing`: the reviewer works on the newest round (or its answer is being judged);
 * - `verifying`: a clean review's run goes through `task verify`, the checks run by the CLI and not by the worker;
 * - `recording`: the revision verdict goes to the CLI;
 * - `starting`: the next run is being started;
 * - `awaiting_run`: the revision run works;
 * - `applying` and `accepting`: auto-accept applies the run, then records `accepted`.
 * Ended: `clean` (the operator decides), `accepted` (by the loop), `limit`, `failed`, `stopped`, and `reviewed` (a review by hand).
 */
export const LOOP_STATES = ['reviewing', 'verifying', 'recording', 'starting', 'awaiting_run', 'applying', 'accepting', 'clean', 'accepted', 'limit', 'failed', 'stopped', 'reviewed'] as const;
export type LoopState = (typeof LOOP_STATES)[number];

const ACTIVE_STATES: readonly LoopState[] = ['reviewing', 'verifying', 'recording', 'starting', 'awaiting_run', 'applying', 'accepting'];

export function isActiveState(state: LoopState): boolean {
  return ACTIVE_STATES.includes(state);
}

export type RoundState = 'reviewing' | 'done' | 'failed' | 'stopped';
export type Recorded = 'none' | 'pending' | 'done';

export interface Reason {
  readonly code: string;
  readonly message: string;
}

export interface StoredRound {
  readonly n: number;
  readonly runId: string;
  readonly state: RoundState;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  /** The model that reviewed, as `provider/model`. */
  readonly reviewer: string;
  /** How often the reviewer was started for this round; a restart starts it again. */
  readonly attempts: number;
  readonly verdict: Verdict | null;
  readonly summary: string | null;
  readonly findings: readonly Finding[];
  readonly counts: SeverityCounts | null;
  readonly reportPath: string | null;
  /** Whether the revision verdict with this report was handed to the CLI. */
  readonly recorded: Recorded;
  readonly failure: Reason | null;
}

/** What the independent verification of the clean run said: `not_run` when it could not run at all. */
export interface StoredVerification {
  readonly status: 'passed' | 'failed' | 'not_run';
  readonly runId: string;
  readonly at: string;
  readonly checks: readonly { readonly id: string; readonly outcome: string }[];
  /** Why it did not run, or what auto-accept did not do because of it. */
  readonly note: string | null;
}

export interface StoredLoop {
  readonly schemaVersion: 1;
  readonly projectId: string;
  readonly taskId: string;
  /** `loop` runs by itself; `manual` is a review the operator asked for and ends after one round. */
  readonly mode: 'loop' | 'manual';
  readonly state: LoopState;
  readonly threshold: Severity;
  readonly maxRounds: number;
  /** The `--by` label of what the loop records. Empty for a manual review. */
  readonly label: string;
  /** The worker of the run under review; the next run uses the same one. */
  readonly worker: string | null;
  /** The run of the newest round. */
  readonly runId: string;
  /** The launch the loop waits for. */
  readonly launchId: string | null;
  /** `reviewedAt` of the task's review when the loop last looked: a different value means someone else reviewed. */
  readonly lastSeenReviewAt: string | null;
  /** When the current recording or starting step began; a launch after it belongs to this step. */
  readonly intentAt: string | null;
  readonly rounds: readonly StoredRound[];
  /** Why the loop ended, or why it is held; null while it runs fine or ended clean. */
  readonly reason: Reason | null;
  /** Whether auto-accept was on when the loop began. */
  readonly autoAcceptRequested: boolean;
  /** What auto-accept did or why it did not apply. */
  readonly autoAccept: { readonly applied: boolean; readonly note: string } | null;
  /** The verification of the run the loop ended clean on; absent in loops stored before it existed. */
  readonly verification?: StoredVerification | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const SCHEMA_VERSION = 1;
const PRIVATE_DIR_MODE = 0o700;
const NAME_BYTES = 12;
const LOOPS_FOLDER = 'loops';
const ARMED_FILE = 'armed.json';

export function reviewsFolder(dataDir: string, projectId: string): string {
  return join(dataDir, 'reviews', projectId);
}

/** A task id can be any word, so its file is named by a digest of it. */
function loopFile(dataDir: string, projectId: string, taskId: string): string {
  return join(reviewsFolder(dataDir, projectId), LOOPS_FOLDER, `${createHash('sha256').update(taskId).digest('hex').slice(0, NAME_BYTES * 2)}.json`);
}

export function sessionFileFor(dataDir: string, projectId: string, taskId: string, round: number): string {
  const name = createHash('sha256').update(taskId).digest('hex').slice(0, NAME_BYTES);
  return join(reviewsFolder(dataDir, projectId), 'sessions', `${name}-round-${String(round)}.jsonl`);
}

function isRound(value: unknown): value is StoredRound {
  return isRecord(value) && typeof value['n'] === 'number' && typeof value['runId'] === 'string' && typeof value['state'] === 'string' && Array.isArray(value['findings']) && typeof value['reviewer'] === 'string';
}

function isLoop(value: unknown): value is StoredLoop {
  if (!isRecord(value) || value['schemaVersion'] !== SCHEMA_VERSION) {
    return false;
  }
  const state = value['state'];
  const known = LOOP_STATES.some((candidate) => candidate === state);
  return known && typeof value['projectId'] === 'string' && typeof value['taskId'] === 'string' && typeof value['runId'] === 'string' && isSeverity(value['threshold']) && Array.isArray(value['rounds']) && value['rounds'].every(isRound);
}

/** Every loop of the project; a file that cannot be read is reported and skipped, never deleted. */
export function loadLoops(dataDir: string, projectId: string): Result<{ readonly loops: StoredLoop[]; readonly skipped: string[] }> {
  if (!isSafeName(projectId)) {
    return fail('PROJECT_NOT_FOUND', 'This project id cannot hold review loops.');
  }
  const folder = join(reviewsFolder(dataDir, projectId), LOOPS_FOLDER);
  let names: string[];
  try {
    names = readdirSync(folder).filter((name) => name.endsWith('.json'));
  } catch (error) {
    return errnoCode(error) === 'ENOENT' ? ok({ loops: [], skipped: [] }) : fail('REVIEW_IO', `Cannot read ${folder}: ${describeError(error)}`);
  }
  const loops: StoredLoop[] = [];
  const skipped: string[] = [];
  for (const name of names) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(join(folder, name), 'utf8'));
      if (isLoop(parsed)) {
        loops.push(parsed);
      } else {
        skipped.push(name);
      }
    } catch {
      skipped.push(name);
    }
  }
  return ok({ loops, skipped });
}

export function saveLoop(dataDir: string, loop: StoredLoop): Result<void> {
  const file = loopFile(dataDir, loop.projectId, loop.taskId);
  try {
    mkdirSync(join(reviewsFolder(dataDir, loop.projectId), LOOPS_FOLDER), { recursive: true, mode: PRIVATE_DIR_MODE });
    writeFileAtomic(file, `${JSON.stringify(loop, null, 2)}\n`);
    return ok(undefined);
  } catch (error) {
    return fail('REVIEW_IO', `Cannot write ${file}: ${describeError(error)}`);
  }
}

export function removeLoop(dataDir: string, projectId: string, taskId: string): void {
  rmSync(loopFile(dataDir, projectId, taskId), { force: true });
}

/** Since when the project's loop has been on: runs that began earlier are not reviewed. */
export function readArmedAt(dataDir: string, projectId: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(reviewsFolder(dataDir, projectId), ARMED_FILE), 'utf8'));
    return isRecord(parsed) && typeof parsed['armedAt'] === 'string' ? parsed['armedAt'] : undefined;
  } catch {
    return undefined;
  }
}

export function writeArmedAt(dataDir: string, projectId: string, armedAt: string): Result<void> {
  try {
    mkdirSync(reviewsFolder(dataDir, projectId), { recursive: true, mode: PRIVATE_DIR_MODE });
    writeFileAtomic(join(reviewsFolder(dataDir, projectId), ARMED_FILE), `${JSON.stringify({ armedAt })}\n`);
    return ok(undefined);
  } catch (error) {
    return fail('REVIEW_IO', `Cannot write the loop's start time: ${describeError(error)}`);
  }
}

export function clearArmedAt(dataDir: string, projectId: string): void {
  rmSync(join(reviewsFolder(dataDir, projectId), ARMED_FILE), { force: true });
}

