import type { ConversationItem } from '../../../src/api/conversation-contract.js';
import { parseConversationFrame } from '../conversation-api.js';
import { applyEvent } from '../conversation-model.js';
import { el } from '../dom.js';
import { reviewStreamUrl } from '../review-api.js';
import { createLog } from './conversation-view.js';

interface Live {
  readonly root: HTMLElement;
  close(): void;
}

const open = new Map<string, Live>();

export function liveKey(projectId: string, taskId: string, round: number): string {
  return `${projectId}/${taskId}/${String(round)}`;
}

function dataOf(event: Event): string {
  return event instanceof MessageEvent && typeof event.data === 'string' ? event.data : '';
}

/**
 * The reviewer at work: its stream replayed from the start, drawn with the conversation's own rows.
 * The server ends the stream with `closed`; the source must be closed then, or the browser would reconnect for ever.
 */
function openLive(projectId: string, taskId: string, round: number): Live {
  const log = createLog('The reviewer at work');
  const status = el('p', { class: 'quiet review-live-state', 'aria-live': 'polite' }, 'Connecting to the reviewer…');
  const root = el('div', { class: 'review-live' }, status, log.root);
  let items: readonly ConversationItem[] = [];
  let seq = 0;
  let source: EventSource | undefined;
  const connect = (): void => {
    const next = new EventSource(reviewStreamUrl(projectId, taskId, round, seq));
    source = next;
    next.addEventListener('open', () => {
      status.replaceChildren('The reviewer is working.');
    });
    next.addEventListener('conversation', (event) => {
      const frame = parseConversationFrame(dataOf(event));
      if (frame !== undefined) {
        seq = frame.seq;
        items = applyEvent(items, frame.event, frame.seq).items;
        log.sync(items);
      }
    });
    next.addEventListener('resync', () => {
      next.close();
      items = [];
      seq = 0;
      connect();
    });
    next.addEventListener('closed', () => {
      next.close();
      status.replaceChildren('The review ended.');
    });
    next.addEventListener('error', () => {
      if (next.readyState === EventSource.CLOSED) {
        status.replaceChildren('The connection to the reviewer is closed.');
      }
    });
  };
  connect();
  return {
    root,
    close() {
      source?.close();
    },
  };
}

/** The node of a live round; the same node while the round is open, so a redraw of the panel keeps the transcript. */
export function liveNode(projectId: string, taskId: string, round: number): HTMLElement {
  const key = liveKey(projectId, taskId, round);
  const known = open.get(key);
  if (known !== undefined) {
    return known.root;
  }
  const created = openLive(projectId, taskId, round);
  open.set(key, created);
  return created.root;
}

/** Closes every stream whose round is not in `wanted`; an empty set closes all. */
export function keepLive(wanted: ReadonlySet<string>): void {
  for (const [key, live] of open) {
    if (!wanted.has(key)) {
      live.close();
      open.delete(key);
    }
  }
}
