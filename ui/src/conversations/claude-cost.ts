import type { ClaudeTurnUsage } from './claude-outcome.js';
import { readSessionCost, readSessionId, writeSessionCost } from './claude-state.js';

/**
 * Turns the SDK's running cost into the cost of one turn. `total_cost_usd` on a result is what the whole session has cost so far, and a
 * resumed session goes on from the total its transcript saved; the daemon wants what each turn added. The total after the last turn is
 * kept beside the session id, so a later harness of the same session knows where it starts.
 *
 * A session that was begun before this total was kept has an unknown start: its first turn gets no cost, not the whole session's.
 * A total below the one kept means the SDK started counting again (a new session, or a transcript without a total); the turn then cost
 * that total.
 */
export class ClaudeCostMeter {
  private before: number | undefined;

  constructor(private readonly sessionFile: string) {
    this.before = readSessionId(sessionFile) === undefined ? 0 : readSessionCost(sessionFile);
  }

  /** The usage of the turn that just ended, with the cost of that turn alone. */
  turn(usage: ClaudeTurnUsage): ClaudeTurnUsage {
    const total = usage.totalCostUsd;
    if (total === null) {
      return usage;
    }
    const before = this.before;
    this.before = total;
    writeSessionCost(this.sessionFile, total);
    if (before === undefined) {
      return { ...usage, turnCostUsd: null };
    }
    return { ...usage, turnCostUsd: total >= before ? total - before : total };
  }
}
