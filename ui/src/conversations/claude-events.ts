import { isRecord } from '../result.js';
import type { ConversationEvent } from '../api/conversation-contract.js';
import { pageToolName } from './claude-tools.js';
import { cap, MAX_TEXT_CHARS } from './limits.js';
import { argsLine, commandOf, resultText } from './pi-events.js';

type Raw = Record<string, unknown>;

interface Block {
  readonly kind: 'text' | 'reasoning';
  text: string;
  length: number;
  final: boolean;
}

interface Tool {
  readonly name: string;
  readonly startedAt: number;
}

const TEXT_KINDS: Readonly<Record<string, Block['kind'] | undefined>> = { text: 'text', thinking: 'reasoning' };

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function blocksOf(content: unknown): Raw[] {
  return Array.isArray(content) ? content.filter(isRecord) : [];
}

/**
 * Turns the SDK's messages of one turn into the events the page shows. Text and reasoning stream from the partial messages
 * (`includePartialMessages`); the complete messages carry the tool calls, their results, and the text of a harness whose stream
 * had no partial messages. Messages of a subagent (`parent_tool_use_id`) are not shown.
 */
export class ClaudeEventNormalizer {
  private readonly numbers = new Map<string, number>();
  private readonly streamed = new Set<number>();
  private readonly ordinals = new Map<number, number>();
  private readonly blocks = new Map<string, Block>();
  private readonly tools = new Map<string, Tool>();
  private current = 0;
  private users = 0;
  private answer: { number: number; parts: string[] } = { number: 0, parts: [] };
  private failure: string | undefined;

