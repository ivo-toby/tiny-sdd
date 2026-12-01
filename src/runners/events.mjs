// Helpers shared by the runners' normalizeEvent members. No imports from the
// runners, so each runner can use them without a cycle.
export const EVENT_TEXT_LIMIT = 4000;

export function boundText(value, limit = EVENT_TEXT_LIMIT) {
  const text = typeof value === 'string' ? value : '';
  return text.length > limit ? { text: text.slice(0, limit), truncated: true } : { text, truncated: false };
}

export function isoTime(value) {
  if (typeof value === 'string' && value !== '' && !Number.isNaN(Date.parse(value))) return new Date(value).toISOString();
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  return null;
}

function checkResponse(candidate) {
  let value = candidate;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  return value && typeof value === 'object' && Array.isArray(value.results) ? value : null;
}

/**
 * One check_run event per check the run_checks tool reported, or null when the
 * tool output is not a check response (an error result, for example).
 */
export function checkRunEvents(candidates, time) {
  for (const candidate of candidates) {
    const response = checkResponse(candidate);
    if (!response) continue;
    return response.results.filter((entry) => entry && typeof entry === 'object').map((entry) => ({
      time,
      kind: 'check_run',
      checkId: typeof entry.checkId === 'string' ? entry.checkId : null,
      run: Number.isInteger(entry.run) ? entry.run : null,
      exitCode: Number.isInteger(entry.exitCode) ? entry.exitCode : null,
      timedOut: entry.timedOut === true,
      passed: entry.exitCode === 0 && entry.timedOut !== true && !entry.signal,
      ...boundText(entry.tail),
    }));
  }
  return null;
}

export function toolPath(input) {
  for (const key of ['path', 'filePath', 'file_path']) if (typeof input?.[key] === 'string') return input[key];
  return null;
}

export function usageEvent(time, { input, output, reasoning, totalTokens }) {
  const count = (value) => (Number.isFinite(value) ? value : null);
  return { time, kind: 'usage', input: count(input), output: count(output), reasoning: count(reasoning), totalTokens: count(totalTokens) };
}
