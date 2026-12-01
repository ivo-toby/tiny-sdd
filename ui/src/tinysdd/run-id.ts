const RUN_START = /^worker-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-/u;

/** The run id carries the start: `worker-2026-12-01T10-00-05-000Z-abcd1234`. */
export function startOfRun(runId: string): string | null {
  const match = RUN_START.exec(runId);
  if (match === null) {
    return null;
  }
  const [, date, hours, minutes, seconds, millis] = match;
  const iso = `${date ?? ''}T${hours ?? ''}:${minutes ?? ''}:${seconds ?? ''}.${millis ?? ''}Z`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}
