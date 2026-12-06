import { fail, ok, type Result } from '../result.js';
import { CHANGE_SUBCOMMANDS } from '../tinysdd/parse-change.js';
import type { TinysddClient } from '../tinysdd/client.js';

export interface BinaryInfo {
  readonly path: string;
  readonly version: string;
}

/** What the document loop needs of the CLI, as the page shows it. */
export interface SupportState {
  readonly ok: boolean;
  readonly binary: BinaryInfo;
  /** The `change` subcommands the loop needs and this CLI does not list. */
  readonly missing: readonly string[];
  readonly message: string | null;
}

export interface SupportProbe {
  /** Runs `change --help` once and remembers the answer; a refusal is asked again after `retryMs`, so an upgraded CLI is noticed without a restart. */
  check(projectPath: string): Promise<Result<SupportState>>;
  /** The last answer without asking, or null before the first. */
  last(): SupportState | null;
}

export interface SupportOptions {
  readonly client: Pick<TinysddClient, 'changeCommands'>;
  readonly binary: BinaryInfo;
  readonly now?: () => number;
  /** How long a "not supported" answer is kept. Default 30 s. */
  readonly retryMs?: number;
}

const DEFAULT_RETRY_MS = 30_000;

export function unsupportedMessage(binary: BinaryInfo, missing: readonly string[]): string {
  return `The tinysdd CLI at ${binary.path} (version ${binary.version}) has no \`change ${missing.join('`, `change ')}\`. The document loop needs the change stage commands of TinySDD #256: upgrade the CLI (install a release that lists \`new\`, \`list\`, \`status\`, \`approve\`, \`skip\` and \`register\` under \`tinysdd change --help\`), or point tiny-sdd-ui at a newer one with "tinysddBin" in its config or TINYSDD_BIN. Nothing needs a restart of the page; the daemon asks again within 30 seconds of the upgrade.`;
}

/** The code the feature routes answer with while the CLI is too old. */
export function unsupported(state: SupportState): Result<never> {
  return fail('TINYSDD_CHANGE_UNSUPPORTED', state.message ?? unsupportedMessage(state.binary, state.missing), { missing: state.missing, binary: state.binary });
}

export function createSupportProbe(options: SupportOptions): SupportProbe {
  const now = options.now ?? (() => Date.now());
  const retryMs = options.retryMs ?? DEFAULT_RETRY_MS;
  let cached: { readonly state: SupportState; readonly at: number } | undefined;
  let pending: Promise<Result<SupportState>> | undefined;
  const ask = async (projectPath: string): Promise<Result<SupportState>> => {
    const listed = await options.client.changeCommands(projectPath);
    if (!listed.ok) {
      return listed;
    }
    const missing = CHANGE_SUBCOMMANDS.filter((name) => !listed.value.includes(name));
    const state: SupportState = { ok: missing.length === 0, binary: options.binary, missing, message: missing.length === 0 ? null : unsupportedMessage(options.binary, missing) };
    cached = { state, at: now() };
    return ok(state);
  };
  return {
    check(projectPath) {
      if (cached !== undefined && (cached.state.ok || now() - cached.at < retryMs)) {
        return Promise.resolve(ok(cached.state));
      }
      pending ??= ask(projectPath).finally(() => {
        pending = undefined;
      });
      return pending;
    },
    last: () => cached?.state ?? null,
  };
}
