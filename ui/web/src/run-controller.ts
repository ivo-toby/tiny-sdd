import * as api from './api.js';
import type { Failure } from './api.js';
import type { RunEvent } from '../../src/api/contract.js';
import { openRunStream, type RunStream } from './run-stream.js';
import { addToCounts, rowOf } from './run-rows.js';
import { emptyRun, notify, runKey, state } from './store.js';

/** Rows kept in memory; older ones are dropped (the counters do not depend on them). */
const MAX_STORED_ROWS = 10_000;
const NOTIFY_MS = 100;
const UNAUTHENTICATED = 'UNAUTHENTICATED';

export interface RunHooks {
  /** The session is gone: the controller shows the login view. */
  readonly authLost: () => void;
}

interface Open {
  readonly projectId: string;
  readonly runId: string;
}

let stream: RunStream | undefined;
let notifyTimer: number | undefined;
let hooks: RunHooks | undefined;
let current: Open | undefined;

function isCurrent(key: string): boolean {
  return state.run.key === key;
}

/** Events come in bursts (a long catch-up); the view is told at most every 100 ms. */
function notifySoon(): void {
  notifyTimer ??= window.setTimeout(() => {
    notifyTimer = undefined;
    notify();
  }, NOTIFY_MS);
}

function lost(error: Failure): boolean {
  if (error.code === UNAUTHENTICATED) {
    hooks?.authLost();
    return true;
  }
  return false;
}

function addEvent(event: RunEvent): void {
  const { run } = state;
  if (event.index <= run.lastIndex) {
    return;
  }
  run.lastIndex = event.index;
  run.counts = addToCounts(run.counts, event);
  const row = rowOf(event);
  if (row !== null) {
    run.rows.push(row);
    run.version += 1;
    if (run.rows.length > MAX_STORED_ROWS) {
      const surplus = run.rows.length - MAX_STORED_ROWS;
      run.rows.splice(0, surplus);
      run.dropped += surplus;
    }
  }
  notifySoon();
}

async function loadInfo(target: Open): Promise<void> {
  const key = runKey(target.projectId, target.runId);
  const reply = await api.getRunInfo(target.projectId, target.runId);
  if (!isCurrent(key)) {
    return;
  }
  if (reply.ok) {
    state.run.info = reply.data;
    state.run.infoError = null;
  } else if (!lost(reply.error)) {
    state.run.infoError = reply.error;
  }
  notify();
}

/** The browser gave up on the stream: ask the daemon for one event to learn why. */
async function explainClosed(target: Open, key: string): Promise<void> {
  const reply = await api.getRunEvents(target.projectId, target.runId, 0, 1);
  if (!isCurrent(key) || state.run.stream === 'complete') {
    return;
  }
  if (reply.ok) {
    state.run.stream = 'disconnected';
  } else if (!lost(reply.error)) {
    state.run.streamError = reply.error;
    state.run.stream = 'gone';
  }
  notify();
}

function open(target: Open): void {
  const key = runKey(target.projectId, target.runId);
  stream?.close();
  state.run.stream = 'connecting';
  stream = openRunStream(target.projectId, target.runId, state.run.lastIndex, {
    onEvent: (event) => {
      if (isCurrent(key)) {
        addEvent(event);
      }
    },
    onComplete: (data) => {
      if (isCurrent(key)) {
        state.run.complete = data;
        state.run.stream = 'complete';
        void loadInfo(target);
        notify();
      }
    },
    onGone: (data) => {
      if (isCurrent(key)) {
        state.run.streamError = { code: data.code, message: data.message, retryAfter: null };
        state.run.stream = 'gone';
        notify();
      }
    },
    onProblem: (data) => {
      if (isCurrent(key)) {
        state.run.problem = data;
        notify();
      }
    },
    onState: (next) => {
      if (isCurrent(key) && state.run.stream !== 'disconnected') {
        state.run.stream = next;
        if (next === 'live') {
          state.run.problem = null;
        }
        notify();
      }
    },
    onClosed: () => {
      if (isCurrent(key)) {
        void explainClosed(target, key);
      }
    },
  });
}

/** Opens the run of a route (the info and the stream); the same run stays open as it is. */
export function enterRun(projectId: string, runId: string, runHooks: RunHooks): void {
  hooks = runHooks;
  const key = runKey(projectId, runId);
  if (state.run.key === key) {
    return;
  }
  leaveRun();
  current = { projectId, runId };
  state.run = emptyRun(key);
  void loadInfo({ projectId, runId });
  open({ projectId, runId });
}

/** Closes the stream and forgets the rows. */
export function leaveRun(): void {
  stream?.close();
  stream = undefined;
  current = undefined;
  window.clearTimeout(notifyTimer);
  notifyTimer = undefined;
  state.run = emptyRun(null);
}

/** Opens the stream again after it was lost, from the last event the page has. */
export function reconnectRun(): void {
  if (current === undefined) {
    return;
  }
  state.run.streamError = null;
  open(current);
  notify();
}
