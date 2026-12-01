const WINDOW_MS = 60_000;
const MAX_FAILURES = 5;
const MS_PER_SECOND = 1000;
const SWEEP_ABOVE = 1000;

export interface FailureLimiter {
  /** Seconds to wait when the address is over the limit, or 0 when it may try. */
  retryAfterSeconds(address: string): number;
  recordFailure(address: string): void;
}

export interface LimiterOptions {
  readonly now?: () => number;
  readonly windowMs?: number;
  readonly maxFailures?: number;
}

/** Failed attempts per address in a sliding window; successes are never recorded. */
export function createFailureLimiter(options: LimiterOptions = {}): FailureLimiter {
  const now = options.now ?? ((): number => Date.now());
  const windowMs = options.windowMs ?? WINDOW_MS;
  const maxFailures = options.maxFailures ?? MAX_FAILURES;
  const failures = new Map<string, number[]>();
  const recent = (address: string, at: number): number[] => {
    const kept = (failures.get(address) ?? []).filter((time) => at - time < windowMs);
    if (kept.length === 0) {
      failures.delete(address);
    } else {
      failures.set(address, kept);
    }
    return kept;
  };
  return {
    retryAfterSeconds(address) {
      const at = now();
      const kept = recent(address, at);
      const oldest = kept[0];
      if (kept.length < maxFailures || oldest === undefined) {
        return 0;
      }
      return Math.max(1, Math.ceil((oldest + windowMs - at) / MS_PER_SECOND));
    },
    recordFailure(address) {
      const at = now();
      if (failures.size > SWEEP_ABOVE) {
        for (const other of [...failures.keys()]) {
          recent(other, at);
        }
      }
      failures.set(address, [...recent(address, at), at]);
    },
  };
}
