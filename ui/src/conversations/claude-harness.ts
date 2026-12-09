import { randomBytes } from 'node:crypto';
import type { Options, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { describeError, fail, isRecord, ok, type Result } from '../result.js';
import type { ConversationEvent, ConversationItem } from '../api/conversation-contract.js';
import { ClaudeEventNormalizer } from './claude-events.js';
import { itemsFromSession } from './claude-history.js';
import { InputQueue } from './claude-input.js';
import { turnOutcome, type ClaudeTurnUsage } from './claude-outcome.js';
import { prepareClaude, type PreparedClaude } from './claude-prepare.js';
import { readSessionId, writeSessionId } from './claude-state.js';
import { CONTROLLER_NAMES, type AgentAnswer, type AgentNames, type ControllerHarness, type Disposition, type HarnessHandlers, type TurnUsage, type HarnessStartOptions } from './harness.js';

const START_TIMEOUT_MS = 60_000;
const ABORT_WAIT_MS = 15_000;
const STDERR_KEEP_CHARS = 2000;
const STDERR_SHOWN_CHARS = 300;
const ID_PREFIX_BYTES = 3;
const MS_PER_SECOND = 1000;

/** The part of the SDK's `Query` the harness uses; the real one fits it, so does a fake. */
export interface ClaudeQuery extends AsyncIterable<unknown> {
  interrupt(): Promise<unknown>;
  initializationResult(): Promise<unknown>;
  close(): void;
}

/** The part of `@anthropic-ai/claude-agent-sdk` the harness uses, so a test can hand it a fake. */
export interface ClaudeSdk {
  query(params: { readonly prompt: AsyncIterable<SDKUserMessage>; readonly options: Options }): ClaudeQuery;
  getSessionMessages(sessionId: string, options: { readonly dir: string }): Promise<readonly unknown[]>;
}

export interface ClaudeHarnessOptions {
  /** Loads the SDK; default: the installed package, loaded when the first agent starts. */
  readonly loadSdk?: () => Promise<ClaudeSdk>;
  readonly now?: () => number;
}

/** A `ControllerHarness` that also tells what its last turn used (#273 records it). */
export interface ClaudeControllerHarness extends ControllerHarness {
  /** What the last finished turn used, or null before the first one ends. */
  lastUsage(): ClaudeTurnUsage | null;
}

async function loadInstalledSdk(): Promise<ClaudeSdk> {
  const sdk = await import('@anthropic-ai/claude-agent-sdk');
  return { query: sdk.query, getSessionMessages: sdk.getSessionMessages };
}

/** The SDK counts cache reads and writes apart from input; zero everywhere means it reported nothing. */
function turnUsageOf(usage: ClaudeTurnUsage | null): TurnUsage | null {
  if (usage === null || usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheCreationTokens === 0) {
    return null;
  }
  return { input: usage.inputTokens, output: usage.outputTokens, cacheRead: usage.cacheReadTokens, cacheWrite: usage.cacheCreationTokens, reasoning: null, costUsd: usage.totalCostUsd !== null && usage.totalCostUsd > 0 ? usage.totalCostUsd : null };
}

class ClaudeHarness implements ClaudeControllerHarness {
  private query: ClaudeQuery | undefined;
  private sdk: ClaudeSdk | undefined;
  private prepared: PreparedClaude | undefined;
  private input = new InputQueue();
  private loop: Promise<void> = Promise.resolve();
  private exited = true;
  private stopping = false;
  private working = false;
  private aborting = false;
  private sessionId: string | undefined;
  private stderrTail = '';
  private held: string[] = [];
  private answer: AgentAnswer | undefined;
  private usage: ClaudeTurnUsage | null = null;
  private failure: string | undefined;
  private onSettled: (() => void) | undefined;
  private readonly events: ClaudeEventNormalizer;
  private readonly agent: AgentNames;

  constructor(
    private readonly options: HarnessStartOptions,
    private readonly handlers: HarnessHandlers,
    private readonly settings: ClaudeHarnessOptions,
  ) {
    this.agent = options.agent ?? CONTROLLER_NAMES;
    this.events = new ClaudeEventNormalizer(randomBytes(ID_PREFIX_BYTES).toString('hex'), settings.now);
  }

  get alive(): boolean {
    return !this.exited;
  }

  private get busy(): boolean {
    return this.working;
  }

  lastUsage(): ClaudeTurnUsage | null {
    return this.usage;
  }

  async start(): Promise<Result<void>> {
    this.sessionId = readSessionId(this.options.sessionFile);
    const prepared = prepareClaude(this.options, this.sessionId, (text) => {
      this.stderrTail = (this.stderrTail + text).slice(-STDERR_KEEP_CHARS);
    });
    if (!prepared.ok) {
      return prepared;
    }
    this.prepared = prepared.value;
    const begun = await this.begin(prepared.value);
    if (begun.ok) {
      for (const message of prepared.value.notices) {
        this.emit({ type: 'notice', message });
      }
      return begun;
    }
    await this.stop();
    return fail('CONTROLLER_START_FAILED', `The ${this.agent.name} did not start: ${begun.error.message}${this.stderrNote()}`);
  }

  private async begin(prepared: PreparedClaude): Promise<Result<void>> {
    try {
      this.sdk ??= await (this.settings.loadSdk ?? loadInstalledSdk)();
      this.input = new InputQueue();
      this.query = this.sdk.query({ prompt: this.input, options: prepared.options });
    } catch (error) {
      return fail('CONTROLLER_START_FAILED', describeError(error));
    }
    this.exited = false;
    this.stopping = false;
    this.loop = this.consume(this.query);
    return this.ready(this.query);
  }

  private async ready(query: ClaudeQuery): Promise<Result<void>> {
    let timer: NodeJS.Timeout | undefined;
    const outcome = await Promise.race([
      query.initializationResult().then((): Result<void> => ok(undefined), (error: unknown): Result<void> => fail('CONTROLLER_START_FAILED', describeError(error))),
      this.loop.then((): Result<void> => fail('CONTROLLER_START_FAILED', this.failure ?? 'it stopped')),
      new Promise<Result<void>>((resolve) => {
        timer = setTimeout(() => {
          resolve(fail('CONTROLLER_START_FAILED', `it did not answer within ${String(START_TIMEOUT_MS / MS_PER_SECOND)} seconds`));
        }, START_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
    return outcome;
  }

  send(text: string, mode: 'prompt' | 'steer'): Promise<Result<Disposition>> {
    return Promise.resolve(this.accept(text, mode));
  }

  private accept(text: string, mode: 'prompt' | 'steer'): Result<Disposition> {
    if (this.exited || this.query === undefined) {
      return fail('CONTROLLER_EXITED', `The ${this.agent.name} is not running.`);
    }
    if (this.working) {
      if (mode === 'prompt') {
        return fail('CONTROLLER_COMMAND_FAILED', `The ${this.agent.name} is still working on the last message.`);
      }
      // The SDK is given one message at a time: a steer waits here, and the caller sends it as the next turn when this one settles.
      this.held.push(text);
      return ok('queued');
    }
    this.working = true;
    this.aborting = false;
    this.events.resetTurn();
    this.emit({ type: 'turn_started' });
    this.emit(this.events.userMessage(text));
    this.input.push(text);
    return ok('started');
  }

  clearQueue(): Promise<Result<void>> {
    this.held = [];
    return Promise.resolve(ok(undefined));
  }

  async abort(): Promise<Result<void>> {
    this.held = [];
    if (!this.working || this.query === undefined) {
      return ok(undefined);
    }
    this.aborting = true;
    const settled = new Promise<void>((resolve) => {
      this.onSettled = resolve;
    });
    try {
      await this.query.interrupt();
    } catch (error) {
      return fail('CONTROLLER_COMMAND_FAILED', `The ${this.agent.name} could not be stopped: ${describeError(error)}`);
    }
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      settled,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ABORT_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
    if (this.busy) {
      this.finishTurn({ type: 'result', subtype: 'success', is_error: false, result: '' });
    }
    return ok(undefined);
  }

  async history(): Promise<Result<readonly ConversationItem[]>> {
    if (this.sessionId === undefined || this.sdk === undefined) {
      return ok([]);
    }
    try {
      return ok(itemsFromSession(await this.sdk.getSessionMessages(this.sessionId, { dir: this.options.cwd })));
    } catch (error) {
      return fail('CONTROLLER_COMMAND_FAILED', `The conversation could not be read: ${describeError(error)}`);
    }
  }

  lastAnswer(): Promise<Result<AgentAnswer>> {
    return Promise.resolve(this.answer === undefined ? fail('CONTROLLER_COMMAND_FAILED', `The ${this.agent.name} has said nothing.`) : ok(this.answer));
  }

  turnUsage(): Promise<Result<TurnUsage | null>> {
    return Promise.resolve(ok(turnUsageOf(this.usage)));
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.input.end();
    this.query?.close();
    await this.loop;
    this.prepared?.cleanup();
    this.prepared = undefined;
  }

  private async consume(query: ClaudeQuery): Promise<void> {
    try {
      for await (const message of query) {
        this.handle(message);
      }
    } catch (error) {
      this.failure = describeError(error);
    }
    this.exited = true;
    const detail = `${this.failure ?? 'the agent ended'}${this.stderrNote()}`;
    if (this.working) {
      this.answer = { text: '', stopReason: this.aborting ? 'aborted' : 'error', errorMessage: this.aborting ? null : detail.slice(0, STDERR_SHOWN_CHARS * 2) };
    }
    this.handlers.onExit({ unexpected: !this.stopping, detail });
  }

  private handle(message: unknown): void {
    if (!isRecord(message)) {
      return;
    }
    const id = message['session_id'];
    if (typeof id === 'string' && id !== this.sessionId) {
      this.sessionId = id;
      writeSessionId(this.options.sessionFile, id);
    }
    if (message['type'] === 'result') {
      this.finishTurn(message);
      return;
    }
    for (const event of this.events.push(message)) {
      this.emit(event);
    }
  }

  private finishTurn(result: Record<string, unknown>): void {
    if (!this.working) {
      return;
    }
    const outcome = turnOutcome(result, this.aborting, this.events.assistantError, this.events.lastText);
    this.working = false;
    this.aborting = false;
    this.answer = outcome.answer;
    // A turn that ended without the SDK's own result (it was cut off) has no numbers: unknown, not zero.
    this.usage = isRecord(result['usage']) ? outcome.usage : null;
    for (const event of outcome.events) {
      this.emit(event);
    }
    this.onSettled?.();
    this.onSettled = undefined;
  }

  private stderrNote(): string {
    const last = this.stderrTail.trim().split('\n').at(-1) ?? '';
    return last === '' ? '' : ` (it said: ${last.slice(0, STDERR_SHOWN_CHARS)})`;
  }

  private emit(event: ConversationEvent): void {
    this.handlers.onEvent(event);
  }
}

/** The harness for the Claude Agent SDK. */
export function createClaudeHarnessFactory(options: ClaudeHarnessOptions = {}): (start: HarnessStartOptions, handlers: HarnessHandlers) => ClaudeControllerHarness {
  return (start, handlers) => new ClaudeHarness(start, handlers, options);
}
