import { spawn } from 'node:child_process';
import { extname } from 'node:path';
import { describeError, fail, ok, type Result } from '../result.js';

const SCRIPT_EXTENSIONS = new Set(['.mjs', '.js', '.cjs']);
const MAX_OUTPUT_BYTES = 33_554_432;

export interface ProcessOutcome {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
}

function invocation(binary: string, args: readonly string[]): { command: string; args: string[] } {
  return SCRIPT_EXTENSIONS.has(extname(binary))
    ? { command: process.execPath, args: [binary, ...args] }
    : { command: binary, args: [...args] };
}

/** Runs a tinysdd binary (a `.mjs` through node) with a timeout and an output cap; never rejects. */
export function runTinysddProcess(binary: string, args: readonly string[], timeoutMs: number): Promise<Result<ProcessOutcome>> {
  return new Promise((resolve) => {
    const call = invocation(binary, args);
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let size = 0;
    let settled = false;
    const child = spawn(call.command, call.args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const settle = (result: Result<ProcessOutcome>): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(result);
      }
    };
    const stop = (failure: Result<ProcessOutcome>): void => {
      child.kill('SIGKILL');
      settle(failure);
    };
    const timer = setTimeout(() => {
      stop(fail('TINYSDD_TIMEOUT', `tinysdd did not answer within ${String(timeoutMs)} ms: ${args.join(' ')}`));
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) {
        stop(fail('TINYSDD_INVALID_OUTPUT', `tinysdd printed more than ${String(MAX_OUTPUT_BYTES)} bytes`));
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', (error) => {
      settle(fail('TINYSDD_SPAWN_FAILED', `Cannot start ${binary}: ${describeError(error)}`));
    });
    child.on('close', (exitCode) => {
      settle(ok({ stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8'), exitCode }));
    });
  });
}
