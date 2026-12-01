import { isRecord } from '../result.js';
import type { ConversationEvent } from '../api/conversation-contract.js';
import { cap, MAX_ARGS_CHARS, MAX_COMMAND_CHARS, MAX_RESULT_CHARS, MAX_TEXT_CHARS } from './limits.js';

type Raw = Record<string, unknown>;

/** The text of a message `content`: a string, or the text blocks of a list (an image becomes a marker). */
export function textOfContent(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  const parts: string[] = [];
  for (const block of content) {
    if (isRecord(block) && block['type'] === 'text' && typeof block['text'] === 'string') {
      parts.push(block['text']);
    } else if (isRecord(block) && block['type'] === 'image') {
      parts.push('[image]');
    }
  }
  return parts.join('\n');
}

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function orElse(value: unknown, fallback: string): string {
  const text = stringOf(value);
  return text === '' ? fallback : text;
}

/** The `command` of a bash call. */
export function commandOf(name: string, args: unknown): string | null {
  const command = name === 'bash' && isRecord(args) ? args['command'] : undefined;
  return typeof command === 'string' ? cap(command, MAX_COMMAND_CHARS).text : null;
}

export function argsLine(args: unknown): string {
  let line: string;
  try {
    const text: unknown = JSON.stringify(args);
    line = typeof text === 'string' ? text : '';
  } catch {
    line = '';
  }
  return cap(line, MAX_ARGS_CHARS).text;
}

/** The result of a tool: its text blocks, capped. */
export function resultText(result: unknown): { readonly text: string; readonly truncated: boolean } {
  const raw = isRecord(result) ? textOfContent(result['content']) : stringOf(result);
  return cap(raw, MAX_RESULT_CHARS);
}

interface Block {
  readonly kind: 'text' | 'reasoning';
  length: number;
  final: boolean;
}

/**
 * Turns Pi's records into the normalized events the page shows. It keeps only what it must
 * to number blocks and to emit a final text once; the daemon's transcript does the rest.
 */
export class PiEventNormalizer {
  private messages = 0;
  private working = false;
  private readonly blocks = new Map<string, Block>();

  /** `idPrefix` keeps block ids of one agent process apart from those of an earlier one in the same conversation. */
  constructor(private readonly idPrefix: string) {}

  /** True while a run is going (between `agent_start` and `agent_settled`). */
  get busy(): boolean {
    return this.working;
  }

  push(record: Raw): ConversationEvent[] {
    switch (record['type']) {
      case 'agent_start':
        return this.start();
      case 'agent_settled':
        this.working = false;
        return [{ type: 'turn_settled', aborted: record['aborted'] === true }];
      case 'message_start':
        return this.messageStart(record['message']);
      case 'message_update':
        return this.update(record['assistantMessageEvent']);
      case 'message_end':
        return this.messageEnd(record['message']);
      case 'tool_execution_start':
        return this.toolStart(record);
      case 'tool_execution_end':
        return this.toolEnd(record);
      default:
        return this.other(record);
    }
  }

  private start(): ConversationEvent[] {
    if (this.working) {
      return [];
    }
    this.working = true;
    return [{ type: 'turn_started' }];
  }

  private messageStart(message: unknown): ConversationEvent[] {
    if (isRecord(message) && message['role'] === 'assistant') {
      this.messages += 1;
    }
    return [];
  }

  private blockId(index: unknown): string {
    return `${this.idPrefix}m${String(this.messages)}.${typeof index === 'number' ? String(index) : '0'}`;
  }

  private block(id: string, kind: Block['kind']): Block {
    const existing = this.blocks.get(id);
    if (existing !== undefined) {
      return existing;
    }
    const created: Block = { kind, length: 0, final: false };
    this.blocks.set(id, created);
    return created;
  }

  private update(update: unknown): ConversationEvent[] {
    if (!isRecord(update)) {
      return [];
    }
    const id = this.blockId(update['contentIndex']);
    switch (update['type']) {
      case 'text_delta':
        return this.delta(id, 'text', stringOf(update['delta']));
      case 'thinking_delta':
        return this.delta(id, 'reasoning', stringOf(update['delta']));
      case 'text_end':
        return this.final(id, 'text', stringOf(update['content']));
      case 'thinking_end':
        return this.final(id, 'reasoning', stringOf(update['content']));
      default:
        return [];
    }
  }

