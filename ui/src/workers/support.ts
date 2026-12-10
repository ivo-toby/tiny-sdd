import { fail, ok, type Result } from '../result.js';
import type { WorkerSupport } from '../api/settings-contract.js';
import type { TinysddClient } from '../tinysdd/client.js';

export interface WorkerBinary {
  readonly path: string;
  readonly version: string;
}

/** What the worker settings need of the CLI. */
export const WORKER_SUBCOMMANDS = ['set', 'remove', 'default'] as const;

export interface WorkerSupportProbe {
  /** Runs `worker --help` (and `worker set --help`) once and remembers the answer; a refusal, or a CLI without the limit flags, is asked again after `retryMs`, so an upgraded CLI is noticed without a restart. */
  check(projectPath: string): Promise<Result<WorkerSupport>>;
}

export interface WorkerSupportOptions {
  readonly client: Pick<TinysddClient, 'workerCommands' | 'workerSetFlags'>;
  readonly binary: WorkerBinary;
  readonly now?: () => number;
  /** How long a "not supported" answer is kept. Default 30 s. */
  readonly retryMs?: number;
}

const DEFAULT_RETRY_MS = 30_000;

/** One sentence that names the CLI and says what to upgrade. */
export function unsupportedWorkerMessage(binary: WorkerBinary, missing: readonly string[]): string {
  const names = missing.map((name) => `worker ${name}`).join(', ');
  return `The tinysdd CLI at ${binary.path} (version ${binary.version}) has no \`${names}\`, so the workers stay read only here: upgrade the CLI to a release whose \`tinysdd worker --help\` lists set, remove and default, or point tiny-sdd-ui at a newer one with "tinysddBin" or TINYSDD_BIN, and the daemon notices within 30 seconds.`;
}

/** The flags of `worker set` that the run limits need. */
export const LIMIT_FLAGS = ['--timeout-ms', '--max-tool-calls'] as const;

/** One sentence that says the run limits cannot be changed, and what to upgrade. */
export function unsupportedLimitsMessage(binary: WorkerBinary): string {
  return `The tinysdd CLI at ${binary.path} (version ${binary.version}) has no --timeout-ms and --max-tool-calls on \`worker set\`, so the run limits are shown but cannot be changed here: upgrade the CLI, and the daemon notices within 30 seconds.`;
}

/** The refusal of a route that needs the new commands. */
export function unsupportedWorkers(support: WorkerSupport): Result<never> {
  return fail('TINYSDD_WORKER_UNSUPPORTED', support.message ?? 'The tinysdd CLI cannot change workers.', { missing: support.missing });
}

export function createWorkerSupport(options: WorkerSupportOptions): WorkerSupportProbe {
  const now = options.now ?? (() => Date.now());
  const retryMs = options.retryMs ?? DEFAULT_RETRY_MS;
  let cached: { readonly state: WorkerSupport; readonly at: number } | undefined;
  let pending: Promise<Result<WorkerSupport>> | undefined;
  const ask = async (projectPath: string): Promise<Result<WorkerSupport>> => {
    const listed = await options.client.workerCommands(projectPath);
    if (!listed.ok) {
      return listed;
    }
    const missing = WORKER_SUBCOMMANDS.filter((name) => !listed.value.includes(name));
    // A `worker set` whose help cannot be read counts as one without the flags; it is asked again after retryMs.
    const flags = missing.length === 0 ? await options.client.workerSetFlags(projectPath) : null;
    const limits = flags?.ok === true && LIMIT_FLAGS.every((flag) => flags.value.includes(flag));
    const state: WorkerSupport = {
      ok: missing.length === 0,
      message: missing.length === 0 ? null : unsupportedWorkerMessage(options.binary, missing),
      missing,
      limits,
      limitsMessage: limits ? null : unsupportedLimitsMessage(options.binary),
    };
    cached = { state, at: now() };
    return ok(state);
  };
  return {
    check(projectPath) {
      if (cached !== undefined && ((cached.state.ok && cached.state.limits) || now() - cached.at < retryMs)) {
        return Promise.resolve(ok(cached.state));
      }
      pending ??= ask(projectPath).finally(() => {
        pending = undefined;
      });
      return pending;
    },
  };
}
