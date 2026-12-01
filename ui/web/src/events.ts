import { eventsUrl } from './api.js';

export type StreamState = 'live' | 'reconnecting';

export interface StreamHandlers {
  /** The project changed, or the stream lost track of what changed. */
  readonly onChange: () => void;
  readonly onState: (state: StreamState) => void;
  /** The browser gave up on the stream (an HTTP error answer): look at the session. */
  readonly onClosed: () => void;
}

export interface Stream {
  close(): void;
}

/** One EventSource for one project. The browser reconnects by itself and resends the last event id. */
export function openStream(projectId: string, handlers: StreamHandlers): Stream {
  const source = new EventSource(eventsUrl(projectId));
  source.addEventListener('open', () => {
    handlers.onState('live');
    handlers.onChange();
  });
  source.addEventListener('snapshot', () => {
    handlers.onChange();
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
