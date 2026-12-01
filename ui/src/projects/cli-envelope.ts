import { execFile } from 'node:child_process';
import { extname } from 'node:path';
import { describeError, fail, isRecord, ok, type Result } from '../result.js';

/** The `{ ok, data }` / `{ ok: false, error }` JSON the tinysdd CLI prints with --json. */
export type CliEnvelope =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly code: string; readonly message: string; readonly details?: unknown };

const SCRIPT_EXTENSIONS = new Set(['.mjs', '.js', '.cjs']);
const MAX_OUTPUT_BYTES = 8_388_608;

function toEnvelope(stdout: string): CliEnvelope | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) {
    return undefined;
  }
  if (parsed['ok'] === true) {
    return { ok: true, data: parsed['data'] };
  }
  const error = parsed['error'];
  if (parsed['ok'] !== false || !isRecord(error) || typeof error['code'] !== 'string' || typeof error['message'] !== 'string') {
    return undefined;
  }
  const base = { ok: false, code: error['code'], message: error['message'] } as const;
  return error['details'] === undefined ? base : { ...base, details: error['details'] };
}

/**
 * Runs the resolved tinysdd binary with `--json` and parses its envelope. A
 * non-zero exit with a valid envelope is a normal CLI failure, not an error
 * here; only a binary that cannot run or prints no envelope is.
 */
export function runTinysddJson(binaryPath: string, args: readonly string[], timeoutMs: number): Promise<Result<CliEnvelope>> {
  const isScript = SCRIPT_EXTENSIONS.has(extname(binaryPath));
  const command = isScript ? process.execPath : binaryPath;
  const fullArgs = [...(isScript ? [binaryPath] : []), '--json', ...args];
  return new Promise((resolve) => {
    execFile(command, fullArgs, { timeout: timeoutMs, encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES }, (error, stdout) => {
      const envelope = toEnvelope(stdout);
      if (envelope !== undefined) {
        resolve(ok(envelope));
      } else if (error === null) {
        resolve(fail('BINARY_UNUSABLE', `"${binaryPath}" did not print a JSON envelope.`));
      } else {
        resolve(fail('BINARY_UNUSABLE', `Running "${binaryPath}" failed: ${describeError(error)}`));
      }
    });
  });
}
