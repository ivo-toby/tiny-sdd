import { existsSync } from 'node:fs';
import type { ConversationEvent, ConversationFrame, ConversationSendData } from '../api/conversation-contract.js';
import { fail, ok, type Result } from '../result.js';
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

  constructor(private readonly deps: LiveDeps) {
    this.seeded = !existsSync(deps.sessionFile);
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

  async send(text: string): Promise<Result<ConversationSendData>> {
    const started = await this.ensureStarted();
    if (!started.ok) {
      return started;
    }
    const first = await this.deliver(text, this.busy ? 'steer' : 'prompt');
    // The turn can end while the steer is on its way; then the message starts a new one.
    const retry = !first.ok && !this.busy && first.error.code === 'CONTROLLER_COMMAND_FAILED';
    return retry ? this.deliver(text, 'prompt') : first;
  }

  async abort(): Promise<Result<boolean>> {
    if (this.harness?.alive !== true || !this.busy) {
      return ok(false);
    }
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
    await harness?.stop();
  }

  private async deliver(text: string, mode: 'prompt' | 'steer'): Promise<Result<ConversationSendData>> {
    const { harness } = this;
    if (harness?.alive !== true) {
      return fail('CONTROLLER_EXITED', 'The controlling agent is not running.');
    }
    const sent = await harness.send(text, mode);
    if (!sent.ok) {
      return sent;
    }
    if (sent.value !== 'handled') {
      this.busy = true;
    }
    this.deps.activity();
    this.armIdle();
    return ok({ mode });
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
    this.broadcast({ kind: 'frame', frame: this.transcript.apply(event, this.deps.now().toISOString()) });
    if (event.type === 'turn_settled') {
      this.deps.activity();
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
