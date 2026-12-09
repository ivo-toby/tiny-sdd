import { randomBytes } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { describeError, errnoCode, fail, isRecord, ok, type Result } from '../result.js';
import type { ConversationEvent, ConversationItem } from '../api/conversation-contract.js';
import { CONTROLLER_NAMES, type AgentAnswer, type AgentNames, type ControllerHarness, type Disposition, type ExitInfo, type HarnessFactory, type HarnessHandlers, type HarnessStartOptions, type TurnUsage } from './harness.js';
import { LineSplitter } from './jsonl.js';
import { piArguments } from './pi-args.js';
import { PiEventNormalizer, textOfContent } from './pi-events.js';
import { itemsFromMessages } from './pi-history.js';
import { PiUsageMeter } from './pi-usage.js';

const MAX_LINE_CHARS = 16_777_216;
const STDERR_KEEP_CHARS = 2000;
const STDERR_SHOWN_CHARS = 300;
const START_TIMEOUT_MS = 60_000;
const COMMAND_TIMEOUT_MS = 30_000;
const ABORT_TIMEOUT_MS = 60_000;
const HISTORY_TIMEOUT_MS = 30_000;
const DEFAULT_GRACE_MS = 5000;
/** The reviewer's answer is parsed whole, so it is read in full, up to this size. */
const MAX_ANSWER_CHARS = 1_048_576;
const MAX_ERROR_CHARS = 600;
const ID_PREFIX_BYTES = 3;
const MS_PER_SECOND = 1000;
const DIALOG_METHODS = ['select', 'confirm', 'input', 'editor'];

export interface PiHarnessOptions {
  /** How long an orderly stop may take before the process group is killed. Default 5000. */
  readonly graceMs?: number;
}

interface Pending {
  readonly resolve: (result: Result<unknown>) => void;
  readonly timer: NodeJS.Timeout;
}

class PiHarness implements ControllerHarness {
  private child: ChildProcess | undefined;
  private exited = true;
  private stopping = false;
  private stderrTail = '';
  private counter = 0;
  private readonly pending = new Map<string, Pending>();
  private readonly splitter = new LineSplitter(MAX_LINE_CHARS);
  private readonly events = new PiEventNormalizer(randomBytes(ID_PREFIX_BYTES).toString('hex'));
  private closed: Promise<void> = Promise.resolve();
  private readonly meter = new PiUsageMeter();
  private readonly agent: AgentNames;

  constructor(
    private readonly options: HarnessStartOptions,
    private readonly handlers: HarnessHandlers,
    private readonly graceMs: number,
  ) {
    this.agent = options.agent ?? CONTROLLER_NAMES;
  }

  get alive(): boolean {
    return !this.exited;
  }

  async start(): Promise<Result<void>> {
    const spawned = await this.spawnChild();
    if (!spawned.ok) {
      return spawned;
    }
    const hello = await this.request({ type: 'get_state' }, START_TIMEOUT_MS);
    if (hello.ok) {
      return ok(undefined);
    }
    await this.stop();
    return fail('CONTROLLER_START_FAILED', `The ${this.agent.name} did not start: ${hello.error.message}${this.stderrNote()}`);
  }

  async send(text: string, mode: 'prompt' | 'steer'): Promise<Result<Disposition>> {
    if (mode === 'prompt') {
      this.meter.reset();
    }
    const reply = await this.request(mode === 'steer' ? { type: 'prompt', message: text, streamingBehavior: 'steer' } : { type: 'prompt', message: text }, COMMAND_TIMEOUT_MS);
    if (!reply.ok) {
      return reply;
    }
    const disposition = isRecord(reply.value) ? reply.value['disposition'] : undefined;
    return ok(disposition === 'queued' || disposition === 'handled' ? disposition : 'started');
  }

  async clearQueue(): Promise<Result<void>> {
    const done = await this.request({ type: 'clear_queue' }, COMMAND_TIMEOUT_MS);
    return done.ok ? ok(undefined) : done;
  }

