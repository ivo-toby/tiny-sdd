import type { Failure, Result } from '../result.js';
import { fail, ok } from '../result.js';
import type { RunCompleteData, RunEvent, RunEventsPage, RunProblemData } from '../tinysdd/types.js';

export const RUN_EVENTS_PAGE = 2000;
const DEFAULT_POLL_MS = 1500;
const DEFAULT_MAX_POLL_MS = 8000;
const BACKOFF_FACTOR = 1.5;
/** After this many failed reads in a row the subscribers are told once; polling goes on. */
const PROBLEM_AFTER = 3;
const GONE_CODES: readonly string[] = ['RUN_NOT_FOUND', 'RUN_OUTPUT_MISSING'];

export type ReadEvents = (projectPath: string, runId: string, after: number) => Promise<Result<RunEventsPage>>;

export interface RunStreamsOptions {
  readonly read: ReadEvents;
  /** Wait between reads while the run is active. Default 1500. */
  readonly pollMs?: number;
  /** The wait grows by half after each read that found nothing, up to this. Default 8000. */
  readonly maxPollMs?: number;
}

/** What a subscriber is sent; `complete` and `gone` are the last call (the run is over, or can no longer be read). */
export interface RunSink {
  event(event: RunEvent): void;
  problem(data: RunProblemData): void;
  complete(data: RunCompleteData): void;
  gone(failure: Failure): void;
}

export interface RunSubscription {
  close(): void;
}

export interface RunStreams {
  /**
   * Starts sending the events after `after` to the sink. Resolves when the
   * first read worked (events found so far are already sent) or failed.
   */
  subscribe(projectPath: string, runId: string, after: number, sink: RunSink): Promise<Result<RunSubscription>>;
  /** Runs that are being polled now. */
  pollerCount(): number;
}

interface Settings {
  readonly read: ReadEvents;
  readonly pollMs: number;
  readonly maxPollMs: number;
}

type Phase = 'catching-up' | 'live' | 'ended';
const ENDED: Phase = 'ended';
const CATCHING_UP: Phase = 'catching-up';
const LIVE: Phase = 'live';

class Subscriber {
  private phase: Phase = CATCHING_UP;
  /** Index of the last event sent to the sink. */
  sent: number;
  private readonly held: RunEvent[] = [];
  private heldComplete: RunCompleteData | undefined;

  constructor(
    readonly sink: RunSink,
    after: number,
  ) {
    this.sent = after;
  }

  isEnded(): boolean {
    return this.phase === ENDED;
  }

  /** The run completed (or the consumer left): nothing more is sent. */
  end(): void {
    this.phase = ENDED;
  }

  push(event: RunEvent): void {
    if (this.phase === CATCHING_UP) {
      this.held.push(event);
    } else if (this.phase === LIVE) {
      this.send(event);
    }
  }

  send(event: RunEvent): void {
    if (event.index > this.sent && this.phase !== ENDED) {
      this.sent = event.index;
      this.sink.event(event);
    }
  }

  finish(data: RunCompleteData): void {
    if (this.phase === CATCHING_UP) {
      this.heldComplete = data;
    } else if (this.phase === LIVE) {
      this.phase = ENDED;
      this.sink.complete(data);
    }
  }

  /** Sends what arrived during the catch-up and goes live; true when the run had completed meanwhile. */
  goLive(): boolean {
    if (this.phase === ENDED) {
      return true;
    }
    this.phase = LIVE;
    for (const event of this.held.splice(0)) {
      this.send(event);
    }
    if (this.heldComplete !== undefined) {
      this.phase = ENDED;
      this.sink.complete(this.heldComplete);
      return true;
    }
    return false;
  }
}

class Poller {
  readonly subscribers = new Set<Subscriber>();
  private cursor: number;
  private delay: number;
  private failures = 0;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(
    private readonly target: { readonly projectPath: string; readonly runId: string; readonly after: number },
    private readonly options: Settings,
    private readonly onStop: () => void,
  ) {
    this.cursor = target.after;
    this.delay = options.pollMs;
    this.schedule();
  }

  add(subscriber: Subscriber): void {
    this.subscribers.add(subscriber);
  }

  remove(subscriber: Subscriber): void {
    this.subscribers.delete(subscriber);
    if (this.subscribers.size === 0) {
      this.stop();
    }
  }

