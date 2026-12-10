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

/** What a live view needs to know: whom it watches and where the stream is. */
export interface LiveSpec {
  /** Who works: `reviewer`, `writer`. */
  readonly who: string;
  readonly url: (after: number) => string;
  /** Called with the line of what the model does now, each time a step arrives. */
  readonly onNow?: (text: string) => void;
}

export function liveKey(projectId: string, taskId: string, round: number): string {
  return `${projectId}/${taskId}/${String(round)}`;
}

const NOW_CHARS = 90;

const SUBJECT_KEYS = ['path', 'file_path', 'pattern', 'query', 'url', 'command'];

function parsed(args: string): unknown {
  try {
    return JSON.parse(args);
  } catch {
    return null;
  }
}

/** What a step is about: the file, pattern or question out of its arguments, or the arguments as they are. */
function subjectOf(args: string): string {
  const value = parsed(args);
  const entries: [string, unknown][] = typeof value === 'object' && value !== null ? Object.entries(value) : [];
  const texts = SUBJECT_KEYS.map((key) => entries.find(([name]) => name === key)?.[1]).filter((item) => typeof item === 'string');
  return texts[0] ?? args;
}

/** What the model does at this moment, from its transcript: how many steps it took and the last one. */
export function progressText(who: string, items: readonly ConversationItem[]): string {
  const tools = items.filter((item) => item.kind === 'tool');
  const last = tools.at(-1);
  if (last === undefined) {
    return `The ${who} is working.`;
  }
  const what = `${last.name} ${last.command ?? subjectOf(last.args)}`.replaceAll(/\s+/gu, ' ').trim();
  const shown = what.length > NOW_CHARS ? `${what.slice(0, NOW_CHARS)}…` : what;
  return `The ${who} is working: ${String(tools.length)} ${tools.length === 1 ? 'step' : 'steps'} so far. Last: ${shown}`;
}

function dataOf(event: Event): string {
  return event instanceof MessageEvent && typeof event.data === 'string' ? event.data : '';
}

/**
 * The reviewer at work: its stream replayed from the start, drawn with the conversation's own rows.
 * The server ends the stream with `closed`; the source must be closed then, or the browser would reconnect for ever.
 */
function openLive(spec: LiveSpec): Live {
  const log = createLog(`The ${spec.who} at work`);
  const status = el('p', { class: 'quiet review-live-state', 'aria-live': 'polite' }, `Connecting to the ${spec.who}…`);
  const root = el('div', { class: 'review-live' }, status, log.root);
  let items: readonly ConversationItem[] = [];
  let seq = 0;
  let source: EventSource | undefined;
  const connect = (): void => {
    const next = new EventSource(spec.url(seq));
    source = next;
    next.addEventListener('open', () => {
      status.replaceChildren(`The ${spec.who} is working.`);
    });
    next.addEventListener('conversation', (event) => {
      const frame = parseConversationFrame(dataOf(event));
      if (frame !== undefined) {
        seq = frame.seq;
        items = applyEvent(items, frame.event, frame.seq).items;
        log.sync(items);
        const now = progressText(spec.who, items);
        status.replaceChildren(now);
        spec.onNow?.(now);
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
      status.replaceChildren(`The ${spec.who} is done.`);
    });
    next.addEventListener('error', () => {
      if (next.readyState === EventSource.CLOSED) {
        status.replaceChildren(`The connection to the ${spec.who} is closed.`);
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

export interface LiveRegistry {
  /** The node of a live view; the same node while it is open, so a redraw of its container keeps the transcript. */
  node(key: string, spec: LiveSpec): HTMLElement;
  /** Closes every stream whose key is not in `wanted`; an empty set closes all. */
  keep(wanted: ReadonlySet<string>): void;
}

export function createLiveRegistry(): LiveRegistry {
  const open = new Map<string, Live>();
  return {
    node(key, spec) {
      const known = open.get(key);
      if (known !== undefined) {
        return known.root;
      }
      const created = openLive(spec);
      open.set(key, created);
      return created.root;
    },
    keep(wanted) {
      for (const [key, live] of open) {
        if (!wanted.has(key)) {
          live.close();
          open.delete(key);
        }
      }
    },
  };
}

const reviews = createLiveRegistry();

/** The node of a live round; the same node while the round is open, so a redraw of the panel keeps the transcript. */
export function liveNode(projectId: string, taskId: string, round: number): HTMLElement {
  return reviews.node(liveKey(projectId, taskId, round), { who: 'reviewer', url: (after) => reviewStreamUrl(projectId, taskId, round, after) });
}

/** Closes every stream whose round is not in `wanted`; an empty set closes all. */
export function keepLive(wanted: ReadonlySet<string>): void {
  reviews.keep(wanted);
}
