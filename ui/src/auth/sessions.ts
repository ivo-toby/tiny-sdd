import { randomBytes } from 'node:crypto';

const SESSION_ID_BYTES = 32;
const MS_PER_HOUR = 3_600_000;
const HOURS_PER_DAY = 24;
const IDLE_HOURS = 12;
const ABSOLUTE_DAYS = 7;
export const IDLE_TIMEOUT_MS = IDLE_HOURS * MS_PER_HOUR;
export const ABSOLUTE_TIMEOUT_MS = ABSOLUTE_DAYS * HOURS_PER_DAY * MS_PER_HOUR;

export interface SessionStore {
  create(): string;
  /** True while the session is within both limits; a valid check slides the idle limit. */
  touch(id: string): boolean;
  destroy(id: string): void;
  size(): number;
}

export interface SessionOptions {
  readonly now?: () => number;
  readonly idleMs?: number;
  readonly absoluteMs?: number;
}

interface Entry {
  readonly createdAt: number;
  lastSeen: number;
}

/** Sessions live in memory only: a restart logs everyone out. */
export function createSessionStore(options: SessionOptions = {}): SessionStore {
  const now = options.now ?? ((): number => Date.now());
  const idleMs = options.idleMs ?? IDLE_TIMEOUT_MS;
  const absoluteMs = options.absoluteMs ?? ABSOLUTE_TIMEOUT_MS;
  const entries = new Map<string, Entry>();
  const expired = (entry: Entry, at: number): boolean => at - entry.lastSeen > idleMs || at - entry.createdAt > absoluteMs;
  const sweep = (at: number): void => {
    for (const [id, entry] of entries) {
      if (expired(entry, at)) {
        entries.delete(id);
      }
    }
  };
  return {
    create() {
      const at = now();
      sweep(at);
      const id = randomBytes(SESSION_ID_BYTES).toString('base64url');
      entries.set(id, { createdAt: at, lastSeen: at });
      return id;
    },
    touch(id) {
      const entry = entries.get(id);
      const at = now();
      if (entry === undefined) {
        return false;
      }
      if (expired(entry, at)) {
        entries.delete(id);
        return false;
      }
      entry.lastSeen = at;
      return true;
    },
    destroy(id) {
      entries.delete(id);
    },
    size() {
      return entries.size;
    },
  };
}
