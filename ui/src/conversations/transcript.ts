import type { ConversationEvent, ConversationFrame, ConversationItem } from '../api/conversation-contract.js';
import { MAX_TEXT_CHARS } from './limits.js';

const MAX_ITEMS = 1000;
const MAX_FRAMES = 2000;

type Replay = { readonly kind: 'frames'; readonly frames: readonly ConversationFrame[] } | { readonly kind: 'resync' };

type TextItem = Extract<ConversationItem, { kind: 'assistant' | 'reasoning' }>;
type ToolItem = Extract<ConversationItem, { kind: 'tool' }>;

function plainItem(event: Extract<ConversationEvent, { type: 'user_message' | 'error' | 'notice' }>, seq: number): ConversationItem {
  switch (event.type) {
    case 'user_message':
      return { kind: 'user', id: event.id, text: event.text, truncated: event.truncated };
    case 'error':
      return { kind: 'error', id: `n${String(seq)}`, code: event.code, message: event.message };
    case 'notice':
      return { kind: 'notice', id: `n${String(seq)}`, message: event.message };
  }
}

/**
 * The daemon's copy of a conversation: the items the page shows and the recent events. A page
 * that reads `snapshot()` and then follows the stream from its `seq` sees every change once.
 */
export class Transcript {
  private items: ConversationItem[] = [];
  private frames: ConversationFrame[] = [];
  private seq = 0;
  private turnStart = 0;
  private working = false;

  get isWorking(): boolean {
    return this.working;
  }

  get latestSeq(): number {
    return this.seq;
  }

  snapshot(): { readonly items: readonly ConversationItem[]; readonly working: boolean; readonly seq: number } {
    return { items: [...this.items], working: this.working, seq: this.seq };
  }

  /** Replaces the items (history read from the agent). Followers must read the snapshot again. */
  seed(items: readonly ConversationItem[]): void {
    this.items = items.slice(-MAX_ITEMS);
    this.frames = [];
  }

  /** Records the event and returns the frame to send. */
  apply(event: ConversationEvent, at: string): ConversationFrame {
    this.seq += 1;
    const frame: ConversationFrame = { seq: this.seq, at, event };
    this.reduce(event, this.seq);
    this.frames.push(frame);
    if (this.frames.length > MAX_FRAMES) {
      this.frames.splice(0, this.frames.length - MAX_FRAMES);
    }
    return frame;
  }

  /** What a follower that has everything up to `after` is missing; without `after`, the running turn. */
  replay(after: number | undefined): Replay {
    if (after === undefined) {
      return this.working ? this.since(this.turnStart - 1) : { kind: 'frames', frames: [] };
    }
    return after > this.seq ? { kind: 'resync' } : this.since(after);
  }

  private since(after: number): Replay {
    if (after >= this.seq) {
      return { kind: 'frames', frames: [] };
    }
    const first = this.frames[0];
    if (first === undefined || first.seq > after + 1) {
      return { kind: 'resync' };
    }
    return { kind: 'frames', frames: this.frames.filter((frame) => frame.seq > after) };
  }

  private reduce(event: ConversationEvent, seq: number): void {
    if (event.type === 'turn_started') {
      this.working = true;
      this.turnStart = seq;
    } else if (event.type === 'turn_settled') {
      this.settle(event.aborted);
    } else {
      this.reduceItem(event, seq);
    }
  }

  private reduceItem(event: Exclude<ConversationEvent, { type: 'turn_started' | 'turn_settled' }>, seq: number): void {
    switch (event.type) {
      case 'text_delta':
      case 'text_final':
        this.text('assistant', event);
        break;
      case 'reasoning_delta':
      case 'reasoning_final':
        this.text('reasoning', event);
        break;
      case 'tool_started':
      case 'tool_ended':
        this.tool(event);
        break;
      case 'user_message':
      case 'error':
      case 'notice':
        this.push(plainItem(event, seq));
        break;
    }
  }

  private push(item: ConversationItem): void {
    this.items.push(item);
    if (this.items.length > MAX_ITEMS) {
      this.items.splice(0, this.items.length - MAX_ITEMS);
    }
  }

  private replace(id: string, next: (item: ConversationItem) => ConversationItem): boolean {
    const index = this.items.findIndex((item) => item.id === id);
    const found = this.items[index];
    if (found === undefined) {
      return false;
    }
    this.items[index] = next(found);
    return true;
  }

  private text(kind: 'assistant' | 'reasoning', event: Extract<ConversationEvent, { type: 'text_delta' | 'text_final' | 'reasoning_delta' | 'reasoning_final' }>): void {
    const final = event.type === 'text_final' || event.type === 'reasoning_final';
    const truncated = 'truncated' in event && event.truncated;
    const updated = this.replace(event.id, (item) => {
      if (item.kind !== kind) {
        return item;
      }
      const text = final ? event.text : `${item.text}${event.text}`.slice(0, MAX_TEXT_CHARS);
      return { ...item, text, truncated: truncated || item.truncated, streaming: !final };
    });
    if (!updated) {
      const item: TextItem = { kind, id: event.id, text: event.text, truncated, streaming: !final };
      this.push(item);
    }
  }

  private tool(event: Extract<ConversationEvent, { type: 'tool_started' | 'tool_ended' }>): void {
    const ended = event.type === 'tool_ended';
    const updated = this.replace(event.id, (item) => {
      if (item.kind !== 'tool' || !ended) {
        return item;
      }
      return { ...item, state: 'done', result: event.result, truncated: event.truncated, isError: event.isError, durationMs: event.durationMs };
    });
    if (!updated) {
      const item: ToolItem = ended
        ? { kind: 'tool', id: event.id, name: event.name, command: null, args: '', state: 'done', result: event.result, truncated: event.truncated, isError: event.isError, durationMs: event.durationMs }
        : { kind: 'tool', id: event.id, name: event.name, command: event.command, args: event.args, state: 'running', result: null, truncated: false, isError: false, durationMs: null };
      this.push(item);
    }
  }

  private settle(aborted: boolean): void {
    this.working = false;
    this.items = this.items.map((item): ConversationItem => {
      if (item.kind === 'assistant' || item.kind === 'reasoning') {
        return item.streaming ? { ...item, streaming: false } : item;
      }
      return item.kind === 'tool' && item.state === 'running' ? { ...item, state: 'done', result: aborted ? 'Stopped.' : '', isError: aborted } : item;
    });
  }
}
