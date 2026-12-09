import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { isSafeName } from '../conversations/index-store.js';
import { writeFileAtomic } from '../projects/registry.js';
import { describeError, errnoCode, fail, isRecord, ok, type Result } from '../result.js';
import { featuresFolder, type Reason } from './store.js';
import type { StoredUsage } from './usage.js';

/**
 * Where an interview is. `turn`: a model turn is wanted or runs. `question`: a question waits for the operator. `failed`: the step named in
 * `failedAt` failed and waits for *Try again*. `finishing`: it ended; the daemon makes the feature and starts the brief. `created`: done.
 */
export const INTERVIEW_PHASES = ['turn', 'question', 'failed', 'finishing', 'created'] as const;
export type InterviewPhaseName = (typeof INTERVIEW_PHASES)[number];

export interface StoredAnswer {
  readonly kind: 'option' | 'text' | 'delegated';
  readonly text: string;
  readonly at: string;
}

export interface StoredQuestion {
  readonly n: number;
  readonly text: string;
  readonly options: readonly string[];
  readonly structured: boolean;
  readonly estimate: number | null;
  readonly answer: StoredAnswer | null;
  readonly askedAt: string;
}

export interface StoredEnd {
  readonly reason: 'done' | 'enough' | 'maximum';
  readonly title: string | null;
  readonly id: string | null;
  readonly summary: string | null;
  readonly open: readonly string[];
}

export interface StoredInterview {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly projectId: string;
  readonly sentence: string;
  readonly phase: InterviewPhaseName;
  readonly questions: readonly StoredQuestion[];
  readonly end: StoredEnd | null;
  /** How often the model was started for the turn that is wanted now; a restart starts it again, at most twice. */
  readonly attempts: number;
  /** Counts every change of an earlier answer, so a turn that was asked before it cannot answer after it. */
  readonly generation: number;
  readonly failure: Reason | null;
  readonly failedAt: 'turn' | 'finish' | null;
  /** The id chosen for the feature, stored before `change new` runs so a restart finds the same one. */
  readonly featureId: string | null;
  readonly model: string | null;
  /** What the interviewer's turns used; moved to the feature's record once it exists (#273). */
  readonly usage?: readonly StoredUsage[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

const SCHEMA_VERSION = 1;
const PRIVATE_DIR_MODE = 0o700;
const ID_BYTES = 6;
const ID_PATTERN = /^i-[0-9a-f]{12}$/u;
const FOLDER = 'interviews';

export function newInterviewId(): string {
  return `i-${randomBytes(ID_BYTES).toString('hex')}`;
}

export function isInterviewId(value: string): boolean {
  return ID_PATTERN.test(value);
}

export function interviewKey(projectId: string, id: string): string {
  return `${projectId}\u0000${id}`;
}

function folder(dataDir: string, projectId: string): string {
  return join(featuresFolder(dataDir, projectId), FOLDER);
}

/** The session file of one model turn; every turn gets its own, because each message carries the whole interview. */
export function interviewSessionFile(dataDir: string, projectId: string, id: string, turn: string): string {
  return join(featuresFolder(dataDir, projectId), 'sessions', `${id}-${turn}.jsonl`);
}

export function newInterview(input: { readonly id: string; readonly projectId: string; readonly sentence: string; readonly model: string | null; readonly now: string }): StoredInterview {
  return { schemaVersion: SCHEMA_VERSION, id: input.id, projectId: input.projectId, sentence: input.sentence, phase: 'turn', questions: [], end: null, attempts: 0, generation: 0, failure: null, failedAt: null, featureId: null, model: input.model, createdAt: input.now, updatedAt: input.now };
}

function isStringList(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isAnswer(value: unknown): boolean {
  return value === null || (isRecord(value) && typeof value['text'] === 'string' && ['option', 'text', 'delegated'].includes(String(value['kind'])));
}

function isQuestion(value: unknown): boolean {
  return isRecord(value) && typeof value['n'] === 'number' && typeof value['text'] === 'string' && isStringList(value['options']) && isAnswer(value['answer']);
}

function hasIdentity(value: Record<string, unknown>): boolean {
  return value['schemaVersion'] === SCHEMA_VERSION && typeof value['id'] === 'string' && isInterviewId(value['id']) && typeof value['projectId'] === 'string' && typeof value['sentence'] === 'string';
}

function isInterview(value: unknown): value is StoredInterview {
  if (!isRecord(value) || !hasIdentity(value)) {
    return false;
  }
  return INTERVIEW_PHASES.some((phase) => phase === value['phase']) && Array.isArray(value['questions']) && value['questions'].every(isQuestion) && typeof value['attempts'] === 'number' && typeof value['generation'] === 'number';
}

/** Every stored interview of the project; a file that cannot be read is reported and left in place. */
export function loadInterviews(dataDir: string, projectId: string): Result<{ readonly interviews: StoredInterview[]; readonly skipped: string[] }> {
  if (!isSafeName(projectId)) {
    return fail('PROJECT_NOT_FOUND', 'This project id cannot hold interviews.');
  }
  const where = folder(dataDir, projectId);
  let names: string[];
  try {
    names = readdirSync(where).filter((name) => name.endsWith('.json'));
  } catch (error) {
    return errnoCode(error) === 'ENOENT' ? ok({ interviews: [], skipped: [] }) : fail('FEATURE_IO', `Cannot read ${where}: ${describeError(error)}`);
  }
  const interviews: StoredInterview[] = [];
  const skipped: string[] = [];
  for (const name of names) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(join(where, name), 'utf8'));
      if (isInterview(parsed) && parsed.projectId === projectId && `${parsed.id}.json` === name) {
        interviews.push(parsed);
      } else {
        skipped.push(name);
      }
    } catch {
      skipped.push(name);
    }
  }
  return ok({ interviews, skipped });
}

export function saveInterview(dataDir: string, interview: StoredInterview): Result<void> {
  const where = folder(dataDir, interview.projectId);
  const file = join(where, `${interview.id}.json`);
  try {
    mkdirSync(where, { recursive: true, mode: PRIVATE_DIR_MODE });
    writeFileAtomic(file, `${JSON.stringify(interview, null, 2)}\n`);
    return ok(undefined);
  } catch (error) {
    return fail('FEATURE_IO', `Cannot write ${file}: ${describeError(error)}`);
  }
}

/** Removes the sessions of an interview's turns; nothing to remove is fine. */
export function removeSessions(dataDir: string, projectId: string, id: string): Result<void> {
  const sessions = join(featuresFolder(dataDir, projectId), 'sessions');
  try {
    for (const name of readdirSync(sessions).filter((entry) => entry.startsWith(`${id}-`))) {
      rmSync(join(sessions, name), { force: true });
    }
    return ok(undefined);
  } catch (error) {
    return errnoCode(error) === 'ENOENT' ? ok(undefined) : fail('FEATURE_IO', `Cannot remove the sessions of the interview: ${describeError(error)}`);
  }
}

/** Removes an interview's file and its sessions; a file that is already gone is fine. */
export function deleteInterview(dataDir: string, projectId: string, id: string): Result<void> {
  try {
    rmSync(join(folder(dataDir, projectId), `${id}.json`), { force: true });
  } catch (error) {
    return fail('FEATURE_IO', `Cannot remove the interview: ${describeError(error)}`);
  }
  return removeSessions(dataDir, projectId, id);
}