  stop(): void {
    if (!this.stopped) {
      this.stopped = true;
      clearTimeout(this.timer);
      this.onStop();
    }
  }

  private schedule(): void {
    this.timer = setTimeout(() => void this.tick(), this.delay);
    this.timer.unref();
  }

  private async tick(): Promise<void> {
    const page = await this.options.read(this.target.projectPath, this.target.runId, this.cursor);
    if (this.stopped) {
      return;
    }
    if (!page.ok) {
      this.failed(page.error);
      return;
    }
    this.failures = 0;
    for (const event of page.value.events) {
      for (const subscriber of [...this.subscribers]) {
        subscriber.push(event);
      }
    }
    this.cursor = page.value.nextCursor;
    if (page.value.complete) {
      this.complete(page.value);
      return;
    }
    this.delay = page.value.events.length > 0 ? this.options.pollMs : Math.min(this.options.maxPollMs, this.delay * BACKOFF_FACTOR);
    if (page.value.hasMore) {
      this.delay = 0;
    }
    this.schedule();
  }

  private complete(page: RunEventsPage): void {
    const data: RunCompleteData = { runId: page.runId, outcome: page.outcome };
    for (const subscriber of [...this.subscribers]) {
      subscriber.finish(data);
      if (subscriber.isEnded()) {
        this.subscribers.delete(subscriber);
      }
    }
    this.stop();
  }

  private failed(failure: Failure): void {
    if (GONE_CODES.includes(failure.code)) {
      for (const subscriber of [...this.subscribers]) {
        subscriber.end();
        subscriber.sink.gone(failure);
      }
      this.subscribers.clear();
      this.stop();
      return;
    }
    this.failures += 1;
    if (this.failures === PROBLEM_AFTER) {
      for (const subscriber of this.subscribers) {
        subscriber.sink.problem({ code: failure.code, message: failure.message });
      }
    }
    this.delay = Math.min(this.options.maxPollMs, Math.max(this.delay, this.options.pollMs) * BACKOFF_FACTOR);
    this.schedule();
  }
}

class Streams implements RunStreams {
  private readonly pollers = new Map<string, Poller>();
  private readonly settings: Settings;

  constructor(options: RunStreamsOptions) {
    this.settings = { read: options.read, pollMs: options.pollMs ?? DEFAULT_POLL_MS, maxPollMs: options.maxPollMs ?? DEFAULT_MAX_POLL_MS };
  }

  pollerCount(): number {
    return this.pollers.size;
  }

  async subscribe(projectPath: string, runId: string, after: number, sink: RunSink): Promise<Result<RunSubscription>> {
    const key = `${projectPath}\0${runId}`;
    const subscriber = new Subscriber(sink, after);
    // Attached before the catch-up read, so an event the poller finds meanwhile is held, not lost.
    const poller = this.pollers.get(key) ?? this.open(key, projectPath, runId, after);
    poller.add(subscriber);
    const caught = await this.catchUp(projectPath, runId, subscriber);
    if (!caught.ok) {
      poller.remove(subscriber);
      return caught;
    }
    if (caught.value === 'complete' || subscriber.goLive()) {
      poller.remove(subscriber);
    }
    return ok({
      close: () => {
        subscriber.end();
        poller.remove(subscriber);
      },
    });
  }

  private open(key: string, projectPath: string, runId: string, after: number): Poller {
    const poller = new Poller({ projectPath, runId, after }, this.settings, () => {
      if (this.pollers.get(key) === poller) {
        this.pollers.delete(key);
      }
    });
    this.pollers.set(key, poller);
    return poller;
  }

  private async catchUp(projectPath: string, runId: string, subscriber: Subscriber): Promise<Result<'live' | 'complete'>> {
    while (!subscriber.isEnded()) {
      const page = await this.settings.read(projectPath, runId, subscriber.sent);
      if (!page.ok) {
        return fail(page.error.code, page.error.message);
      }
      const { events, hasMore, complete, outcome } = page.value;
      for (const event of events) {
        subscriber.send(event);
      }
      if (complete) {
        if (!subscriber.isEnded()) {
          subscriber.end();
          subscriber.sink.complete({ runId: page.value.runId, outcome });
        }
        return ok('complete');
      }
      if (!hasMore) {
        return ok('live');
      }
    }
    return ok('complete');
  }
}

export function createRunStreams(options: RunStreamsOptions): RunStreams {
  return new Streams(options);
}
