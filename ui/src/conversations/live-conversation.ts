import type { ConversationEvent, ConversationFrame, ConversationSendData } from '../api/conversation-contract.js';
import { fail, ok, type Result } from '../result.js';
import { sessionExists } from './claude-state.js';
import type { ControllerHarness, ExitInfo, HarnessFactory, HarnessStartOptions } from './harness.js';
import { Transcript } from './transcript.js';

export type StreamMessage =
  | { readonly kind: 'frame'; readonly frame: ConversationFrame }
  | { readonly kind: 'resync' }
  | { readonly kind: 'closed'; readonly reason: 'deleted' | 'shutdown' };

export type Listener = (message: StreamMessage) => void;

export interface LiveDeps {
  readonly factory: HarnessFactory;
  readonly now: () => Date;
  readonly idleMs: number;
  readonly sessionFile: string;
  /** Settings, skill check and process cap, checked right before a process starts. */
  readonly prepare: () => Result<HarnessStartOptions>;
  /** A turn ended or a message was accepted: the index stamps the activity. */
  readonly activity: () => void;
  /** The process is gone; the owner may forget this record when nobody listens. */
  readonly released: () => void;
}

/** One conversation held in memory: its transcript, its listeners and (at times) its agent process. */
export class LiveConversation {
  readonly transcript = new Transcript();
  readonly listeners = new Set<Listener>();
  seeded: boolean;
  busy = false;
  historyError: { readonly code: string; readonly message: string } | null = null;
  private harness: ControllerHarness | undefined;
  private starting: Promise<Result<void>> | undefined;
  private generation = 0;
  private idleTimer: NodeJS.Timeout | undefined;
  /** Messages Pi accepted into its queue while a turn ran and has not shown as user messages yet. */
  private queued: string[] = [];

  constructor(private readonly deps: LiveDeps) {
    this.seeded = !sessionExists(deps.sessionFile);
  }

  /** True while a process runs or is starting; it counts against the cap. */
  get hasProcess(): boolean {
    return this.harness !== undefined;
  }

  get running(): boolean {
    return this.harness?.alive === true;
  }

  broadcast(message: StreamMessage): void {
    for (const listener of this.listeners) {
      listener(message);
    }
  }

  ensureStarted(): Promise<Result<void>> {
    if (this.harness?.alive === true) {
      return Promise.resolve(ok(undefined));
    }
    this.starting ??= this.start().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  /**
   * Pi decides whether the message starts a turn or joins the running one; the daemon's own `busy` flag is
   * never consulted, because it can be a moment behind. A message that joined a turn which then ends without
   * reading it is sent again as a prompt (`flushQueued`), and a refusal is returned to the caller.
   */
  async send(text: string): Promise<Result<ConversationSendData>> {
    const started = await this.ensureStarted();
    if (!started.ok) {
      return started;
    }
    return this.deliver(text);
  }

  async abort(): Promise<Result<boolean>> {
    if (this.harness?.alive !== true || !this.busy) {
      return ok(false);
    }
    this.queued = [];
    const stopped = await this.harness.abort();
    return stopped.ok ? ok(true) : stopped;
  }

  /** Stops the process (idle, delete or daemon shutdown) and forgets it; the transcript stays. */
  async stop(): Promise<void> {
    const { harness } = this;
    this.generation += 1;
    this.harness = undefined;
    clearTimeout(this.idleTimer);
    this.busy = false;
    this.queued = [];
    await harness?.stop();
  }

  private async deliver(text: string): Promise<Result<ConversationSendData>> {
    const { harness } = this;
    if (harness?.alive !== true) {
      return fail('CONTROLLER_EXITED', 'The controlling agent is not running.');
    }
    const sent = await harness.send(text, 'steer');
    if (!sent.ok) {
      return sent;
    }
    if (sent.value === 'queued') {
      this.queued.push(text);
    } else if (sent.value === 'started') {
      this.busy = true;
    }
    this.deps.activity();
    this.armIdle();
    return ok({ mode: sent.value === 'queued' ? 'steer' : 'prompt' });
  }

  /** The turn ended: what Pi still holds was never read by it, so it is dropped there and sent as the next prompt. */
  private async flushQueued(): Promise<void> {
    const texts = this.queued;
    this.queued = [];
    const { harness } = this;
    if (texts.length === 0 || harness?.alive !== true) {
      return;
    }
    await harness.clearQueue();
    const sent = await this.deliver(texts.join('\n\n'));
    if (!sent.ok) {
      this.record({ type: 'error', code: sent.error.code, message: `A message sent while the agent was finishing could not be delivered: ${sent.error.message}` });
    }
  }

  private async start(): Promise<Result<void>> {
    const prepared = this.deps.prepare();
    if (!prepared.ok) {
      return prepared;
    }
    this.generation += 1;
    const generation = this.generation;
    const harness = this.deps.factory(prepared.value, {
      onEvent: (event) => {
        if (generation === this.generation) {
          this.record(event);
        }
      },
      onExit: (info) => {
        if (generation === this.generation) {
          this.exited(info);
        }
      },
    });
    this.harness = harness;
    const started = await harness.start();
    if (!started.ok) {
      if (this.harness === harness) {
        this.harness = undefined;
      }
      return started;
    }
    await this.loadHistory(harness);
    this.armIdle();
    return ok(undefined);
  }

  private async loadHistory(harness: ControllerHarness): Promise<void> {
    if (this.seeded) {
      return;
    }
    const history = await harness.history();
    if (history.ok) {
      this.transcript.seed(history.value);
      this.seeded = true;
      this.historyError = null;
      this.broadcast({ kind: 'resync' });
    } else {
      this.historyError = { code: history.error.code, message: history.error.message };
    }
  }

  private record(event: ConversationEvent): void {
    if (event.type === 'turn_started') {
      this.busy = true;
    }
    if (event.type === 'turn_settled') {
      this.busy = false;
    }
    if (event.type === 'user_message') {
      const read = this.queued.indexOf(event.text);
      if (read >= 0) {
        this.queued.splice(read, 1);
      }
    }
    this.broadcast({ kind: 'frame', frame: this.transcript.apply(event, this.deps.now().toISOString()) });
    if (event.type === 'turn_settled') {
      this.deps.activity();
      if (event.aborted) {
        this.queued = [];
      }
      void this.flushQueued();
    }
    this.armIdle();
  }

  private exited(info: ExitInfo): void {
    this.harness = undefined;
    clearTimeout(this.idleTimer);
    if (info.unexpected) {
      this.record({ type: 'error', code: 'CONTROLLER_EXITED', message: `The controlling agent stopped (${info.detail}). Send a message to start it again.` });
    }
    if (this.busy || this.transcript.isWorking) {
      this.record({ type: 'turn_settled', aborted: true });
    }
    this.busy = false;
    this.queued = [];
    this.deps.released();
  }

  private armIdle(): void {
    clearTimeout(this.idleTimer);
    if (this.harness === undefined) {
      return;
    }
    this.idleTimer = setTimeout(() => {
      if (this.busy) {
        this.armIdle();
      } else {
        void this.stop().then(this.deps.released);
      }
    }, this.deps.idleMs);
    this.idleTimer.unref();
  }
}
