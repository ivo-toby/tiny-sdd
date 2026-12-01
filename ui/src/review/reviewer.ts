import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ConversationEvent, ConversationFrame } from '../api/conversation-contract.js';
import type { AgentAnswer, ControllerHarness, ExitInfo, HarnessFactory } from '../conversations/harness.js';
import { Transcript } from '../conversations/transcript.js';
import { controllerEnv } from '../conversations/settings.js';
import { describeError, fail, ok, type Result } from '../result.js';
import type { EffectiveReviewer } from './settings.js';

/** Read-only: the reviewer can look at the project and nothing else. No bash, edit or write. */
export const REVIEWER_TOOLS = 'read,grep,find,ls';
const REVIEWER_AGENT = { name: 'reviewer', configKey: 'reviewer' };
const PRIVATE_DIR_MODE = 0o700;
const MS_PER_MINUTE = 60_000;
const MS_PER_SECOND = 1000;

export type ReviewStream = { readonly kind: 'frame'; readonly frame: ConversationFrame } | { readonly kind: 'closed' };
export type ReviewListener = (message: ReviewStream) => void;

export interface ReviewRunOptions {
  readonly factory: HarnessFactory;
  readonly projectPath: string;
  readonly sessionFile: string;
  readonly reviewer: EffectiveReviewer;
  /** The reviewer's system prompt addition, a file shipped with the UI. */
  readonly promptFile: string;
  readonly message: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly now: () => Date;
  /** Overrides the reviewer's own time limit; for tests. */
  readonly timeoutMs?: number;
}

function formatLimit(ms: number): string {
  return ms >= MS_PER_MINUTE ? `${String(Math.round(ms / MS_PER_MINUTE))} minutes` : `${String(Math.round(ms / MS_PER_SECOND))} seconds`;
}

/** Why a run ended without an answer. `stopped` is the operator's doing; everything else is a failure. */
export interface RunEnd {
  readonly stopped: boolean;
}

/**
 * One review: one Pi process with the read-only tools, one message, one answer. It keeps a transcript while it works, so a page
 * can watch it like a conversation.
 */
export class ReviewRun {
  readonly transcript = new Transcript();
  readonly listeners = new Set<ReviewListener>();
  private harness: ControllerHarness | undefined;
  private stopped = false;
  private timer: NodeJS.Timeout | undefined;
  private settle: ((aborted: boolean) => void) | undefined;
  private exit: ((info: ExitInfo) => void) | undefined;

  private readonly limitMs: number;

  constructor(private readonly options: ReviewRunOptions) {
    this.limitMs = options.timeoutMs ?? options.reviewer.timeoutMinutes * MS_PER_MINUTE;
  }

  get wasStopped(): boolean {
    return this.stopped;
  }

  /** Runs to the end; never rejects. The answer is the reviewer's last message in full. */
  async run(): Promise<Result<AgentAnswer>> {
    try {
      return await this.execute();
    } catch (error) {
      return fail('REVIEW_RUN_FAILED', `The review could not run: ${describeError(error)}`);
    } finally {
      clearTimeout(this.timer);
      await this.harness?.stop();
      this.close();
    }
  }

  /** The operator stopped it: the turn is aborted, the process ends and `run` answers `REVIEW_RUN_FAILED` with `stopped`. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.harness?.abort();
    this.settle?.(true);
  }

  private close(): void {
    for (const listener of [...this.listeners]) {
      listener({ kind: 'closed' });
    }
    this.listeners.clear();
  }

  private record(event: ConversationEvent): void {
    const frame = this.transcript.apply(event, this.options.now().toISOString());
    for (const listener of [...this.listeners]) {
      listener({ kind: 'frame', frame });
    }
    if (event.type === 'turn_settled') {
      this.settle?.(event.aborted);
    }
  }

  private async execute(): Promise<Result<AgentAnswer>> {
    const { options } = this;
    const { reviewer } = options;
    mkdirSync(dirname(options.sessionFile), { recursive: true, mode: PRIVATE_DIR_MODE });
    const harness = options.factory(
      {
        cwd: options.projectPath,
        sessionFile: options.sessionFile,
        settings: { piBin: reviewer.piBin, provider: reviewer.provider, model: reviewer.model, thinking: reviewer.thinking, skillPath: undefined },
        tools: REVIEWER_TOOLS,
        agent: REVIEWER_AGENT,
        promptFile: options.promptFile,
        env: controllerEnv(options.env, reviewer.envPassthrough),
      },
      {
        onEvent: (event) => {
          this.record(event);
        },
        onExit: (info) => {
          this.exit?.(info);
        },
      },
    );
    this.harness = harness;
    const started = await harness.start();
    if (!started.ok) {
      return started;
    }
    const outcome = this.waitForTurn(this.limitMs);
    const sent = await harness.send(options.message, 'prompt');
    if (!sent.ok) {
      return sent;
    }
    return this.finish(harness, await outcome);
  }

  private waitForTurn(timeoutMs: number): Promise<'settled' | 'aborted' | 'timeout' | ExitInfo> {
    return new Promise((resolve) => {
      this.timer = setTimeout(() => {
        resolve('timeout');
      }, timeoutMs);
      this.settle = (aborted) => {
        clearTimeout(this.timer);
        resolve(aborted ? 'aborted' : 'settled');
      };
      this.exit = (info) => {
        clearTimeout(this.timer);
        resolve(info);
      };
    });
  }

  private async finish(harness: ControllerHarness, outcome: 'settled' | 'aborted' | 'timeout' | ExitInfo): Promise<Result<AgentAnswer>> {
    if (this.stopped) {
      return fail('REVIEW_RUN_FAILED', 'The review was stopped.', { stopped: true });
    }
    if (outcome === 'timeout') {
      await harness.abort();
      return fail('REVIEW_RUN_FAILED', `The reviewer did not finish within ${formatLimit(this.limitMs)} and was stopped.`);
    }
    if (outcome === 'aborted') {
      return fail('REVIEW_RUN_FAILED', 'The reviewer was stopped before it answered.');
    }
    if (typeof outcome === 'object') {
      return fail('REVIEW_RUN_FAILED', `The reviewer process ended before it answered (${outcome.detail}).`);
    }
    const answer = await harness.lastAnswer();
    if (!answer.ok) {
      return fail('REVIEW_RUN_FAILED', `The reviewer's answer could not be read: ${answer.error.message}`);
    }
    const { stopReason } = answer.value;
    if (stopReason === 'error') {
      return fail('REVIEW_RUN_FAILED', 'The reviewer model call failed. See the transcript for the provider message.');
    }
    return stopReason === null || stopReason === 'stop' ? ok(answer.value) : fail('REVIEW_OUTPUT_INVALID', `The reviewer's answer ended with "${stopReason}", so it may be cut off.`);
  }
}
