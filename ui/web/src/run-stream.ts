import { runStreamUrl } from './api.js';
import { isRunComplete, isRunEvent, isRunProblem, parseFrame } from './run-events.js';
import type { RunCompleteData, RunEvent, RunProblemData } from '../../src/api/contract.js';

export type RunStreamState = 'live' | 'reconnecting';

export interface RunStreamHandlers {
  readonly onEvent: (event: RunEvent) => void;
  /** The run is over and every event was sent; the stream is closed. */
  readonly onComplete: (data: RunCompleteData) => void;
  /** The run folder disappeared; the stream is closed. */
  readonly onGone: (data: RunProblemData) => void;
  /** Reading the events keeps failing on the daemon's side; the stream goes on. */
  readonly onProblem: (data: RunProblemData) => void;
  readonly onState: (state: RunStreamState) => void;
  /** The browser gave up (an HTTP error answer): ask the daemon why, or offer a reconnect. */
  readonly onClosed: () => void;
}

export interface RunStream {
  close(): void;
}

function frameData(event: Event): unknown {
  return event instanceof MessageEvent && typeof event.data === 'string' ? parseFrame(event.data) : undefined;
}

/**
 * One EventSource for one run, from the event after `lastIndex`. While the
 * browser reconnects by itself it resends the last event id; a stream opened
 * again by hand passes the last index it has.
 */
export function openRunStream(projectId: string, runId: string, lastIndex: number, handlers: RunStreamHandlers): RunStream {
  const source = new EventSource(runStreamUrl(projectId, runId, lastIndex));
  source.addEventListener('open', () => {
    handlers.onState('live');
  });
  source.addEventListener('run-event', (event) => {
    const data = frameData(event);
    if (isRunEvent(data)) {
      handlers.onEvent(data);
    }
  });
  source.addEventListener('complete', (event) => {
    const data = frameData(event);
    source.close();
    if (isRunComplete(data)) {
      handlers.onComplete(data);
    }
  });
  source.addEventListener('gone', (event) => {
    const data = frameData(event);
    source.close();
    if (isRunProblem(data)) {
      handlers.onGone(data);
    }
  });
  source.addEventListener('problem', (event) => {
    const data = frameData(event);
    if (isRunProblem(data)) {
      handlers.onProblem(data);
    }
  });
  source.addEventListener('error', () => {
    handlers.onState('reconnecting');
    if (source.readyState === EventSource.CLOSED) {
      handlers.onClosed();
    }
  });
  return {
    close() {
      source.close();
    },
  };
}
