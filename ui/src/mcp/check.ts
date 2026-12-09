import { spawn } from 'node:child_process';
import type { McpCheckData, McpServerCheck } from '../api/mcp-contract.js';
import { fail, isRecord, ok, type Result } from '../result.js';

export interface CheckOptions {
  readonly piBin: string;
  /** The restricted environment of the controller's Pi processes. */
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
  readonly timeoutMs: number;
  /** Values that must not appear in the text that is returned. */
  readonly secrets: readonly string[];
}

const MAX_OUTPUT_CHARS = 1_048_576;
const MAX_ERROR_CHARS = 2000;
const MIN_SECRET_LENGTH = 6;
const MS_PER_SECOND = 1000;

interface Output {
  readonly stdout: string;
  readonly failure: string | undefined;
}

function blank(text: string, secrets: readonly string[]): string {
  const cleaned = secrets.filter((secret) => secret.length >= MIN_SECRET_LENGTH).reduce((out, secret) => out.replaceAll(secret, '***'), text);
  return cleaned.length > MAX_ERROR_CHARS ? `${cleaned.slice(0, MAX_ERROR_CHARS)}…` : cleaned;
}

function startFailure(error: NodeJS.ErrnoException, piBin: string): string {
  return error.code === 'ENOENT' ? `Pi was not found (${piBin}). Check "controller.piBin" in the settings.` : 'Pi could not be started.';
}

function run(options: CheckOptions): Promise<Output> {
  return new Promise((resolve) => {
    let stdout = '';
    let settled = false;
    const done = (failure: string | undefined): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ stdout, failure });
      }
    };
    const child = spawn(options.piBin, ['mcp', 'list', '--json'], { cwd: options.cwd, env: { ...options.env }, stdio: ['ignore', 'pipe', 'ignore'], detached: true });
    const kill = (): void => {
      try {
        process.kill(-(child.pid ?? 0), 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    };
    const timer = setTimeout(() => {
      kill();
      done(`The check took longer than ${String(Math.round(options.timeoutMs / MS_PER_SECOND))} seconds and was stopped.`);
    }, options.timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > MAX_OUTPUT_CHARS) {
        kill();
        done('Pi printed more than the page can read.');
      }
    });
    child.on('error', (error: NodeJS.ErrnoException) => {
      done(startFailure(error, options.piBin));
    });
    child.on('close', () => {
      done(undefined);
    });
  });
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function serverCheck(value: unknown, secrets: readonly string[]): McpServerCheck | undefined {
  if (!isRecord(value) || typeof value['name'] !== 'string') {
    return undefined;
  }
  const state = typeof value['state'] === 'string' ? value['state'] : 'unknown';
  const error = typeof value['error'] === 'string' && value['error'] !== '' ? blank(value['error'], secrets) : null;
  return { name: value['name'], state, connected: state === 'connected', tools: strings(value['tools']), error };
}

function parse(stdout: string, secrets: readonly string[]): McpCheckData | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed['servers'])) {
    return undefined;
  }
  const servers = parsed['servers'].map((item: unknown) => serverCheck(item, secrets)).filter((item): item is McpServerCheck => item !== undefined);
  return { servers, errors: strings(parsed['errors']).map((line) => blank(line, secrets)) };
}

/** Runs `pi mcp list --json` (exit 1 is normal when a server is down) and reads what it printed. */
export async function checkServers(options: CheckOptions): Promise<Result<McpCheckData>> {
  const output = await run(options);
  if (output.failure !== undefined) {
    return fail('MCP_CHECK_FAILED', output.failure);
  }
  const data = parse(output.stdout, options.secrets);
  return data === undefined ? fail('MCP_CHECK_FAILED', 'Pi answered, but not in a form this page can read. Is it a version without "pi mcp list --json"?') : ok(data);
}
