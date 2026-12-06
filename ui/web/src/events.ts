import { eventsUrl } from './api.js';

export type StreamState = 'live' | 'reconnecting';

export interface StreamHandlers {
  /** The project changed, or the stream lost track of what changed (`parts` is then absent). */
  readonly onChange: (parts?: readonly string[]) => void;
  readonly onState: (state: StreamState) => void;
  /** The browser gave up on the stream (an HTTP error answer): look at the session. */
  readonly onClosed: () => void;
}

export interface Stream {
  close(): void;
}

/** The names of the parts an event says changed; undefined when the frame carries none the page can read. */
function partsOf(event: Event): readonly string[] | undefined {
  try {
    const body: unknown = JSON.parse(event instanceof MessageEvent && typeof event.data === 'string' ? event.data : '');
    const parts = typeof body === 'object' && body !== null && 'parts' in body ? body.parts : undefined;
    return Array.isArray(parts) && parts.every((part): part is string => typeof part === 'string') ? parts : undefined;
  } catch {
    return undefined;
  }
}

/** One EventSource for one project. The browser reconnects by itself and resends the last event id. */
export function openStream(projectId: string, handlers: StreamHandlers): Stream {
  const source = new EventSource(eventsUrl(projectId));
  source.addEventListener('open', () => {
    handlers.onState('live');
    handlers.onChange();
  });
  source.addEventListener('snapshot', (event) => {
    handlers.onChange(partsOf(event));
  });
  source.addEventListener('resync', () => {
    handlers.onChange();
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
