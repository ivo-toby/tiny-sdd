import { cliFailure, fail, isRecord, ok, parseCliError, type Result } from '../result.js';
import { runTinysddProcess, type ProcessOutcome } from './process.js';
import { parseWorkers } from './parse-config.js';
import { parseRunEvents } from './parse-events.js';
import { parseWorkerStatus } from './parse-launch.js';
import { parseFeatureReport, parsePhaseStatus } from './parse-report.js';
import { parseInit, parseModels, type InitOutcome } from './parse-setup.js';
import { parseNext, parseStatus } from './parse-task.js';
import type { ActionData, SetupOptionsData } from '../api/contract.js';
import {
  acceptFeatureArgs,
  applyArgs,
  approveArgs,
  reviewArgs,
  startArgs,
  stopArgs,
  verifyArgs,
  type AcceptFeatureRequest,
  type ActionContext,
  type ApplyRequest,
  type ApproveRequest,
  type ReviewRequest,
  type StartRequest,
  type StopRequest,
  type VerifyRequest,
} from './action-args.js';
import { parseDone, parseStart, parseVerify } from './parse-action.js';
import { parseChangeCreated, parseChangeHelp, parseChangeList, parseChangeRegistered, parseChangeStatus } from './parse-change.js';
import type { ChangeCreated, ChangeListEntry, ChangeRegistered, ChangeStatus, DocName } from './change-types.js';
import type { FeatureReport, Launch, NextData, PhaseStatus, RunEventsPage, StatusData, UsageReport, VerifyResult, WorkerInfo } from './types.js';

const STDERR_TAIL_CHARS = 500;
const DEFAULT_LOCKED_RETRIES = 5;
const DEFAULT_LOCKED_BACKOFF_MS = 100;
const LOCKED = 'LOCKED';
/** A failed check is a result, not a failure of the command: the CLI prints it beside this code. */
const CHECKS_FAILED = 'VERIFY_CHECKS_FAILED';
/** `task verify` runs every approved check of the task in a sandbox, so it may take minutes. */
const VERIFY_TIMEOUT_MINUTES = 20;
const SECONDS_PER_MINUTE = 60;
const MS_PER_SECOND = 1000;
const DEFAULT_VERIFY_TIMEOUT_MS = VERIFY_TIMEOUT_MINUTES * SECONDS_PER_MINUTE * MS_PER_SECOND;
/** The shape the core accepts for a worker run id; checked here so nothing else reaches the CLI. */
const RUN_ID = /^worker-[0-9A-Za-z-]+$/u;

export function isRunId(value: string): boolean {
  return RUN_ID.test(value);
}

export interface RunEventsRequest {
  /** Index of the last event the caller has; 0 for all. */
  readonly after: number;
  readonly limit?: number;
}

/** The worker `init` configures; all of name, provider and model go together. */
export interface InitWorker {
  readonly name: string;
  readonly provider: string;
  readonly model: string;
  readonly profile?: string;
}

export interface TinysddClientOptions {
  readonly binary: string;
  /** Per call, per attempt: a LOCKED retry gets a fresh timeout. */
  readonly timeoutMs: number;
  /** How often a LOCKED answer is retried before it is returned. Default 5. */
  readonly lockedRetries?: number;
  /** Delay before retry n is n times this. Default 100 ms. */
  readonly lockedBackoffMs?: number;
  /** The time limit of `task verify` alone. Default 20 minutes. */
  readonly verifyTimeoutMs?: number;
}

