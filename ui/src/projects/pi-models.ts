import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PiModelsData, PiProvider } from '../api/contract.js';
import { fail, isRecord, ok, type Result } from '../result.js';

/**
 * The provider names and model ids of Pi's `models.json`, for the worker choice in "Add project".
 * Only those two kinds of text leave this module: the file also holds keys, URLs and headers, and
 * none of them is read into the result, logged or put into an error message.
 */
const MAX_BYTES = 4_194_304;
const MAX_PROVIDERS = 200;
const MAX_MODELS = 5000;
const MAX_ID = 200;
const UNAVAILABLE = 'The list of Pi models could not be read. Enter the provider and model by hand.';

/** The same rule as `defaultSourceAgentDir` in `src/pi-environment.mjs`: `$PI_CODING_AGENT_DIR`, else `~/.config/pi/agent`. */
export function piAgentDir(env: Readonly<Record<string, string | undefined>>): string {
  const set = env['PI_CODING_AGENT_DIR'];
  return set !== undefined && set !== '' ? set : join(homedir(), '.config', 'pi', 'agent');
}

function commentEnd(text: string, at: number): number | undefined {
  const pair = text.slice(at, at + 2);
  if (pair === '//') {
    const end = text.indexOf('\n', at);
    return end === -1 ? text.length : end;
  }
  if (pair === '/*') {
    const end = text.indexOf('*/', at + 2);
    return end === -1 ? text.length : end + 2;
  }
  return undefined;
}

/** Pi accepts comments in `models.json`; this drops them, and leaves slashes inside strings alone. */
export function stripJsonComments(text: string): string {
  let out = '';
  let at = 0;
  let inString = false;
  while (at < text.length) {
    const char = text[at] ?? '';
    const skipTo = inString ? undefined : commentEnd(text, at);
    if (skipTo !== undefined) {
      at = skipTo;
      continue;
    }
    const escaped: boolean = inString && char === '\\';
    out += escaped ? text.slice(at, at + 2) : char;
    inString = escaped || (inString ? char !== '"' : char === '"');
    at += escaped ? 2 : 1;
  }
  return out;
}

function idsOf(value: unknown): string[] {
  const list: unknown[] = Array.isArray(value) ? value : [];
  const seen = new Set<string>();
  for (const entry of list.slice(0, MAX_MODELS)) {
    const id = isRecord(entry) ? entry['id'] : undefined;
    if (typeof id === 'string' && id !== '' && id.length <= MAX_ID) {
      seen.add(id);
    }
  }
  return [...seen];
}

function providersOf(document: unknown): PiProvider[] | undefined {
  const providers = isRecord(document) ? document['providers'] : undefined;
  if (!isRecord(providers)) {
    return undefined;
  }
  return Object.keys(providers)
    .slice(0, MAX_PROVIDERS)
    .filter((id) => id !== '' && id.length <= MAX_ID)
    .map((id) => {
      const entry = providers[id];
      return { id, models: idsOf(isRecord(entry) ? entry['models'] : undefined) };
    });
}

/** Reads provider names and model ids only. Every failure is the same sentence, with no detail of the file. */
export async function readPiModels(dir: string): Promise<Result<PiModelsData>> {
  const path = join(dir, 'models.json');
  try {
    if ((await stat(path)).size > MAX_BYTES) {
      return fail('PI_MODELS_UNAVAILABLE', UNAVAILABLE);
    }
    const providers = providersOf(JSON.parse(stripJsonComments(await readFile(path, 'utf8'))));
    return providers === undefined ? fail('PI_MODELS_UNAVAILABLE', UNAVAILABLE) : ok({ providers });
  } catch {
    return fail('PI_MODELS_UNAVAILABLE', UNAVAILABLE);
  }
}
