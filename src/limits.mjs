// Worker run limits. Benchmarks and jev keep the pinned 10-minute / 100-call
// values they were measured with; real worker runs get their own defaults.
export const DEFAULT_TIMEOUT_MS = 600_000;
export const DEFAULT_MAX_TOOL_CALLS = 100;
export const DEFAULT_MAX_CHECK_RUNS = 12;
export const DEFAULT_RUN_TIMEOUT_MS = 3_600_000;
export const DEFAULT_RUN_MAX_TOOL_CALLS = 400;
// No new output from the model process and no running check for this long
// stops the run. A local Pi model prints each delta, so 15 minutes covers a long
// prompt. OpenCode prints a step only when it ends, so its silence is a whole
// response: 45 minutes. Neither default may exceed the run's timeoutMs.
export const DEFAULT_IDLE_MS = 900_000;
export const DEFAULT_OPENCODE_IDLE_MS = 2_700_000;
export function defaultIdleMs(type, timeoutMs = Number.POSITIVE_INFINITY) {
  return Math.min(type === 'opencode' ? DEFAULT_OPENCODE_IDLE_MS : DEFAULT_IDLE_MS, timeoutMs);
}
export const MAX_TIMEOUT_MS = 14_400_000;
export const MAX_TOOL_CALLS = 10_000;
export const MAX_CHECK_RUNS = 20;
// Profile ranges are the worker ranges: a profile may hold any value a worker may.
export const LIMIT_MAX = Object.freeze({
  timeoutMs: MAX_TIMEOUT_MS,
  firstWriteMs: MAX_TIMEOUT_MS,
  idleMs: MAX_TIMEOUT_MS,
  maxToolCalls: MAX_TOOL_CALLS,
  maxCheckRuns: MAX_CHECK_RUNS,
});