  private delta(id: string, kind: Block['kind'], text: string): ConversationEvent[] {
    const block = this.block(id, kind);
    const room = MAX_TEXT_CHARS - block.length;
    if (text === '' || room <= 0 || block.final) {
      return [];
    }
    const part = text.slice(0, room);
    block.length += part.length;
    return [kind === 'text' ? { type: 'text_delta', id, text: part } : { type: 'reasoning_delta', id, text: part }];
  }

  private final(id: string, kind: Block['kind'], content: string): ConversationEvent[] {
    const block = this.block(id, kind);
    if (block.final) {
      return [];
    }
    block.final = true;
    const { text, truncated } = cap(content, MAX_TEXT_CHARS);
    if (kind === 'reasoning' && text.trim() === '') {
      return [];
    }
    return [kind === 'text' ? { type: 'text_final', id, text, truncated } : { type: 'reasoning_final', id, text, truncated }];
  }

  private messageEnd(message: unknown): ConversationEvent[] {
    if (!isRecord(message)) {
      return [];
    }
    if (message['role'] === 'user') {
      this.messages += 1;
      const { text, truncated } = cap(textOfContent(message['content']), MAX_TEXT_CHARS);
      return [{ type: 'user_message', id: `${this.idPrefix}u${String(this.messages)}`, text, truncated }];
    }
    return message['role'] === 'assistant' ? this.assistantEnd(message) : [];
  }

  private assistantEnd(message: Raw): ConversationEvent[] {
    const events: ConversationEvent[] = [];
    const content = Array.isArray(message['content']) ? message['content'] : [];
    for (const [index, block] of content.entries()) {
      if (!isRecord(block)) {
        continue;
      }
      const id = this.blockId(index);
      if (block['type'] === 'text') {
        events.push(...this.final(id, 'text', stringOf(block['text'])));
      } else if (block['type'] === 'thinking') {
        events.push(...this.final(id, 'reasoning', stringOf(block['thinking'])));
      }
    }
    if (message['stopReason'] === 'error') {
      events.push({ type: 'error', code: 'AGENT_ERROR', message: cap(orElse(message['errorMessage'], 'The model call failed.'), MAX_RESULT_CHARS).text });
    }
    return events;
  }

  private toolStart(record: Raw): ConversationEvent[] {
    const name = orElse(record['toolName'], 'tool');
    return [{ type: 'tool_started', id: stringOf(record['toolCallId']), name, command: commandOf(name, record['args']), args: argsLine(record['args']) }];
  }

  private toolEnd(record: Raw): ConversationEvent[] {
    const { text, truncated } = resultText(record['result']);
    const duration = record['durationMs'];
    return [
      {
        type: 'tool_ended',
        id: stringOf(record['toolCallId']),
        name: orElse(record['toolName'], 'tool'),
        result: text,
        truncated,
        isError: record['isError'] === true,
        durationMs: typeof duration === 'number' && Number.isFinite(duration) ? Math.round(duration) : null,
      },
    ];
  }

  private other(record: Raw): ConversationEvent[] {
    switch (record['type']) {
      case 'auto_retry_start':
        return [{ type: 'notice', message: `The model call failed, retrying (${stringOf(record['errorMessage']).slice(0, MAX_ARGS_CHARS)}).` }];
      case 'auto_retry_end':
        return record['success'] === false ? [{ type: 'error', code: 'AGENT_ERROR', message: cap(orElse(record['finalError'], 'The model call failed.'), MAX_RESULT_CHARS).text }] : [];
      case 'compaction_start':
        return [{ type: 'notice', message: 'The agent is compacting the conversation.' }];
      case 'extension_error':
        return [{ type: 'notice', message: `An extension reported an error: ${stringOf(record['error']).slice(0, MAX_ARGS_CHARS)}` }];
      default:
        return [];
    }
  }
}
