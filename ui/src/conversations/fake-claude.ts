import type { Options, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { ClaudeQuery, ClaudeSdk } from './claude-harness.js';

/**
 * A stand-in for `@anthropic-ai/claude-agent-sdk`, for the unit tests: no process, no network, no model. It answers from a script
 * chosen by the words of the prompt (`tool`, `toolfail`, `error`, `slow`, `crash`, `nostream`, `empty`; anything else is echoed)
 * and records every `query` call so a test can read the options the harness passed.
 */
export interface FakeClaude extends ClaudeSdk {
  readonly calls: { readonly options: Options; readonly prompts: string[] }[];
  /** The messages `getSessionMessages` returns. */
  history: unknown[];
  /** Makes the next `initializationResult` reject with this text. */
  failInit: string | undefined;
  closed: number;
}

const SESSION = '11111111-2222-3333-4444-555555555555';

function textOf(message: SDKUserMessage): string {
  const { content } = message.message;
  return typeof content === 'string' ? content : '';
}

function streamText(id: string, text: string): unknown[] {
  return [
    { type: 'stream_event', event: { type: 'message_start', message: { id } } },
    { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text' } } },
    ...[...text.matchAll(/.{1,6}/gu)].map((part) => ({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part[0] } } })),
    { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
    { type: 'assistant', message: { id, content: [{ type: 'text', text }] } },
  ];
}

function result(text: string, extra: Record<string, unknown> = {}): unknown {
  return { type: 'result', subtype: 'success', is_error: false, result: text, stop_reason: 'end_turn', num_turns: 1, duration_ms: 12, total_cost_usd: 0.0123, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3, cache_creation_input_tokens: 2 }, ...extra };
}

function script(prompt: string): unknown[] {
  if (prompt.includes('toolfail')) {
    return [
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 'call-1', name: 'Bash', input: { command: 'exit 3' } }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call-1', content: 'boom', is_error: true }] } },
      ...streamText('m2', 'It failed.'),
      result('It failed.'),
    ];
  }
  if (prompt.includes('tool')) {
    return [
      { type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } } },
      { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Planning.' } } },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'thinking', thinking: 'Planning.' }] } },
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 'call-1', name: 'Bash', input: { command: 'echo hi' } }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call-1', content: [{ type: 'text', text: 'hi' }] }] } },
      ...streamText('m2', 'Done: hi'),
      result('Done: hi'),
    ];
  }
  if (prompt.includes('error')) {
    return [
      { type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 3 },
      { type: 'assistant', error: 'authentication_failed', message: { id: 'm1', content: [{ type: 'text', text: 'Invalid API key' }] } },
      result('Invalid API key', { subtype: 'success', is_error: true }),
    ];
  }
  if (prompt.includes('nostream')) {
    return [{ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'No stream here.' }] } }, result('No stream here.')];
  }
  if (prompt.includes('empty')) {
    return [result('', { stop_reason: 'max_tokens' })];
  }
  return [...streamText('m1', `Hello, you said: ${prompt}`), result(`Hello, you said: ${prompt}`)];
}

class FakeQuery implements ClaudeQuery {
  private readonly out: unknown[] = [];
  private wake: (() => void) | undefined;
  private ended = false;
  private interrupted: (() => void) | undefined;

  constructor(
    private readonly owner: FakeClaude,
    private readonly prompt: AsyncIterable<SDKUserMessage>,
    private readonly record: string[],
  ) {
    void this.read();
  }

  private push(message: unknown): void {
    this.out.push(message);
    this.notify();
  }

  private notify(): void {
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }

  private async read(): Promise<void> {
    for await (const message of this.prompt) {
      const text = textOf(message);
      this.record.push(text);
      await this.answer(text);
    }
    this.finish();
  }

  private async answer(text: string): Promise<void> {
    if (text.includes('crash')) {
      this.push(new Error('the fake agent crashed'));
      return;
    }
    if (text.includes('slow')) {
      this.push({ type: 'system', session_id: SESSION, subtype: 'init' });
      this.push({ type: 'stream_event', session_id: SESSION, event: { type: 'message_start', message: { id: 'slow1' } } });
      await new Promise<void>((resolve) => {
        this.interrupted = resolve;
      });
      this.push({ type: 'result', session_id: SESSION, subtype: 'error_during_execution', is_error: true, result: '', errors: ['interrupted'], usage: {} });
      return;
    }
    for (const message of script(text)) {
      this.push(typeof message === 'object' && message !== null ? { session_id: SESSION, ...message } : message);
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  }

  private finish(): void {
    this.ended = true;
    this.notify();
  }

  interrupt(): Promise<unknown> {
    this.interrupted?.();
    this.interrupted = undefined;
    return Promise.resolve(undefined);
  }

  initializationResult(): Promise<unknown> {
    return this.owner.failInit === undefined ? Promise.resolve({}) : Promise.reject(new Error(this.owner.failInit));
  }

  close(): void {
    this.owner.closed += 1;
    this.interrupted?.();
    this.finish();
  }

  [Symbol.asyncIterator](): AsyncIterator<unknown> {
    return {
      next: async (): Promise<IteratorResult<unknown>> => {
        for (;;) {
          const item = this.out.shift();
          if (item instanceof Error) {
            throw item;
          }
          if (item !== undefined) {
            return { value: item, done: false };
          }
          if (this.ended) {
            return { value: undefined, done: true };
          }
          await new Promise<void>((resolve) => {
            this.wake = resolve;
          });
        }
      },
    };
  }
}

export function createFakeClaude(): FakeClaude {
  const fake: FakeClaude = {
    calls: [],
    history: [],
    failInit: undefined,
    closed: 0,
    query: ({ prompt, options }) => {
      const prompts: string[] = [];
      fake.calls.push({ options, prompts });
      return new FakeQuery(fake, prompt, prompts);
    },
    getSessionMessages: () => Promise.resolve(fake.history),
  };
  return fake;
}
