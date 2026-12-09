import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isRecord } from '../result.js';

const FEATURE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
/** The core's own limit for a ledger: 8 MiB. */
const MAX_LEDGER_BYTES = 8_388_608;

/**
 * The features that name themselves in the project's usage ledger (`.tinysdd/runs/usage.jsonl`). A feature that has had interviews and
 * documents written but no part yet has no task, yet it has already used models (#273); without its name the Usage page would not list it.
 * A ledger that is missing, too large or has an unreadable line yields what could be read.
 */
export async function ledgerFeatures(projectPath: string): Promise<string[]> {
  let text: string;
  try {
    text = await readFile(join(projectPath, '.tinysdd', 'runs', 'usage.jsonl'), 'utf8');
  } catch {
    return [];
  }
  if (text.length > MAX_LEDGER_BYTES) {
    return [];
  }
  const names = new Set<string>();
  for (const line of text.split('\n')) {
    try {
      const record: unknown = JSON.parse(line);
      const feature = isRecord(record) ? record['feature'] : undefined;
      if (typeof feature === 'string' && FEATURE_NAME.test(feature)) {
        names.add(feature);
      }
    } catch {
      // A line that is not JSON names no feature.
    }
  }
  return [...names];
}
