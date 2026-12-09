import { mkdirSync, readFileSync, unlinkSync, rmSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { ConversationStep } from '../api/conversation-contract.js';
import { writeFileAtomic } from '../projects/registry.js';
import { describeError, errnoCode, fail, isRecord, ok, type Result } from '../result.js';
import { claudeStateFile } from './claude-state.js';

export interface StoredConversation {
  readonly id: string;
  readonly title: string;
  readonly sessionFile: string;
  readonly createdAt: string;
  readonly lastActivityAt: string;
  /** The feature page the conversation was started from (#267); absent for an older conversation, which then belongs to no feature. */
  readonly feature?: string;
  readonly step?: ConversationStep;
}

const SCHEMA_VERSION = 1;
const PRIVATE_DIR_MODE = 0o700;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
export const CONVERSATION_STEPS: readonly ConversationStep[] = ['idea', 'brief', 'design', 'slices', 'build', 'accepted'];

export function isConversationStep(value: unknown): value is ConversationStep {
  return CONVERSATION_STEPS.some((step) => step === value);
}

export const CONVERSATION_ID = /^c-[0-9a-f]{12}$/u;

/** A project id becomes a folder name; refuse anything that could leave the data directory. */
export function isSafeName(value: string): boolean {
  return SAFE_NAME.test(value) && !value.includes('..');
}

export function projectFolder(dataDir: string, projectId: string): string {
  return join(dataDir, 'conversations', projectId);
}

function indexFile(dataDir: string, projectId: string): string {
  return join(projectFolder(dataDir, projectId), 'index.json');
}

export function sessionFileFor(dataDir: string, projectId: string, conversationId: string): string {
  return join(projectFolder(dataDir, projectId), 'sessions', `${conversationId}.jsonl`);
}

function parseEntry(raw: unknown, file: string, index: number): Result<StoredConversation> {
  const where = `conversations[${String(index)}]`;
  if (!isRecord(raw)) {
    return fail('CONVERSATION_IO', `Invalid conversation index ${file}: ${where} must be an object`);
  }
  const { id, title, sessionFile, createdAt, lastActivityAt } = raw;
  const valid = typeof id === 'string' && CONVERSATION_ID.test(id) && typeof title === 'string' && typeof sessionFile === 'string' && typeof createdAt === 'string' && typeof lastActivityAt === 'string';
  const { feature, step } = raw;
  const linked = typeof feature === 'string' && isConversationStep(step) ? { feature, step } : {};
  return valid ? ok({ id, title, sessionFile, createdAt, lastActivityAt, ...linked }) : fail('CONVERSATION_IO', `Invalid conversation index ${file}: ${where} needs "id", "title", "sessionFile", "createdAt" and "lastActivityAt"`);
}

/** An empty list when the index does not exist yet. */
export function loadIndex(dataDir: string, projectId: string): Result<StoredConversation[]> {
  const file = indexFile(dataDir, projectId);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    return errnoCode(error) === 'ENOENT' ? ok([]) : fail('CONVERSATION_IO', `Cannot read the conversation index ${file}: ${describeError(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fail('CONVERSATION_IO', `The conversation index ${file} is not valid JSON.`);
  }
  if (!isRecord(parsed) || parsed['schemaVersion'] !== SCHEMA_VERSION || !Array.isArray(parsed['conversations'])) {
    return fail('CONVERSATION_IO', `The conversation index ${file} has an unknown format; it was left untouched.`);
  }
  const entries: StoredConversation[] = [];
  for (const [index, raw] of parsed['conversations'].entries()) {
    const entry = parseEntry(raw, file, index);
    if (!entry.ok) {
      return entry;
    }
    entries.push(entry.value);
  }
  return ok(entries);
}

/** Atomic write, owner-only. */
export function saveIndex(dataDir: string, projectId: string, entries: readonly StoredConversation[]): Result<void> {
  const file = indexFile(dataDir, projectId);
  try {
    mkdirSync(join(projectFolder(dataDir, projectId), 'sessions'), { recursive: true, mode: PRIVATE_DIR_MODE });
    writeFileAtomic(file, `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, conversations: entries }, null, 2)}\n`);
    return ok(undefined);
  } catch (error) {
    return fail('CONVERSATION_IO', `Cannot write the conversation index ${file}: ${describeError(error)}`);
  }
}

/** Removes a session file, only when it lies inside the project's own sessions folder. */
export function removeSessionFile(dataDir: string, projectId: string, sessionFile: string): Result<void> {
  const root = resolve(projectFolder(dataDir, projectId), 'sessions') + sep;
  const target = resolve(sessionFile);
  if (!target.startsWith(root)) {
    return fail('CONVERSATION_IO', `The session file ${sessionFile} is outside ${root}; it was not deleted.`);
  }
  try {
    unlinkSync(target);
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') {
      return fail('CONVERSATION_IO', `Cannot delete the session file ${target}: ${describeError(error)}`);
    }
  }
  // The prompt of a conversation that was started from a feature page lies beside its session.
  rmSync(`${target}.prompt.md`, { force: true });
  // The Claude agent keeps its session id beside it.
  rmSync(claudeStateFile(target), { force: true });
  return ok(undefined);
}