export interface TinysddClient {
  /** Runs `tinysdd --json --project PATH ...args` and returns the envelope's `data`. */
  run(projectPath: string, args: readonly string[]): Promise<Result<unknown>>;
  status(projectPath: string, feature?: string): Promise<Result<StatusData>>;
  next(projectPath: string): Promise<Result<NextData>>;
  phaseStatus(projectPath: string, feature: string): Promise<Result<PhaseStatus>>;
  usageReport(projectPath: string, feature: string): Promise<Result<UsageReport>>;
  featureReport(projectPath: string, feature: string): Promise<Result<FeatureReport>>;
  workerStatus(projectPath: string, launchId: string): Promise<Result<Launch>>;
  /** The project's workers by name, from `config show`. */
  workers(projectPath: string): Promise<Result<Record<string, WorkerInfo>>>;
  /** The one command here that writes: `init`, with the worker the operator chose, or none. */
  init(projectPath: string, worker?: InitWorker): Promise<Result<InitOutcome>>;
  /** `models`: the profiles that name a model route. */
  models(projectPath: string): Promise<Result<SetupOptionsData>>;
  /** The commands below change project state: each is the CLI's own command and the CLI may refuse it. */
  approveTask(projectPath: string, request: ApproveRequest): Promise<Result<ActionData>>;
  /** Starts a detached launch; the worker inherits this process's environment. */
  startWorker(projectPath: string, request: StartRequest): Promise<Result<ActionData>>;
  stopLaunch(projectPath: string, request: StopRequest): Promise<Result<ActionData>>;
  applyRun(projectPath: string, request: ApplyRequest): Promise<Result<ActionData>>;
  /**
   * `task verify`: runs the task's approved checks against the run's candidate and records the result with the run.
   * It changes no task state. A failing check is a result (`verification.status` failed), not an error.
   */
  verifyRun(projectPath: string, request: VerifyRequest): Promise<Result<VerifyResult>>;
  reviewTask(projectPath: string, request: ReviewRequest): Promise<Result<ActionData>>;
  acceptFeature(projectPath: string, request: AcceptFeatureRequest): Promise<Result<ActionData>>;
  /** The `change` subcommands this CLI lists in `change --help`; an older CLI lists `validate` and `export` only. */
  changeCommands(projectPath: string): Promise<Result<readonly string[]>>;
  changeList(projectPath: string): Promise<Result<ChangeListEntry[]>>;
  changeStatus(projectPath: string, id: string): Promise<Result<ChangeStatus>>;
  /** The commands below change project state (the CLI writes `changes/ID/` and the approvals); the CLI may refuse them. */
  changeNew(projectPath: string, id: string, title: string): Promise<Result<ChangeCreated>>;
  changeApprove(projectPath: string, request: { readonly id: string; readonly doc: DocName; readonly by: string; readonly digest: string }): Promise<Result<void>>;
  changeSkip(projectPath: string, request: { readonly id: string; readonly by: string; readonly reason: string }): Promise<Result<void>>;
  changeRegister(projectPath: string, id: string): Promise<Result<ChangeRegistered>>;
  /** `worker events`; RUN_NOT_FOUND and RUN_OUTPUT_MISSING of the CLI come back as codes of their own. */
  workerEvents(projectPath: string, runId: string, request: RunEventsRequest): Promise<Result<RunEventsPage>>;
}

function parseJson(text: string): { parsed: true; value: unknown } | { parsed: false } {
  try {
    return { parsed: true, value: JSON.parse(text) };
  } catch {
    return { parsed: false };
  }
}

function invalidOutput(outcome: ProcessOutcome, reason: string): Result<never> {
  const stderr = outcome.stderr.trim().slice(-STDERR_TAIL_CHARS);
  const detail = stderr === '' ? '' : ` stderr: ${stderr}`;
  return fail('TINYSDD_INVALID_OUTPUT', `${reason} (exit ${String(outcome.exitCode)}).${detail}`);
}

/** Exactly one JSON object `{ ok, data }` or `{ ok: false, error: { code, message, details? } }`. */
export function readEnvelope(outcome: ProcessOutcome): Result<unknown> {
  const json = parseJson(outcome.stdout.trim());
  if (!json.parsed || !isRecord(json.value) || typeof json.value['ok'] !== 'boolean') {
    return invalidOutput(outcome, 'tinysdd did not print a JSON envelope');
  }
  const envelope = json.value;
  if (envelope['ok'] === false) {
    const error = parseCliError(envelope['error']);
    if (error === undefined) {
      return invalidOutput(outcome, 'tinysdd error envelope has no code and message');
    }
    return cliFailure(Object.hasOwn(envelope, 'data') ? { ...error, data: envelope['data'] } : error);
  }
  if (!Object.hasOwn(envelope, 'data') || outcome.exitCode !== 0) {
    return invalidOutput(outcome, 'tinysdd success envelope is incomplete or the exit code is not 0');
  }
  return ok(envelope['data']);
}

