import { isRecord } from '../result.js';
import type { ConversationItem } from '../api/conversation-contract.js';
import { pageToolName } from './claude-tools.js';
import { cap, MAX_TEXT_CHARS } from './limits.js';
import { argsLine, commandOf, resultText, textOfContent } from './pi-events.js';

type ToolItem = Extract<ConversationItem, { kind: 'tool' }>;
type Raw = Record<string, unknown>;

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function blocksOf(content: unknown): Raw[] {
  return Array.isArray(content) ? content.filter(isRecord) : [];
}

function toolItem(block: Raw, id: string): ToolItem {
  const name = pageToolName(stringOf(block['name']));
  return { kind: 'tool', id, name, command: commandOf(name, block['input']), args: argsLine(block['input']), state: 'running', result: null, truncated: false, isError: false, durationMs: null };
}

function assistantBlock(block: Raw, next: () => string): ConversationItem | undefined {
  const text = stringOf(block['type'] === 'thinking' ? block['thinking'] : block['text']);
  if (block['type'] === 'text' && text.trim() !== '') {
    return { kind: 'assistant', id: next(), streaming: false, ...cap(text, MAX_TEXT_CHARS) };
  }
  if (block['type'] === 'thinking' && text.trim() !== '') {
    return { kind: 'reasoning', id: next(), streaming: false, ...cap(text, MAX_TEXT_CHARS) };
  }
  if (block['type'] !== 'tool_use') {
    return undefined;
  }
  const id = stringOf(block['id']);
  return toolItem(block, id === '' ? next() : id);
}

interface Collected {
  readonly items: ConversationItem[];
  /** Where each tool call is in `items`. */
  readonly tools: Map<string, number>;
  readonly next: () => string;
}

function applyAssistant(message: Raw, into: Collected): void {
  for (const block of blocksOf(message['content'])) {
    const item = assistantBlock(block, into.next);
    if (item !== undefined) {
      into.items.push(item);
      into.tools.set(item.id, into.items.length - 1);
    }
  }
}

function applyUser(message: Raw, into: Collected): void {
  const results = blocksOf(message['content']).filter((block) => block['type'] === 'tool_result');
  for (const block of results) {
    const at = into.tools.get(stringOf(block['tool_use_id']));
    const call = at === undefined ? undefined : into.items[at];
    if (at !== undefined && call?.kind === 'tool') {
      const { text, truncated } = resultText({ content: block['content'] });
      into.items.splice(at, 1, { ...call, state: 'done', result: text, truncated, isError: block['is_error'] === true });
    }
  }
  const text = textOfContent(message['content']);
  if (results.length === 0 && text.trim() !== '') {
    into.items.push({ kind: 'user', id: into.next(), ...cap(text, MAX_TEXT_CHARS) });
  }
}

function apply(entry: unknown, into: Collected): void {
  const message = isRecord(entry) ? entry['message'] : undefined;
  if (!isRecord(entry) || !isRecord(message) || (entry['parent_tool_use_id'] ?? null) !== null) {
    return;
  }
  if (entry['type'] === 'assistant') {
    applyAssistant(message, into);
  } else if (entry['type'] === 'user') {
    applyUser(message, into);
  }
}

/** The items of the SDK's `getSessionMessages`. A tool call without a result belongs to a run that ended early and is shown as failed. */
export function itemsFromSession(messages: readonly unknown[]): ConversationItem[] {
  let counter = 0;
  const into: Collected = {
    items: [],
    tools: new Map(),
    next: () => {
      counter += 1;
      return `h${String(counter)}`;
    },
  };
  for (const entry of messages) {
    apply(entry, into);
  }
  return into.items.map((item) => (item.kind === 'tool' && item.state === 'running' ? { ...item, state: 'done', result: '', isError: true } : item));
}
