import type { SnapshotPart } from '../tinysdd/snapshot.js';

export interface ProjectEvent {
  /** Counts up from 1 for as long as the daemon runs. */
  readonly id: number;
  readonly parts: readonly SnapshotPart[];
  readonly at: string;
}

export type Replay =
  | { readonly kind: 'events'; readonly events: readonly ProjectEvent[] }
  | { readonly kind: 'resync'; readonly id: number };

export type LogMessage = { readonly kind: 'event'; readonly event: ProjectEvent } | { readonly kind: 'closed' };

export interface EventLog {
  append(parts: readonly SnapshotPart[]): ProjectEvent;
  latestId(): number;
  /** What a client that last saw `lastId` needs; `resync` when the buffer no longer reaches back that far. */
  replayFrom(lastId: number): Replay;
  subscribe(listener: (message: LogMessage) => void): () => void;
  /** Tells every subscriber the project is gone. */
  close(): void;
}

export const DEFAULT_EVENT_BUFFER = 256;

export function createEventLog(capacity: number = DEFAULT_EVENT_BUFFER, now: () => Date = () => new Date()): EventLog {
  let events: ProjectEvent[] = [];
  let lastId = 0;
  const listeners = new Set<(message: LogMessage) => void>();
  return {
    append(parts) {
      lastId += 1;
      const event: ProjectEvent = { id: lastId, parts, at: now().toISOString() };
      events = [...events, event].slice(-capacity);
      for (const listener of [...listeners]) {
        listener({ kind: 'event', event });
      }
      return event;
    },
    latestId() {
      return lastId;
    },
    replayFrom(id) {
      const oldest = events[0]?.id ?? lastId + 1;
      // An id from the future means the daemon restarted since the client last connected.
      if (id > lastId || id + 1 < oldest) {
        return { kind: 'resync', id: lastId };
      }
      return { kind: 'events', events: events.filter((event) => event.id > id) };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close() {
      for (const listener of [...listeners]) {
        listener({ kind: 'closed' });
      }
      listeners.clear();
    },
  };
}
