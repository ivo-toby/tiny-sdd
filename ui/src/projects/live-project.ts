import { describeError, fail, ok, type Result } from '../result.js';
import { createTinysddClient } from '../tinysdd/client.js';
import { createProjectState, type ProjectState } from '../tinysdd/snapshot.js';
import { createProjectWatcher, type ProjectWatcher, type ProjectWatcherOptions } from '../tinysdd/watcher.js';
import { createEventLog, type EventLog } from './event-log.js';

const CLIENT_TIMEOUT_MS = 30_000;

export interface LiveOptions {
  readonly binaryPath: string;
  readonly watcher?: ProjectWatcherOptions;
  readonly eventBuffer?: number;
}

export interface LiveProject {
  readonly state: ProjectState;
  readonly events: EventLog;
  /** Stops the watcher, ends the state and tells event subscribers the project is gone. */
  close(): void;
}

async function openWatcher(path: string, options: ProjectWatcherOptions | undefined): Promise<Result<ProjectWatcher>> {
  try {
    return ok(await createProjectWatcher(path, options));
  } catch (error) {
    return fail('TINYSDD_READ_FAILED', `Cannot watch ${path}: ${describeError(error)}`);
  }
}

/** Reads the first snapshot, then keeps it fresh and records every change in the event log. */
export async function startLiveProject(path: string, options: LiveOptions): Promise<Result<LiveProject>> {
  const client = createTinysddClient({ binary: options.binaryPath, timeoutMs: CLIENT_TIMEOUT_MS });
  const watched = await openWatcher(path, options.watcher);
  if (!watched.ok) {
    return watched;
  }
  const watcher = watched.value;
  const events = createEventLog(options.eventBuffer);
  const state = await createProjectState(path, client, watcher);
  state.subscribe((parts) => {
    events.append(parts);
  });
  return ok({
    state,
    events,
    close() {
      state.close();
      watcher.close();
      events.close();
    },
  });
}
