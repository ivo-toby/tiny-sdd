import type { ConversationEvent, ConversationItem } from '../../src/api/conversation-contract.js';

const MAX_ITEMS = 1000;
const MAX_TEXT = 20_000;
const TINYSDD_WORD = /(^|[\s;&|(])(?:\S*\/)?tinysdd(?=\s|$)/u;

/** True for a shell command that runs the `tinysdd` CLI, also behind `cd x &&` or a path. */
export function runsTinysdd(command: string | null): boolean {
  return command !== null && TINYSDD_WORD.test(command);
}

/** The first line of a command: what the collapsed row shows. */
export function firstCommandLine(command: string): string {
  return command.split('\n').find((line) => line.trim() !== '')?.trim() ?? command.trim();
}

type TextEvent = Extract<ConversationEvent, { type: 'text_delta' | 'text_final' | 'reasoning_delta' | 'reasoning_final' }>;
type ToolEvent = Extract<ConversationEvent, { type: 'tool_started' | 'tool_ended' }>;
type PlainEvent = Extract<ConversationEvent, { type: 'user_message' | 'error' | 'notice' }>;

function indexOfId(items: readonly ConversationItem[], id: string): number {
  return items.findIndex((item) => item.id === id);
}

function applyText(items: ConversationItem[], kind: 'assistant' | 'reasoning', event: TextEvent): void {
  const final = event.type === 'text_final' || event.type === 'reasoning_final';
  const truncated = 'truncated' in event && event.truncated;
  const index = indexOfId(items, event.id);
  const found = items[index];
  if (found?.kind === kind) {
    const text = final ? event.text : `${found.text}${event.text}`.slice(0, MAX_TEXT);
    items.splice(index, 1, { ...found, text, truncated: truncated || found.truncated, streaming: !final });
  } else if (found === undefined) {
    items.push({ kind, id: event.id, text: event.text, truncated, streaming: !final });
  }
}

function applyTool(items: ConversationItem[], event: ToolEvent): void {
  const index = indexOfId(items, event.id);
  const found = items[index];
  if (event.type === 'tool_started') {
    if (found === undefined) {
      items.push({ kind: 'tool', id: event.id, name: event.name, command: event.command, args: event.args, state: 'running', result: null, truncated: false, isError: false, durationMs: null });
    }
  } else if (found?.kind === 'tool') {
    items.splice(index, 1, { ...found, state: 'done', result: event.result, truncated: event.truncated, isError: event.isError, durationMs: event.durationMs });
  } else if (found === undefined) {
    items.push({ kind: 'tool', id: event.id, name: event.name, command: null, args: '', state: 'done', result: event.result, truncated: event.truncated, isError: event.isError, durationMs: event.durationMs });
  }
}

function plainItem(event: PlainEvent, seq: number): ConversationItem {
  switch (event.type) {
    case 'user_message':
      return { kind: 'user', id: event.id, text: event.text, truncated: event.truncated };
    case 'error':
      return { kind: 'error', id: `n${String(seq)}`, code: event.code, message: event.message };
    case 'notice':
      return { kind: 'notice', id: `n${String(seq)}`, message: event.message };
  }
}

function settle(items: ConversationItem[], aborted: boolean): void {
  items.forEach((item, index) => {
    if ((item.kind === 'assistant' || item.kind === 'reasoning') && item.streaming) {
      items.splice(index, 1, { ...item, streaming: false });
    } else if (item.kind === 'tool' && item.state === 'running') {
      items.splice(index, 1, { ...item, state: 'done', result: aborted ? 'Stopped.' : '', isError: aborted });
    }
  });
}

function applyItem(items: ConversationItem[], event: Exclude<ConversationEvent, { type: 'turn_started' | 'turn_settled' }>, seq: number): void {
  switch (event.type) {
    case 'text_delta':
    case 'text_final':
      applyText(items, 'assistant', event);
      break;
    case 'reasoning_delta':
    case 'reasoning_final':
      applyText(items, 'reasoning', event);
      break;
    case 'tool_started':
    case 'tool_ended':
      applyTool(items, event);
      break;
    case 'user_message':
    case 'error':
    case 'notice':
      items.push(plainItem(event, seq));
      items.splice(0, Math.max(0, items.length - MAX_ITEMS));
      break;
  }
}

export interface Applied {
  readonly items: ConversationItem[];
  /** Whether the agent works afterwards, or null when the event does not say. */
  readonly working: boolean | null;
}

/** The items after one event, as a new array in which a changed item is a new object (so a view can tell), and whether the agent works. */
export function applyEvent(items: readonly ConversationItem[], event: ConversationEvent, seq: number): Applied {
  const next = [...items];
  if (event.type === 'turn_started') {
    return { items: next, working: true };
  }
  if (event.type === 'turn_settled') {
    settle(next, event.aborted);
    return { items: next, working: false };
  }
  applyItem(next, event, seq);
  return { items: next, working: null };
}