function isLocked(result: Result<unknown>): boolean {
  return !result.ok && result.error.cli?.code === LOCKED;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isVerify(args: readonly string[]): boolean {
  return args[0] === 'task' && args[1] === 'verify';
}

async function runOnce(options: TinysddClientOptions, projectPath: string, args: readonly string[]): Promise<Result<unknown>> {
  const timeoutMs = isVerify(args) ? (options.verifyTimeoutMs ?? DEFAULT_VERIFY_TIMEOUT_MS) : options.timeoutMs;
  const outcome = await runTinysddProcess(options.binary, ['--json', '--project', projectPath, ...args], timeoutMs);
  return outcome.ok ? readEnvelope(outcome.value) : outcome;
}

async function runWithRetry(options: TinysddClientOptions, projectPath: string, args: readonly string[]): Promise<Result<unknown>> {
  const retries = options.lockedRetries ?? DEFAULT_LOCKED_RETRIES;
  const backoff = options.lockedBackoffMs ?? DEFAULT_LOCKED_BACKOFF_MS;
  let result = await runOnce(options, projectPath, args);
  for (let attempt = 1; attempt <= retries && isLocked(result); attempt += 1) {
    await sleep(backoff * attempt);
    result = await runOnce(options, projectPath, args);
  }
  return result;
}

function eventsOf(result: Result<unknown>): Result<RunEventsPage> {
  if (result.ok) {
    return parseRunEvents(result.value);
  }
  const cli = result.error.cli;
  if (cli === undefined) {
    return result;
  }
  if (cli.code === 'RUN_NOT_FOUND' || cli.code === 'RUN_OUTPUT_MISSING') {
    return fail(cli.code, cli.message);
  }
  return result;
}

function initArgs(worker: InitWorker | undefined): string[] {
  if (worker === undefined) {
    return [];
  }
  const base = ['--worker', worker.name, '--provider', worker.provider, '--model', worker.model];
  return worker.profile === undefined ? base : [...base, '--profile', worker.profile];
}

export function createTinysddClient(options: TinysddClientOptions): TinysddClient {
  const run = (projectPath: string, args: readonly string[]): Promise<Result<unknown>> => runWithRetry(options, projectPath, args);
  const typed = async <T>(
    projectPath: string,
    args: readonly string[],
    parse: (data: unknown) => Result<T>,
  ): Promise<Result<T>> => {
    const result = await run(projectPath, args);
    return result.ok ? parse(result.value) : result;
  };
  const act = (projectPath: string, args: readonly string[], context: ActionContext, parse: typeof parseDone): Promise<Result<ActionData>> =>
    typed(projectPath, args, (data) => parse(data, context));
  return {
    run,
    approveTask: (projectPath, request) => act(projectPath, approveArgs(request), { action: 'approve', taskId: request.taskId, launchId: null }, parseDone),
    startWorker: (projectPath, request) => act(projectPath, startArgs(request), { action: 'start', taskId: request.taskId, launchId: null }, parseStart),
    stopLaunch: (projectPath, request) => act(projectPath, stopArgs(request), { action: 'stop', taskId: null, launchId: request.launchId }, parseDone),
    applyRun: (projectPath, request) => act(projectPath, applyArgs(request), { action: 'apply', taskId: request.taskId, launchId: null }, parseDone),
    async verifyRun(projectPath, request) {
      const result = await run(projectPath, verifyArgs(request));
      if (result.ok) {
        return parseVerify(result.value);
      }
      return result.error.cli?.code === CHECKS_FAILED ? parseVerify(result.error.cli.data) : result;
    },
    reviewTask: (projectPath, request) => act(projectPath, reviewArgs(request), { action: 'review', taskId: request.taskId, launchId: null }, parseDone),
    acceptFeature: (projectPath, request) => act(projectPath, acceptFeatureArgs(request), { action: 'accept-feature', taskId: null, launchId: null }, parseDone),
    status: (projectPath, feature) =>
      typed(projectPath, feature === undefined ? ['status'] : ['status', '--feature', feature], parseStatus),
    next: (projectPath) => typed(projectPath, ['next'], parseNext),
    phaseStatus: (projectPath, feature) => typed(projectPath, ['phase', 'status', '--feature', feature], parsePhaseStatus),
    usageReport: (projectPath, feature) => typed(projectPath, ['usage', 'report', '--feature', feature], parseFeatureReport),
    featureReport: (projectPath, feature) => typed(projectPath, ['feature', 'report', '--feature', feature], parseFeatureReport),
    workerStatus: (projectPath, launchId) => typed(projectPath, ['worker', 'status', '--id', launchId], parseWorkerStatus),
    workers: (projectPath) => typed(projectPath, ['config', 'show'], parseWorkers),
    init: (projectPath, worker) => typed(projectPath, ['init', ...initArgs(worker)], parseInit),
    models: (projectPath) => typed(projectPath, ['models'], parseModels),
    changeCommands: (projectPath) => typed(projectPath, ['change', '--help'], parseChangeHelp),
    changeList: (projectPath) => typed(projectPath, ['change', 'list'], parseChangeList),
    changeStatus: (projectPath, id) => typed(projectPath, ['change', 'status', `--id=${id}`], parseChangeStatus),
    changeNew: (projectPath, id, title) => typed(projectPath, ['change', 'new', `--id=${id}`, `--title=${title}`], parseChangeCreated),
    changeApprove: (projectPath, request) => typed(projectPath, ['change', 'approve', `--id=${request.id}`, `--doc=${request.doc}`, `--by=${request.by}`, `--digest=${request.digest}`], () => ok(undefined)),
    changeSkip: (projectPath, request) => typed(projectPath, ['change', 'skip', `--id=${request.id}`, '--doc=design', `--by=${request.by}`, `--reason=${request.reason}`], () => ok(undefined)),
    changeRegister: (projectPath, id) => typed(projectPath, ['change', 'register', `--id=${id}`], parseChangeRegistered),
    async workerEvents(projectPath, runId, request) {
      if (!isRunId(runId)) {
        return fail('INVALID_RUN_ID', 'A run id looks like worker-2026-01-01T00-00-00-000Z-0a1b2c3d.');
      }
      const args = ['worker', 'events', '--run', runId, '--after', String(request.after), ...(request.limit === undefined ? [] : ['--limit', String(request.limit)])];
      return eventsOf(await run(projectPath, args));
    },
  };
}
