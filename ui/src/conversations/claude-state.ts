import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isRecord } from '../result.js';

const FILE_MODE = 0o600;
const SESSION_ID = /^[A-Za-z0-9-]{8,64}$/u;

/** Where the Claude agent keeps the id of its session, beside Pi's `sessionFile`. */
export function claudeStateFile(sessionFile: string): string {
  return `${sessionFile}.claude.json`;
}

/** True when a conversation has a session of either agent: a Pi session file, or the Claude agent's state file. */
export function sessionExists(sessionFile: string): boolean {
  return existsSync(sessionFile) || existsSync(claudeStateFile(sessionFile));
}

/** The saved session id, or undefined when there is none or the file is not one of ours. */
export function readSessionId(sessionFile: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(claudeStateFile(sessionFile), 'utf8'));
    const id = isRecord(parsed) ? parsed['sessionId'] : undefined;
    return typeof id === 'string' && SESSION_ID.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/** Saves the id; a failure to write is not fatal (the conversation then starts a new session next time), so it is reported by the return value. */
export function writeSessionId(sessionFile: string, sessionId: string): boolean {
  try {
    writeFileSync(claudeStateFile(sessionFile), `${JSON.stringify({ version: 1, sessionId })}\n`, { mode: FILE_MODE });
    return true;
  } catch {
    return false;
  }
}