  async abort(): Promise<Result<void>> {
    await this.clearQueue();
    const done = await this.request({ type: 'abort' }, ABORT_TIMEOUT_MS);
    return done.ok ? ok(undefined) : done;
  }

  async history(): Promise<Result<readonly ConversationItem[]>> {
    const reply = await this.request({ type: 'get_messages' }, HISTORY_TIMEOUT_MS);
    if (!reply.ok) {
      return reply;
    }
    const messages = isRecord(reply.value) ? reply.value['messages'] : undefined;
    return ok(Array.isArray(messages) ? itemsFromMessages(messages) : []);
  }

  async lastAnswer(): Promise<Result<AgentAnswer>> {
    const reply = await this.request({ type: 'get_messages' }, HISTORY_TIMEOUT_MS);
    if (!reply.ok) {
      return reply;
    }
    const messages = isRecord(reply.value) ? reply.value['messages'] : undefined;
    const list: unknown[] = Array.isArray(messages) ? messages : [];
    const last = list.findLast((message) => isRecord(message) && message['role'] === 'assistant');
    if (!isRecord(last)) {
      return fail('CONTROLLER_COMMAND_FAILED', `The ${this.agent.name} has said nothing.`);
    }
    const stop = last['stopReason'];
    const said = last['errorMessage'];
    return ok({ text: textOfContent(last['content']).slice(0, MAX_ANSWER_CHARS), stopReason: typeof stop === 'string' ? stop : null, errorMessage: typeof said === 'string' && said.trim() !== '' ? said.trim().slice(0, MAX_ERROR_CHARS) : null });
  }

  turnUsage(): Promise<Result<TurnUsage | null>> {
    return Promise.resolve(ok(this.meter.usage()));
  }

  stop(): Promise<void> {
    const { child } = this;
    if (child === undefined || this.exited) {
      return Promise.resolve();
    }
    this.stopping = true;
    child.stdin?.end();
    this.signal('SIGTERM');
    const killer = setTimeout(() => {
      this.signal('SIGKILL');
    }, this.graceMs);
    killer.unref();
    return this.closed.then(() => {
      clearTimeout(killer);
    });
  }

  private signal(name: NodeJS.Signals): void {
    const pid = this.child?.pid;
    if (pid === undefined) {
      return;
    }
    try {
      // The child leads its own process group, so a tool it started goes down with it.
      process.kill(-pid, name);
    } catch {
      // Already gone.
    }
  }

  private stderrNote(): string {
    const last = this.stderrTail.trim().split('\n').at(-1) ?? '';
    return last === '' ? '' : ` (it said: ${last.slice(0, STDERR_SHOWN_CHARS)})`;
  }

