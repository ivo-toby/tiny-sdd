export interface CheckLine {
  readonly id: string;
  /** The command as one line. */
  readonly command: string;
  readonly timeoutMs: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function lineOf(value: unknown): CheckLine | undefined {
  if (!isRecord(value) || typeof value['id'] !== 'string' || !Array.isArray(value['argv'])) {
    return undefined;
  }
  const words: unknown[] = value['argv'];
  if (!words.every((word) => typeof word === 'string')) {
    return undefined;
  }
  const timeout = value['timeoutMs'];
  return { id: value['id'], command: words.join(' '), timeoutMs: typeof timeout === 'number' ? timeout : null };
}

/** The checks of a checks manifest; undefined when the text is not one, so the page can show it as it is. */
export function parseChecks(text: string): CheckLine[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed['checks'])) {
    return undefined;
  }
  const list: unknown[] = parsed['checks'];
  const lines = list.map(lineOf);
  return lines.every((line) => line !== undefined) ? lines : undefined;
}