  /** `idPrefix` keeps the block ids of one agent process apart from those of an earlier one in the same conversation. */
  constructor(
    private readonly idPrefix: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** The text of the last model message that had any: the answer when the turn's result carries none. */
  get lastText(): string {
    return this.answer.parts.join('\n');
  }

  /** The error code the SDK put on a model message of this turn (`authentication_failed`, `rate_limit`, ...). */
  get assistantError(): string | undefined {
    return this.failure;
  }

  /** A new turn starts: what was learned about the last one is dropped. */
  resetTurn(): void {
    this.failure = undefined;
    this.answer = { number: 0, parts: [] };
  }

  userMessage(text: string): ConversationEvent {
    this.users += 1;
    const capped = cap(text, MAX_TEXT_CHARS);
    return { type: 'user_message', id: `${this.idPrefix}u${String(this.users)}`, text: capped.text, truncated: capped.truncated };
  }

  push(message: unknown): ConversationEvent[] {
    if (!isRecord(message) || (message['parent_tool_use_id'] ?? null) !== null) {
      return [];
    }
    switch (message['type']) {
      case 'stream_event':
        return this.streamEvent(message['event']);
      case 'assistant':
        this.failure ??= typeof message['error'] === 'string' ? message['error'] : undefined;
        return this.assistant(message['message']);
      case 'user':
        return this.user(message['message']);
      case 'system':
        return this.system(message);
      default:
        return [];
    }
  }

  private numberOf(apiId: string): number {
    const known = this.numbers.get(apiId);
    if (known !== undefined) {
      return known;
    }
    const next = this.numbers.size + 1;
    this.numbers.set(apiId, next);
    return next;
  }

  private streamEvent(event: unknown): ConversationEvent[] {
    if (!isRecord(event)) {
      return [];
    }
    const index = typeof event['index'] === 'number' ? event['index'] : 0;
    switch (event['type']) {
      case 'message_start': {
        const message = event['message'];
        this.current = this.numberOf(isRecord(message) ? stringOf(message['id']) : '');
        this.streamed.add(this.current);
        return [];
      }
      case 'content_block_start':
        return this.blockStart(index, event['content_block']);
      case 'content_block_delta':
        return this.blockDelta(index, event['delta']);
      case 'content_block_stop':
        return this.blockStop(index);
      default:
        return [];
    }
  }

  private blockId(number: number, index: number): string {
    return `${this.idPrefix}m${String(number)}.${String(index)}`;
  }

  private blockStart(index: number, block: unknown): ConversationEvent[] {
    const type = isRecord(block) ? block['type'] : undefined;
    if (type === 'text' || type === 'thinking') {
      this.blocks.set(this.blockId(this.current, index), { kind: type === 'text' ? 'text' : 'reasoning', text: '', length: 0, final: false });
    }
    return [];
  }

  private blockDelta(index: number, delta: unknown): ConversationEvent[] {
    const id = this.blockId(this.current, index);
    const block = this.blocks.get(id);
    if (block === undefined || !isRecord(delta)) {
      return [];
    }
    const text = stringOf(block.kind === 'text' ? delta['text'] : delta['thinking']);
    block.text += text;
    const room = MAX_TEXT_CHARS - block.length;
    if (text === '' || room <= 0) {
      return [];
    }
    const part = text.slice(0, room);
    block.length += part.length;
    return [block.kind === 'text' ? { type: 'text_delta', id, text: part } : { type: 'reasoning_delta', id, text: part }];
  }

  private blockStop(index: number): ConversationEvent[] {
    const id = this.blockId(this.current, index);
    const block = this.blocks.get(id);
    if (block === undefined) {
      return [];
    }
    if (block.kind === 'text') {
      this.remember(this.current, block.text);
    }
    return this.final(id, block.kind, block.text);
  }

  private remember(number: number, text: string): void {
    if (text.trim() === '') {
      return;
    }
    if (this.answer.number !== number) {
      this.answer = { number, parts: [] };
    }
    this.answer.parts.push(text);
  }

  private final(id: string, kind: Block['kind'], content: string): ConversationEvent[] {
    const block = this.blocks.get(id) ?? { kind, text: content, length: 0, final: false };
    this.blocks.set(id, block);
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

  private assistant(message: unknown): ConversationEvent[] {
    if (!isRecord(message)) {
      return [];
    }
    const number = this.numberOf(stringOf(message['id']));
    const events: ConversationEvent[] = [];
    for (const block of blocksOf(message['content'])) {
      events.push(...this.assistantBlock(number, block));
    }
    return events;
  }

  private assistantBlock(number: number, block: Raw): ConversationEvent[] {
    if (block['type'] === 'tool_use') {
      return this.toolStart(block);
    }
    const kind = TEXT_KINDS[stringOf(block['type'])];
    if (kind === undefined || this.streamed.has(number)) {
      return [];
    }
    const ordinal = this.ordinals.get(number) ?? 0;
    this.ordinals.set(number, ordinal + 1);
    const text = stringOf(kind === 'text' ? block['text'] : block['thinking']);
    if (kind === 'text') {
      this.remember(number, text);
    }
    return this.final(this.blockId(number, ordinal), kind, text);
  }

  private toolStart(block: Raw): ConversationEvent[] {
    const id = stringOf(block['id']);
    if (this.tools.has(id)) {
      return [];
    }
    const name = pageToolName(stringOf(block['name']));
    this.tools.set(id, { name, startedAt: this.now() });
    return [{ type: 'tool_started', id, name, command: commandOf(name, block['input']), args: argsLine(block['input']) }];
  }

  private user(message: unknown): ConversationEvent[] {
    const events: ConversationEvent[] = [];
    for (const block of blocksOf(isRecord(message) ? message['content'] : undefined)) {
      if (block['type'] === 'tool_result') {
        events.push(this.toolEnd(block));
      }
    }
    return events;
  }

  private toolEnd(block: Raw): ConversationEvent {
    const id = stringOf(block['tool_use_id']);
    const tool = this.tools.get(id);
    const { text, truncated } = resultText({ content: block['content'] });
    return { type: 'tool_ended', id, name: tool?.name ?? 'tool', result: text, truncated, isError: block['is_error'] === true, durationMs: tool === undefined ? null : Math.max(0, this.now() - tool.startedAt) };
  }

  private system(message: Raw): ConversationEvent[] {
    if (message['subtype'] === 'api_retry') {
      return [{ type: 'notice', message: `The model call failed, retrying (attempt ${String(message['attempt'])} of ${String(message['max_retries'])}).` }];
    }
    return message['subtype'] === 'compact_boundary' ? [{ type: 'notice', message: 'The agent is compacting the conversation.' }] : [];
  }
}
