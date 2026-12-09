import { readFile, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { OpenCodeModelsData } from '../api/settings-contract.js';
import { fail, isRecord, ok, type Result } from '../result.js';
import { stripJsonComments } from './pi-models.js';

/**
 * The provider names and model names of one OpenCode config file, for the worker form.
 * It reads the same two shapes as `readOperatorProvider` in `src/opencode-environment.mjs`:
 * `provider.<id>` with `npm` and `models` (OpenCode's own), or `providers.<id>` with `package` and
 * `models` (native). A model is a key of `models`. Only those names leave this module: the file
 * also holds keys, URLs and headers, and none of them is put into the result, a log or a message.
 */
const MAX_BYTES = 4_194_304;
const MAX_PROVIDERS = 200;
const MAX_MODELS = 5000;
const MAX_ID = 200;
/** `OPENCODE_PACKAGE` of the core: the one provider package the OpenCode worker runs. */
const SUPPORTED_PACKAGE = '@ai-sdk/openai-compatible';

const REASONS = {
  unreadable: 'That file could not be read: it is missing, is not a file, or this daemon may not read it. Type the provider and model by hand.',
  tooBig: 'That file is too large to be an OpenCode config. Type the provider and model by hand.',
  notJson: 'That file is not valid JSON, so its providers could not be listed. Type the provider and model by hand.',
  empty: 'That file defines no provider this worker can use. Type the provider and model by hand.',
} as const;

/** A file that cannot be listed is an answer, not an error: the page shows the sentence and the operator types the names. */
function unavailable(reason: keyof typeof REASONS): Result<OpenCodeModelsData> {
  return ok({ providers: [], skipped: 0, unavailable: REASONS[reason] });
}

interface Found {
  readonly id: string;
  readonly models: readonly string[];
  readonly supported: boolean;
}

function modelNames(models: unknown): string[] {
  return isRecord(models) ? Object.keys(models).filter((name) => name !== '' && name.length <= MAX_ID).slice(0, MAX_MODELS) : [];
}

function foundIn(section: unknown, packageKey: 'npm' | 'package'): Found[] {
  if (!isRecord(section)) {
    return [];
  }
  return Object.keys(section)
    .filter((id) => id !== '' && id.length <= MAX_ID)
    .slice(0, MAX_PROVIDERS)
    .map((id) => {
      const entry = section[id];
      return { id, models: modelNames(isRecord(entry) ? entry['models'] : undefined), supported: isRecord(entry) && entry[packageKey] === SUPPORTED_PACKAGE };
    });
}

/** Reads provider and model names only. Every failure is a fixed sentence with no detail of the file. */
export async function readOpenCodeModels(path: string): Promise<Result<OpenCodeModelsData>> {
  if (!isAbsolute(path)) {
    return fail('INVALID_QUERY', 'The OpenCode config file must be an absolute path, for example /home/you/opencode.json.');
  }
  let text: string;
  try {
    const info = await stat(path);
    if (!info.isFile()) {
      return unavailable('unreadable');
    }
    if (info.size > MAX_BYTES) {
      return unavailable('tooBig');
    }
    text = await readFile(path, 'utf8');
  } catch {
    return unavailable('unreadable');
  }
  let document: unknown;
  try {
    document = JSON.parse(stripJsonComments(text));
  } catch {
    return unavailable('notJson');
  }
  const found = isRecord(document) ? [...foundIn(document['providers'], 'package'), ...foundIn(document['provider'], 'npm')] : [];
  const usable = found.filter((item) => item.supported);
  if (usable.length === 0) {
    return unavailable('empty');
  }
  return ok({ providers: usable.map((item) => ({ id: item.id, models: item.models })), skipped: found.length - usable.length, unavailable: null });
}
