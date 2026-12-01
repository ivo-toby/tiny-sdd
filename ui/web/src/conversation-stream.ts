import type { ConversationFrame } from '../../src/api/conversation-contract.js';
import { conversationStreamUrl, parseConversationFrame } from './conversation-api.js';

export interface ConversationStreamHandlers {
  readonly onFrame: (frame: ConversationFrame) => void;
  /** The stream cannot continue from where the page is: read the conversation again. */
  readonly onResync: () => void;
  readonly onDeleted: () => void;
  readonly onState: (state: 'live' | 'reconnecting') => void;
  /** The browser gave up (an HTTP error answer). */
  readonly onClosed: () => void;
}

export interface OpenStream {
  close(): void;
}

function dataOf(event: Event): string {
  return event instanceof MessageEvent && typeof event.data === 'string' ? event.data : '';
}

/** One EventSource for one conversation, from the frame after `after`. The browser reconnects by itself and resends the last frame id. */
export function openConversationStream(projectId: string, conversationId: string, after: number, handlers: ConversationStreamHandlers): OpenStream {
  const source = new EventSource(conversationStreamUrl(projectId, conversationId, after));
  source.addEventListener('open', () => {
    handlers.onState('live');
  });
  source.addEventListener('conversation', (event) => {
    const frame = parseConversationFrame(dataOf(event));
    if (frame !== undefined) {
      handlers.onFrame(frame);
    }
  });
  source.addEventListener('resync', () => {
    source.close();
    handlers.onResync();
  });
  source.addEventListener('closed', (event) => {
    // A daemon that shuts down also ends the stream; the browser then reconnects by itself.
    if (dataOf(event).includes('"deleted"')) {
      source.close();
      handlers.onDeleted();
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
