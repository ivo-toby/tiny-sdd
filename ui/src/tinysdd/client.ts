import { spawn } from 'node:child_process';
import { extname } from 'node:path';
import { describeError, isRecord } from '../result.js';
import { cliFailure, parseCliError, tinysddFail, tinysddOk, type TinysddResult } from './errors.js';
import { parseWorkerStatus } from './parse-launch.js';
import { parseFeatureReport, parsePhaseStatus } from './parse-report.js';
import { parseNext, parseStatus } from './parse-task.js';
import type { FeatureReport, Launch, NextData, PhaseStatus, StatusData, UsageReport } from './types.js';

const SCRIPT_EXTENSIONS = new Set(['.mjs', '.js', '.cjs']);
const MAX_OUTPUT_BYTES = 33_554_432;
const STDERR_TAIL_CHARS = 500;
const DEFAULT_LOCKED_RETRIES = 5;
const DEFAULT_LOCKED_BACKOFF_MS = 100;
const LOCKED = 'LOCKED';

export interface TinysddClientOptions {
  readonly binary: string;
  /** Per call, per attempt: a LOCKED retry gets a fresh timeout. */
  readonly timeoutMs: number;
  /** How often a LOCKED answer is retried before it is returned. Default 5. */
  readonly lockedRetries?: number;
  /** Delay before retry n is n times this. Default 100 ms. */
  readonly lockedBackoffMs?: number;
}

export interface TinysddClient {
  /** Runs `tinysdd --json --project PATH ...args` and returns the envelope's `data`. */
  run(projectPath: string, args: readonly string[]): Promise<TinysddResult<unknown>>;
  status(projectPath: string, feature?: string): Promise<TinysddResult<StatusData>>;
  next(projectPath: string): Promise<TinysddResult<NextData>>;
  phaseStatus(projectPath: string, feature: string): Promise<TinysddResult<PhaseStatus>>;
  usageReport(projectPath: string, feature: string): Promise<TinysddResult<UsageReport>>;
  featureReport(projectPath: string, feature: string): Promise<TinysddResult<FeatureReport>>;
  workerStatus(projectPath: string, launchId: string): Promise<TinysddResult<Launch>>;
}

interface ProcessOutcome {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
}

function invocation(binary: string, args: readonly string[]): { command: string; args: string[] } {
  return SCRIPT_EXTENSIONS.has(extname(binary))
    ? { command: process.execPath, args: [binary, ...args] }
    : { command: binary, args: [...args] };
}

function runProcess(binary: string, args: readonly string[], timeoutMs: number): Promise<TinysddResult<ProcessOutcome>> {
  return new Promise((resolve) => {
    const call = invocation(binary, args);
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let size = 0;
    let settled = false;
    const child = spawn(call.command, call.args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const settle = (result: TinysddResult<ProcessOutcome>): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(result);
      }
    };
    const stop = (failure: TinysddResult<ProcessOutcome>): void => {
      child.kill('SIGKILL');
      settle(failure);
    };
    const timer = setTimeout(() => {
      stop(tinysddFail('TINYSDD_TIMEOUT', `tinysdd did not answer within ${String(timeoutMs)} ms: ${args.join(' ')}`));
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) {
        stop(tinysddFail('TINYSDD_INVALID_OUTPUT', `tinysdd printed more than ${String(MAX_OUTPUT_BYTES)} bytes`));
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', (error) => {
      settle(tinysddFail('TINYSDD_SPAWN_FAILED', `Cannot start ${binary}: ${describeError(error)}`));
    });
    child.on('close', (exitCode) => {
      settle(tinysddOk({ stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8'), exitCode }));
    });
  });
}

function parseJson(text: string): { parsed: true; value: unknown } | { parsed: false } {
  try {
    return { parsed: true, value: JSON.parse(text) };
  } catch {
    return { parsed: false };
  }
}

function invalidOutput(outcome: ProcessOutcome, reason: string): TinysddResult<never> {
  const stderr = outcome.stderr.trim().slice(-STDERR_TAIL_CHARS);
  const detail = stderr === '' ? '' : ` stderr: ${stderr}`;
  return tinysddFail('TINYSDD_INVALID_OUTPUT', `${reason} (exit ${String(outcome.exitCode)}).${detail}`);
}

/** Exactly one JSON object `{ ok, data }` or `{ ok: false, error: { code, message, details? } }`. */
export function readEnvelope(outcome: ProcessOutcome): TinysddResult<unknown> {
  const json = parseJson(outcome.stdout.trim());
  if (!json.parsed || !isRecord(json.value) || typeof json.value['ok'] !== 'boolean') {
    return invalidOutput(outcome, 'tinysdd did not print a JSON envelope');
  }
  const envelope = json.value;
  if (envelope['ok'] === false) {
    const error = parseCliError(envelope['error']);
    return error === undefined ? invalidOutput(outcome, 'tinysdd error envelope has no code and message') : cliFailure(error);
  }
  if (!Object.hasOwn(envelope, 'data') || outcome.exitCode !== 0) {
    return invalidOutput(outcome, 'tinysdd success envelope is incomplete or the exit code is not 0');
  }
  return tinysddOk(envelope['data']);
}

function isLocked(result: TinysddResult<unknown>): boolean {
  return !result.ok && result.error.cli?.code === LOCKED;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function runOnce(options: TinysddClientOptions, projectPath: string, args: readonly string[]): Promise<TinysddResult<unknown>> {
  const outcome = await runProcess(options.binary, ['--json', '--project', projectPath, ...args], options.timeoutMs);
  return outcome.ok ? readEnvelope(outcome.value) : outcome;
}

async function runWithRetry(options: TinysddClientOptions, projectPath: string, args: readonly string[]): Promise<TinysddResult<unknown>> {
  const retries = options.lockedRetries ?? DEFAULT_LOCKED_RETRIES;
  const backoff = options.lockedBackoffMs ?? DEFAULT_LOCKED_BACKOFF_MS;
  let result = await runOnce(options, projectPath, args);
  for (let attempt = 1; attempt <= retries && isLocked(result); attempt += 1) {
    await sleep(backoff * attempt);
    result = await runOnce(options, projectPath, args);
  }
  return result;
}

export function createTinysddClient(options: TinysddClientOptions): TinysddClient {
  const run = (projectPath: string, args: readonly string[]): Promise<TinysddResult<unknown>> => runWithRetry(options, projectPath, args);
  const typed = async <T>(
    projectPath: string,
    args: readonly string[],
    parse: (data: unknown) => TinysddResult<T>,
  ): Promise<TinysddResult<T>> => {
    const result = await run(projectPath, args);
    return result.ok ? parse(result.value) : result;
  };
  return {
    run,
    status: (projectPath, feature) =>
      typed(projectPath, feature === undefined ? ['status'] : ['status', '--feature', feature], parseStatus),
    next: (projectPath) => typed(projectPath, ['next'], parseNext),
    phaseStatus: (projectPath, feature) => typed(projectPath, ['phase', 'status', '--feature', feature], parsePhaseStatus),
    usageReport: (projectPath, feature) => typed(projectPath, ['usage', 'report', '--feature', feature], parseFeatureReport),
    featureReport: (projectPath, feature) => typed(projectPath, ['feature', 'report', '--feature', feature], parseFeatureReport),
    workerStatus: (projectPath, launchId) => typed(projectPath, ['worker', 'status', '--id', launchId], parseWorkerStatus),
  };
}
