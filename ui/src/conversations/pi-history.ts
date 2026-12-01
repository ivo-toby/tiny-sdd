import { isRecord } from '../result.js';
import type { ConversationItem } from '../api/conversation-contract.js';
import { cap, MAX_RESULT_CHARS, MAX_TEXT_CHARS } from './limits.js';
import { argsLine, commandOf, resultText, textOfContent } from './pi-events.js';

type ToolItem = Extract<ConversationItem, { kind: 'tool' }>;

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function orElse(value: unknown, fallback: () => string): string {
  const text = stringOf(value);
  return text === '' ? fallback() : text;
}

function toolItem(block: Record<string, unknown>, next: () => string): ToolItem {
  const name = orElse(block['name'], () => 'tool');
  return { kind: 'tool', id: orElse(block['id'], next), name, command: commandOf(name, block['arguments']), args: argsLine(block['arguments']), state: 'running', result: null, truncated: false, isError: false, durationMs: null };
}

function blockItem(block: Record<string, unknown>, next: () => string): ConversationItem | undefined {
  if (block['type'] === 'text' && stringOf(block['text']).trim() !== '') {
    return { kind: 'assistant', id: next(), streaming: false, ...cap(stringOf(block['text']), MAX_TEXT_CHARS) };
  }
  if (block['type'] === 'thinking' && stringOf(block['thinking']).trim() !== '') {
    return { kind: 'reasoning', id: next(), streaming: false, ...cap(stringOf(block['thinking']), MAX_TEXT_CHARS) };
  }
  return block['type'] === 'toolCall' ? toolItem(block, next) : undefined;
}

function assistantItems(message: Record<string, unknown>, next: () => string, tools: Map<string, ToolItem>): ConversationItem[] {
  const items: ConversationItem[] = [];
  const content = Array.isArray(message['content']) ? message['content'] : [];
  for (const block of content) {
    const item = isRecord(block) ? blockItem(block, next) : undefined;
    if (item?.kind === 'tool') {
      tools.set(item.id, item);
    }
    if (item !== undefined) {
      items.push(item);
    }
  }
  if (message['stopReason'] === 'error') {
    items.push({ kind: 'error', id: next(), code: 'AGENT_ERROR', message: cap(orElse(message['errorMessage'], () => 'The model call failed.'), MAX_RESULT_CHARS).text });
  }
  return items;
}

/**
 * The items of Pi's `get_messages`. A tool call without a result belongs to a run that ended early and is shown as failed.
 */
export function itemsFromMessages(messages: readonly unknown[]): ConversationItem[] {
  let counter = 0;
  const next = (): string => {
    counter += 1;
    return `h${String(counter)}`;
  };
  const tools = new Map<string, ToolItem>();
  const items: ConversationItem[] = [];
  for (const message of messages) {
    if (!isRecord(message)) {
      continue;
    }
    if (message['role'] === 'user') {
      items.push({ kind: 'user', id: next(), ...cap(textOfContent(message['content']), MAX_TEXT_CHARS) });
    } else if (message['role'] === 'assistant') {
      items.push(...assistantItems(message, next, tools));
    } else if (message['role'] === 'toolResult') {
      const call = tools.get(stringOf(message['toolCallId']));
      if (call !== undefined) {
        const index = items.indexOf(call);
        const { text, truncated } = resultText({ content: message['content'] });
        const done: ToolItem = { ...call, state: 'done', result: text, truncated, isError: message['isError'] === true };
        items[index] = done;
        tools.set(done.id, done);
      }
    }
  }
  return items.map((item) => (item.kind === 'tool' && item.state === 'running' ? { ...item, state: 'done', result: '', isError: true } : item));
}
