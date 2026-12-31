import { isRecord } from '../result.js';
import type { TurnUsage } from './harness.js';

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Adds up what Pi stores on the assistant messages of one turn (`usage`: input, output, cacheRead, cacheWrite, cost.total). It sees every
 * message the turn ends, so a model call that Pi retried counts each time it reported tokens, and the messages of an earlier turn of a
 * resumed session are never seen. The sum is read after the turn, also when it failed or was stopped: what it used until then.
 */
export class PiUsageMeter {
  private input = 0;
  private output = 0;
  private cacheRead = 0;
  private cacheWrite = 0;
  private cost = 0;
  private seen = new Set<string>();

  /** Starts the count of a new turn. */
  reset(): void {
    this.input = 0;
    this.output = 0;
    this.cacheRead = 0;
    this.cacheWrite = 0;
    this.cost = 0;
    this.seen = new Set();
  }

  /** Reads one `message_end` record of the agent; anything else is ignored. */
  see(record: Readonly<Record<string, unknown>>): void {
    const message = record['type'] === 'message_end' ? record['message'] : undefined;
    const usage = isRecord(message) && message['role'] === 'assistant' ? message['usage'] : undefined;
    if (!isRecord(usage)) {
      return;
    }
    // A message that carries an id is counted once, however often it is announced.
    const id = isRecord(message) ? message['id'] : undefined;
    if (typeof id === 'string') {
      if (this.seen.has(id)) {
        return;
      }
      this.seen.add(id);
    }
    this.input += count(usage['input']);
    this.output += count(usage['output']);
    this.cacheRead += count(usage['cacheRead']);
    this.cacheWrite += count(usage['cacheWrite']);
    const cost = usage['cost'];
    this.cost += isRecord(cost) ? count(cost['total']) : 0;
  }

  /** Null when the model reported no tokens at all (unknown, not zero); the cost is null when the model priced nothing. */
  usage(): TurnUsage | null {
    if (this.input + this.output + this.cacheRead + this.cacheWrite === 0) {
      return null;
    }
    return { input: this.input, output: this.output, cacheRead: this.cacheRead, cacheWrite: this.cacheWrite, cacheObserved: this.cacheRead > 0 || this.cacheWrite > 0, reasoning: null, costUsd: this.cost > 0 ? this.cost : null };
  }
}
