import type { ClaudeModelsData } from '../api/claude-contract.js';
import { describeError, fail, ok, type Result } from '../result.js';
import { controllerEnv } from './settings.js';

const TIMEOUT_SECONDS = 20;
const TIMEOUT_MS = 20_000;
const KEEP_MS = 600_000;

/** What the SDK tells of one model; only these three fields are read. */
interface Listed {
  readonly value: string;
  readonly displayName: string;
  readonly description?: string;
}

/** Asks the SDK for its model list; the default starts Claude Code without sending a prompt, and stops it again. */
export type ModelLister = (env: Record<string, string>) => Promise<readonly Listed[]>;

async function listFromSdk(env: Record<string, string>): Promise<readonly Listed[]> {
  const sdk = await import('@anthropic-ai/claude-agent-sdk');
  let release = (): void => undefined;
  // A prompt that never comes: the process answers the question about its models and is closed before any model is called.
  const silent: AsyncIterable<never> = {
    [Symbol.asyncIterator]: () => ({
      next: () =>
        new Promise<IteratorResult<never>>((resolve) => {
          release = () => {
            resolve({ done: true, value: undefined });
          };
        }),
    }),
  };
  const running = sdk.query({ prompt: silent, options: { settingSources: [], tools: [], permissionMode: 'dontAsk', env } });
  try {
    return await running.supportedModels();
  } finally {
    release();
    await running.return(undefined).catch(() => undefined);
  }
}

function timeout(): Promise<never> {
  return new Promise((_resolve, reject) => {
    setTimeout(() => {
      reject(new Error(`no answer within ${String(TIMEOUT_SECONDS)} seconds`));
    }, TIMEOUT_MS).unref();
  });
}

let kept: { readonly at: number; readonly data: ClaudeModelsData } | undefined;

/**
 * The Claude models the sign-in of this machine can use, as the SDK lists them: the value to save, a name and one line on what it is
 * for. Kept for ten minutes. A failure is not kept, so signing in and asking again works.
 */
export async function readClaudeModels(daemonEnv: Readonly<Record<string, string | undefined>>, lister: ModelLister = listFromSdk, now: () => number = Date.now): Promise<Result<ClaudeModelsData>> {
  if (kept !== undefined && now() - kept.at < KEEP_MS) {
    return ok(kept.data);
  }
  try {
    const listed = await Promise.race([lister(controllerEnv(daemonEnv, [])), timeout()]);
    const models = listed.filter((model) => model.value !== '').map((model) => ({ value: model.value, name: model.displayName, about: model.description ?? '' }));
    if (models.length === 0) {
      return fail('CLAUDE_MODELS_UNAVAILABLE', 'Claude Code listed no models. Sign in on this machine (run `claude` once in a terminal), then open this page again.');
    }
    kept = { at: now(), data: { models } };
    return ok(kept.data);
  } catch (error) {
    return fail('CLAUDE_MODELS_UNAVAILABLE', `The Claude models could not be listed: ${describeError(error)}. Sign in to Claude Code on this machine (run \`claude\` once in a terminal), then open this page again.`);
  }
}

/** For tests: forget the kept list. */
export function forgetClaudeModels(): void {
  kept = undefined;
}
