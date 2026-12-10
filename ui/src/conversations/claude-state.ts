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

interface ClaudeState {
  readonly sessionId: string | undefined;
  readonly totalCostUsd: number | undefined;
}

function readState(sessionFile: string): ClaudeState {
  try {
    const parsed: unknown = JSON.parse(readFileSync(claudeStateFile(sessionFile), 'utf8'));
    const id = isRecord(parsed) ? parsed['sessionId'] : undefined;
    const total = isRecord(parsed) ? parsed['totalCostUsd'] : undefined;
    return {
      sessionId: typeof id === 'string' && SESSION_ID.test(id) ? id : undefined,
      totalCostUsd: typeof total === 'number' && Number.isFinite(total) && total >= 0 ? total : undefined,
    };
  } catch {
    return { sessionId: undefined, totalCostUsd: undefined };
  }
}

function writeState(sessionFile: string, state: ClaudeState): boolean {
  try {
    writeFileSync(claudeStateFile(sessionFile), `${JSON.stringify({ version: 1, ...state })}\n`, { mode: FILE_MODE });
    return true;
  } catch {
    return false;
  }
}

/** The saved session id, or undefined when there is none or the file is not one of ours. */
export function readSessionId(sessionFile: string): string | undefined {
  return readState(sessionFile).sessionId;
}

/** Saves the id and keeps the session's running cost; a failure to write is not fatal (the conversation then starts a new session next time), so it is reported by the return value. */
export function writeSessionId(sessionFile: string, sessionId: string): boolean {
  return writeState(sessionFile, { sessionId, totalCostUsd: readState(sessionFile).totalCostUsd });
}

/** What the session had cost when its last turn ended, or undefined when that was never saved. */
export function readSessionCost(sessionFile: string): number | undefined {
  return readState(sessionFile).totalCostUsd;
}

/** Saves the session's running cost beside its id; without a saved id there is no session to keep it for. */
export function writeSessionCost(sessionFile: string, totalCostUsd: number): boolean {
  const { sessionId } = readState(sessionFile);
  return sessionId !== undefined && writeState(sessionFile, { sessionId, totalCostUsd });
}
