import { watch } from 'node:fs';

export interface ChangeTrigger {
  close(): void;
}

export interface TriggerOptions {
  readonly debounceMs: number;
  /** Safety net for file systems where fs.watch misses events; omit to rely on fs.watch alone. */
  readonly rescanMs?: number;
}

/**
 * Calls `onChange` once after a burst of changes in `directory` whose name
 * `accepts`, and every `rescanMs` as a fallback. It never keeps the process alive.
 */
export function watchDirectory(
  directory: string,
  accepts: (name: string) => boolean,
  onChange: () => void,
  options: TriggerOptions,
): ChangeTrigger {
  let timer: NodeJS.Timeout | undefined;
  let closed = false;
  const schedule = (): void => {
    if (closed) {
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(onChange, options.debounceMs);
    timer.unref();
  };
  const interval =
    options.rescanMs === undefined ? undefined : setInterval(schedule, options.rescanMs);
  interval?.unref();
  const closing = (handle: { close(): void } | undefined): ChangeTrigger => ({
    close() {
      closed = true;
      clearTimeout(timer);
      clearInterval(interval);
      handle?.close();
    },
  });
  try {
    const handle = watch(directory, { persistent: false }, (_event, name) => {
      if (name === null || accepts(name)) {
        schedule();
      }
    });
    // A vanished directory ends the watch; the rescan or the caller's own interval takes over.
    handle.on('error', () => {
      handle.close();
    });
    return closing(handle);
  } catch {
    return closing(undefined);
  }
}