  private spawnChild(): Promise<Result<void>> {
    const { settings } = this.options;
    return new Promise((resolve) => {
      const child = spawn(settings.piBin, piArguments(this.options), { cwd: this.options.cwd, env: { ...this.options.env }, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
      this.child = child;
      this.exited = false;
      this.closed = new Promise((done) => {
        child.once('close', (code: number | null, signal: NodeJS.Signals | null) => {
          this.onClose(code, signal);
          done();
        });
      });
      child.once('error', (error: Error) => {
        this.exited = true;
        resolve(this.spawnFailure(error, settings.piBin));
      });
      child.once('spawn', () => {
        this.attach(child);
        resolve(ok(undefined));
      });
    });
  }

  private spawnFailure(error: Error, bin: string): Result<void> {
    if (errnoCode(error) === 'ENOENT') {
      return fail('CONTROLLER_BINARY_NOT_FOUND', `The Pi binary "${bin}" was not found. Set "${this.agent.configKey}.piBin" in the daemon config to its absolute path, or put it on the PATH of the daemon.`);
    }
    return fail('CONTROLLER_START_FAILED', `The Pi binary "${bin}" could not be started: ${describeError(error)}`);
  }

  private attach(child: ChildProcess): void {
    child.stdout?.on('data', (chunk: Buffer) => {
      this.onData(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-STDERR_KEEP_CHARS);
    });
    // A write to a dead process must not crash the daemon.
    child.stdin?.on('error', () => undefined);
  }

  private onData(chunk: Buffer): void {
    const { lines, overflow } = this.splitter.push(chunk);
    if (overflow > 0) {
      this.emit({ type: 'notice', message: 'The agent sent a record that was too large to read and it was dropped.' });
    }
    for (const line of lines) {
      this.onLine(line);
    }
  }

  private onLine(line: string): void {
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(record)) {
      return;
    }
    if (record['type'] === 'response') {
      this.onResponse(record);
    } else if (record['type'] === 'extension_ui_request') {
      this.onDialog(record);
    } else {
      this.meter.see(record);
      for (const event of this.events.push(record)) {
        this.emit(event);
      }
    }
  }

  private onResponse(record: Record<string, unknown>): void {
    const id = record['id'];
    const entry = typeof id === 'string' ? this.pending.get(id) : undefined;
    if (typeof id !== 'string' || entry === undefined) {
      return;
    }
    this.pending.delete(id);
    clearTimeout(entry.timer);
    const reason = typeof record['error'] === 'string' ? record['error'] : 'the agent refused the command';
    entry.resolve(record['success'] === true ? ok(record['data']) : fail('CONTROLLER_COMMAND_FAILED', reason.slice(0, STDERR_SHOWN_CHARS)));
  }

  /** A dialog blocks the agent until it is answered; there is nobody to ask, so it is cancelled. */
  private onDialog(record: Record<string, unknown>): void {
    const { id, method } = record;
    if (typeof id !== 'string' || typeof method !== 'string' || !DIALOG_METHODS.includes(method)) {
      return;
    }
    this.write({ type: 'extension_ui_response', id, cancelled: true });
    this.emit({ type: 'notice', message: `The agent asked for input through an extension (${method}). The request was cancelled.` });
  }

  private emit(event: ConversationEvent): void {
    this.handlers.onEvent(event);
  }

  private write(command: Record<string, unknown>): boolean {
    const stdin = this.child?.stdin;
    if (this.exited || !stdin || stdin.destroyed || !stdin.writable) {
      return false;
    }
    stdin.write(`${JSON.stringify(command)}\n`);
    return true;
  }

  private request(command: Record<string, unknown>, timeoutMs: number): Promise<Result<unknown>> {
    return new Promise((resolve) => {
      this.counter += 1;
      const id = `r${String(this.counter)}`;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve(fail('CONTROLLER_COMMAND_FAILED', `The agent did not answer ${String(command['type'])} within ${String(timeoutMs / MS_PER_SECOND)} seconds.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      if (!this.write({ ...command, id })) {
        this.pending.delete(id);
        clearTimeout(timer);
        resolve(fail('CONTROLLER_EXITED', `The ${this.agent.name} is not running.`));
      }
    });
  }

  private onClose(code: number | null, signal: NodeJS.Signals | null): void {
    this.exited = true;
    const rest = this.splitter.end();
    if (rest !== undefined) {
      this.onLine(rest);
    }
    const how = signal === null ? `exit code ${String(code)}` : `signal ${signal}`;
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.resolve(fail('CONTROLLER_EXITED', `The ${this.agent.name} stopped (${how})${this.stderrNote()}.`));
    }
    const info: ExitInfo = { unexpected: !this.stopping, detail: `${how}${this.stderrNote()}` };
    this.handlers.onExit(info);
  }
}

/** The harness for `pi --mode rpc`. */
export function createPiHarnessFactory(options: PiHarnessOptions = {}): HarnessFactory {
  return (startOptions, handlers) => new PiHarness(startOptions, handlers, options.graceMs ?? DEFAULT_GRACE_MS);
}
