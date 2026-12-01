const QUIET_MS = 60;

/**
 * A burst of calls becomes one run after a short quiet time; a call during a
 * run schedules exactly one more. `run` must not reject.
 */
export function coalesced(run: () => Promise<void>, quietMs: number = QUIET_MS): () => void {
  let timer: number | undefined;
  let running = false;
  let again = false;
  const start = (): void => {
    timer = undefined;
    running = true;
    void run().then(() => {
      running = false;
      if (again) {
        again = false;
        schedule();
      }
    });
  };
  function schedule(): void {
    if (running) {
      again = true;
    } else {
      timer ??= window.setTimeout(start, quietMs);
    }
  }
  return schedule;
}
