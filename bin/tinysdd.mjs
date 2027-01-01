#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { lstat, readFile, unlink } from 'node:fs/promises';

import {
  addTask,
  applyTask,
  approveTask,
  acceptFeature,
  closeTask,
  configShow,
  configValidate,
  controllerNext,
  controllerStatus,
  dispatchWorker,
  finishedRunContinuation,
  selectTaskWorker,
  initProject,
  removeWorker,
  setDefaultWorker,
  setWorker,
  publicError,
  resolveBenchmarkPacket,
  resolveTaskPacket,
  reviewTask,
  reportFeature,
  recordPhase,
  phaseStatus,
  advancePhase,
  readControllerState,
  supersedeTask,
  updateTask,
  verifyTask,
} from '../src/controller.mjs';
import { benchmarkWorker } from '../src/config.mjs';
import { assertInternalPath, atomicWriteJson, canonicalProjectRoot, ensureDirectory, normalizeProjectRelative, readJsonFile, tinyError } from '../src/fs-utils.mjs';
import { appendUsageRecord, importUsageRecords, USAGE_LEDGER_MAX_BYTES } from '../src/usage.mjs';
import { isFailedWorkerOutcome } from '../src/outcomes.mjs';
import { firstWriteProfileNotice } from '../src/model-registry.mjs';
import { checkRunnerAvailable } from '../src/check-runner.mjs';
import { buildRegistrationPlan } from '../src/change-format.mjs';
import { exportSliceBundle } from '../src/slice-bundle.mjs';
import { approveChangeDocument, changeStatus, confirmChangeAcceptance, createChange, listChanges, planDifferences, registerChange, skipChangeDocument } from '../src/change-stages.mjs';
import { inspectEffectiveModelSettings } from '../src/effective-model-settings.mjs';
import { isLaunchLauncher } from '../src/launcher-process.mjs';
import { workerRunner } from '../src/runners/index.mjs';
import { EVENTS_DEFAULT_LIMIT, EVENTS_MAX_LIMIT, readWorkerEvents } from '../src/worker-events.mjs';
import { probeCheckRunner, refuseMissingDependencyMounts } from '../src/worker.mjs';
import { inspectBenchmarkIdentity, runBenchmark } from '../src/benchmark-runner.mjs';
import { assessQualification, resolveBenchmarkSuite as resolveCurrentBenchmarkSuite } from '../src/qualification-dispatch.mjs';
import { BENCHMARK_ROLES } from '../src/benchmark-schema.mjs';
import { assessSliceTests, checkSliceTests, reviewSliceTests, sliceTestReviewStatus, exportSliceTestReviewDataset } from '../src/slice-test-review-workflow.mjs';
import { resolveProjectPath } from '../src/fs-utils.mjs';
import { reportSliceTestReviews } from '../src/slice-test-review-report.mjs';
import { readQualificationEvidence, readQualificationEvidencePool } from '../src/qualification-reader.mjs';
import {
  compareQualificationApplicability,
  accumulateQualificationRecord,
  readQualificationRecord,
  replaceQualificationRecord,
} from '../src/qualification-store.mjs';
import { buildQualificationRecord, rescoreQualificationRecord, summarizeConfigurationCauses } from '../src/qualification.mjs';
import { CLI_VERSION, runSetup, updateProfiles, updateSkills } from '../src/setup.mjs';
import { THINKING_LEVELS, buildLocalProfile, defaultProfileId, importLocalProfile, listProfiles, readRegistryInfo, writeLocalProfile } from '../src/profile-catalog.mjs';
import { isProfileId } from '../src/model-registry.mjs';
import { STOP_WAIT_MS_DEFAULT, STOP_WAIT_MS_MAX, commandHelp, topLevelHelp, unknownCommandHelp, unknownSubcommandHelp, usageHintForArgs } from '../src/cli-help.mjs';


const VERSION = CLI_VERSION;

function cliError(message, code = 'INVALID_ARGUMENT') {
  const error = new Error(message);
  error.code = code;
  return error;
}

function extractGlobals(argv) {
  const args = [];
  let json = false;
  let help = false;
  let version = false;
  let project = process.cwd();
  let projectSpecified = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--version' || arg === '-v') {
      version = true;
    } else if (arg === '--project') {
      if (argv[index + 1] === undefined) throw cliError('--project requires a path');
      project = argv[++index];
      projectSpecified = true;
    } else if (arg.startsWith('--project=')) {
      project = arg.slice('--project='.length);
      if (!project) throw cliError('--project requires a path');
      projectSpecified = true;
    } else {
      args.push(arg);
    }
  }
  return { args, json, help, version, project, projectSpecified };
}

function parseFlags(tokens, allowed, usageHint) {
  const values = {};
  const positional = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }
    const equals = token.indexOf('=');
    const name = equals === -1 ? token.slice(2) : token.slice(2, equals);
    if (!allowed.has(name)) throw cliError(`unknown option: --${name}${usageHint ? `\n\n${usageHint}` : ''}`);
    if (allowed.get(name) === 'flag') {
      if (equals !== -1) throw cliError(`--${name} does not take a value${usageHint ? `\n\n${usageHint}` : ''}`);
      values[name] = true;
      continue;
    }
    let value;
    if (equals !== -1) {
      value = token.slice(equals + 1);
    } else {
      if (tokens[index + 1] === undefined || tokens[index + 1].startsWith('--')) throw cliError(`--${name} requires a value${usageHint ? `\n\n${usageHint}` : ''}`);
      value = tokens[++index];
    }
    if (allowed.get(name) === 'list') {
      values[name] = [...(values[name] ?? []), ...String(value).split(',').filter((item) => item.length > 0)];
    } else {
      values[name] = value;
    }
  }
  return { values, positional };
}

function parseCommand(args) {
  if (args.length === 0) throw cliError(`a command is required. Run \`tinysdd --help\` for the grouped command list.`);
  const [command, subcommand, ...rest] = args;
  const hintFor = (sub) => usageHintForArgs(sub === undefined ? [command] : [command, sub], VERSION);
  if (command === 'init') {
    const { values, positional } = parseFlags([subcommand, ...rest].filter((value) => value !== undefined), new Map([
      ['worker', 'value'], ['provider', 'value'], ['model', 'value'], ['profile', 'value'],
    ]), hintFor());
    if (positional.length) throw cliError(`unexpected argument: ${positional[0]}`);
    return { command, values };
  }
  if (command === 'setup') {
    const { values, positional } = parseFlags([subcommand, ...rest].filter((value) => value !== undefined), new Map(), hintFor());
    if (positional.length) throw cliError(`unexpected argument: ${positional[0]}`);
    return { command, values };
  }
  if (command === 'models') {
    const { values, positional } = parseFlags([subcommand, ...rest].filter((value) => value !== undefined), new Map([['route', 'value']]), hintFor());
    if (positional.length) throw cliError(`unexpected argument: ${positional[0]}`);
    return { command, values };
  }
  if (command === 'skills') {
    if (subcommand !== 'update') throw cliError(`skills requires update.\n\n${commandHelp('skills')}`);
    const { positional } = parseFlags(rest, new Map(), hintFor('update'));
    if (positional.length) throw cliError(`unexpected argument: ${positional[0]}`);
    return { command, subcommand, values: {} };
  }
  if (command === 'profiles') {
    if (!['new', 'update', 'import'].includes(subcommand)) throw cliError(`profiles requires new, import or update.\n\n${commandHelp('profiles')}`);
    const allowed = subcommand === 'new'
      ? new Map(PROFILE_WIZARD_FIELDS.map((field) => [field.flag, 'value']))
      : subcommand === 'import' ? new Map([['file', 'value']]) : new Map();
    const { values, positional } = parseFlags(rest, allowed, hintFor(subcommand));
    if (positional.length) throw cliError(`unexpected argument: ${positional[0]}`);
    return { command, subcommand, values };
  }
  if (command === 'config') {
    if (!['show', 'validate'].includes(subcommand)) throw cliError(`config requires show or validate.\n\n${commandHelp('config')}`);
    const { values, positional } = parseFlags(rest, new Map([['worker', 'value'], ['profile', 'value']]), hintFor(subcommand));
    if (positional.length) throw cliError(`unexpected argument: ${positional[0]}`);
    return { command, subcommand, values };
  }
  if (command === 'change') {
    const subcommands = ['validate', 'export', 'new', 'list', 'status', 'approve', 'confirm', 'skip', 'register'];
    if (!subcommands.includes(subcommand)) throw cliError(`change requires ${subcommands.slice(0, -1).join(', ')}, or ${subcommands.at(-1)}.\n\n${commandHelp('change')}`);
    const allowedByCommand = {
      validate: new Map([['change', 'value'], ['ready', 'flag']]),
      export: new Map([['change', 'value'], ['slice', 'value'], ['out', 'value']]),
      new: new Map([['id', 'value'], ['title', 'value']]),
      list: new Map(),
      status: new Map([['id', 'value']]),
      approve: new Map([['id', 'value'], ['doc', 'value'], ['by', 'value'], ['digest', 'value']]),
      confirm: new Map([['id', 'value'], ['by', 'value'], ['digest', 'value']]),
      skip: new Map([['id', 'value'], ['doc', 'value'], ['by', 'value'], ['reason', 'value']]),
      register: new Map([['id', 'value'], ['update', 'flag'], ['by', 'value'], ['reason', 'value'], ['digest', 'value']]),
    };
    const { values, positional } = parseFlags(rest, allowedByCommand[subcommand], hintFor(subcommand));
    if (positional.length) throw cliError(`unexpected argument: ${positional[0]}`);
    return { command, subcommand, values };
  }
  if (command === 'task') {
    if (!['add', 'update', 'approve', 'packet', 'apply', 'verify', 'review', 'close', 'supersede'].includes(subcommand)) throw cliError(`task requires add, update, approve, packet, apply, verify, review, close, or supersede.\n\n${commandHelp('task')}`);
    const allowedByCommand = {
      add: new Map([['id', 'value'], ['brief', 'value'], ['context', 'value'], ['checks', 'value'], ['depends-on', 'list'], ['allow', 'list'], ['protect', 'list'], ['preparation', 'list'], ['feature', 'value'], ['worker', 'value'], ['worker-reason', 'value']]),
      update: new Map([['id', 'value'], ['by', 'value'], ['reason', 'value'], ['brief', 'value'], ['context', 'value'], ['checks', 'value'], ['allow', 'list'], ['protect', 'list'], ['preparation', 'list'], ['depends-on', 'list'], ['worker', 'value'], ['worker-reason', 'value']]),
      approve: new Map([['id', 'value'], ['by', 'value'], ['reason', 'value']]),
      packet: new Map([['id', 'value']]),
      apply: new Map([['id', 'value'], ['run', 'value'], ['by', 'value'], ['exclude', 'list']]),
      verify: new Map([['id', 'value'], ['run', 'value']]),
      review: new Map([['id', 'value'], ['by', 'value'], ['verdict', 'value'], ['evidence', 'value'], ['candidate-paths', 'list']]),
      close: new Map([['id', 'value'], ['by', 'value'], ['reason', 'value']]),
      supersede: new Map([['id', 'value'], ['with', 'list'], ['by', 'value'], ['reason', 'value']]),
    };
    const allowed = allowedByCommand[subcommand];
    const { values, positional } = parseFlags(rest, allowed, hintFor(subcommand));
    if (positional.length) throw cliError(`unexpected argument: ${positional[0]}`);
    return { command, subcommand, values };
  }
  if (command === 'worker') {
    if (!['run', 'start', 'status', 'stop', 'settings', 'events', 'set', 'remove', 'default'].includes(subcommand)) throw cliError(`worker requires run, start, status, stop, events, settings, set, remove, or default.\n\n${commandHelp('worker')}`);
    const allowedBySubcommand = {
      set: new Map([['worker', 'value'], ['provider', 'value'], ['model', 'value'], ['profile', 'value'], ['type', 'value'], ['opencode-config', 'value'], ['timeout-ms', 'value'], ['idle-ms', 'value'], ['max-tool-calls', 'value']]),
      remove: new Map([['worker', 'value']]),
      default: new Map([['worker', 'value']]),
      settings: new Map([['worker', 'value'], ['profile', 'value'], ['entry-kind', 'value'], ['observed-reasoning-tokens', 'value']]),
      status: new Map([['id', 'value']]),
      stop: new Map([['id', 'value'], ['wait-ms', 'value']]),
      events: new Map([['run', 'value'], ['after', 'value'], ['limit', 'value']]),
    };
    const allowed = allowedBySubcommand[subcommand]
      ?? new Map([['task', 'value'], ['worker', 'value'], ['profile', 'value'], ['base-run', 'value'], ['baseline-run', 'value'], ['escalated-from', 'value']]);
    const { values, positional } = parseFlags(rest, allowed, hintFor(subcommand));
    if (positional.length) throw cliError(`unexpected argument: ${positional[0]}`);
    if (['set', 'remove', 'default'].includes(subcommand)) requiredOption(values, 'worker');
    if (subcommand === 'stop') values['wait-ms'] = parseWaitMs(values['wait-ms']);
    if (subcommand === 'events') {
      values.after = parseEventsNumber('--after', values.after, 0, 0);
      values.limit = Math.min(parseEventsNumber('--limit', values.limit, 1, EVENTS_DEFAULT_LIMIT), EVENTS_MAX_LIMIT);
    }
    return { command, subcommand, values };
  }
  if (command === 'bench') {
    if (subcommand === 'qualification') {
      const [action, ...actionRest] = rest;
      if (action !== 'show') throw cliError(`bench qualification requires show.\n\n${commandHelp('bench', 'qualification show')}`);
      const { values, positional } = parseFlags(actionRest, new Map([
        ['record', 'value'], ['suite', 'value'], ['worker', 'value'],
      ]), hintFor('qualification show'));
      if (positional.length) throw cliError(`unexpected argument: ${positional[0]}`);
      return { command, subcommand, action, values };
    }
    if (!['run', 'qualify', 'rescore'].includes(subcommand)) throw cliError(`bench requires run, qualify, or rescore.\n\n${commandHelp('bench')}`);
    const allowedBySubcommand = {
      run: new Map([['worker', 'value'], ['profile', 'value'], ['suite', 'value'], ['repeat', 'value'], ['entry-kind', 'value'], ['confirm-settings', 'value'], ['ack-finding', 'list'], ['observed-reasoning-tokens', 'value']]),
      qualify: new Map([['results', 'list'], ['suite', 'value'], ['worker', 'value'], ['target', 'list']]),
      rescore: new Map([['record', 'value'], ['target', 'list']]),
    };
    const { values, positional } = parseFlags(rest, allowedBySubcommand[subcommand], hintFor(subcommand));
    if (positional.length) throw cliError(`unexpected argument: ${positional[0]}`);
    return { command, subcommand, values };
  }
  if (command === 'usage') {
    if (!['record', 'import', 'report'].includes(subcommand)) throw cliError(`usage requires record, import, or report.\n\n${commandHelp('usage')}`);
    const allowedBySubcommand = {
      record: new Map([
        ['phase', 'value'], ['model', 'value'], ['input', 'value'], ['output', 'value'],
        ['reasoning', 'value'], ['cache-read', 'value'], ['cache-write', 'value'], ['total', 'value'],
        ['task', 'value'], ['feature', 'value'],
      ]),
      import: new Map([['file', 'value']]),
      report: new Map([['feature', 'value']]),
    };
    const { values, positional } = parseFlags(rest, allowedBySubcommand[subcommand], hintFor(subcommand));
    if (positional.length) throw cliError(`unexpected argument: ${positional[0]}`);
    return { command, subcommand, values };
  }
  if (command === 'feature') {
    if (!['accept', 'report'].includes(subcommand)) throw cliError(`feature requires accept or report.\n\n${commandHelp('feature')}`);
    const allowed = subcommand === 'accept'
      ? new Map([['feature', 'value'], ['by', 'value'], ['reason', 'value']])
      : new Map([['feature', 'value']]);
    const { values, positional } = parseFlags(rest, allowed, hintFor(subcommand));
    if (positional.length) throw cliError(`unexpected argument: ${positional[0]}`);
    return { command, subcommand, values };
  }
  if (command === 'phase') {
    if (!['record', 'research', 'status', 'advance'].includes(subcommand)) throw cliError(`phase requires record, research, status, or advance.\n\n${commandHelp('phase')}`);
    const allowedBySubcommand = {
      record: new Map([['phase', 'value'], ['feature', 'value'], ['proposal', 'value'], ['context', 'value'], ['by', 'value'], ['reason', 'value'], ['predecessor', 'value'], ['worker', 'value']]),
      research: new Map([['phase', 'value'], ['feature', 'value'], ['proposal', 'value'], ['context', 'value'], ['by', 'value'], ['reason', 'value'], ['predecessor', 'value'], ['worker', 'value']]),
      status: new Map([['feature', 'value'], ['worker', 'value']]),
      advance: new Map([['from', 'value'], ['to', 'value'], ['feature', 'value'], ['record', 'value'], ['by', 'value'], ['reason', 'value'], ['worker', 'value']]),
    };
    const { values, positional } = parseFlags(rest, allowedBySubcommand[subcommand], hintFor(subcommand));
    if (positional.length) throw cliError(`unexpected argument: ${positional[0]}`);
    return { command, subcommand, values };
  }
  if (command === 'slice-tests') {
    const flags = {
      report: ['feature'], dataset: ['feature', 'partition'], status: ['id'], check: ['id', 'event'],
      assess: ['id', 'run', 'change', 'implementer', 'producer', 'provider-config', 'credential-env'],
      review: ['id', 'event', 'input-digest', 'reviewer', 'strength', 'attested', 'verdict', 'evidence'],
    };
    if (!Object.hasOwn(flags, subcommand)) throw cliError(`slice-tests requires assess, status, check, review, report, or dataset.\n\n${commandHelp('slice-tests')}`);
    const { values, positional } = parseFlags(rest, new Map(flags[subcommand].map((flag) => [flag, 'value'])), hintFor(subcommand));
    if (positional.length) throw cliError(`unexpected argument: ${positional[0]}`);
    return { command, subcommand, values };
  }
  if (command === 'status') {
    const { values, positional } = parseFlags([subcommand, ...rest].filter((value) => value !== undefined), new Map([['feature', 'value']]), hintFor());
    if (positional.length) throw cliError(`unexpected argument: ${positional[0]}`);
    return { command, values };
  }
  if (command === 'next') {
    if (subcommand !== undefined) throw cliError(`unexpected argument: ${subcommand}`);
    return { command, values: {} };
  }
  throw cliError(unknownCommandHelp(command), 'UNKNOWN_COMMAND');
}

function parseWaitMs(value) {
  if (value === undefined) return STOP_WAIT_MS_DEFAULT;
  if (!/^\d+$/.test(value) || Number(value) > STOP_WAIT_MS_MAX) throw cliError(`--wait-ms must be an integer from 0 to ${STOP_WAIT_MS_MAX}`);
  return Number(value);
}

const LAUNCH_ID_PATTERN = /^launch-[a-f0-9-]{36}$/;

function launchId(value) {
  if (typeof value !== 'string' || !LAUNCH_ID_PATTERN.test(value)) {
    throw cliError('launch id must be a TinySDD launch identifier', 'INVALID_LAUNCH_ID');
  }
  return value;
}

async function launchDirectory(project, id, { allowMissing = true } = {}) {
  const root = await canonicalProjectRoot(project);
  const tinysdd = await assertInternalPath(root, ['.tinysdd'], { allowMissing: false, requireDirectory: true });
  const launches = await assertInternalPath(root, ['.tinysdd', 'launches'], { allowMissing: true });
  if (allowMissing) await ensureDirectory(launches);
  const directory = await assertInternalPath(root, ['.tinysdd', 'launches', id], { allowMissing });
  return { root, tinysdd, launches, directory };
}

async function startWorker(project, options) {
  if (!options.task) throw cliError('--task requires a value');
  const selection = await selectTaskWorker(project, options.task, options.worker);
  const resolved = await configShow(project, { worker: selection.workerName, profile: options.profile });
  if (!resolved.workerName) throw tinyError('WORKER_NOT_SELECTED', 'no worker selected; configure defaultWorker or pass --worker');
  // Fail before detaching when the runner cannot honor the configured request, so
  // an agent does not poll a launch that was never going to run as configured.
  let preflight;
  try {
    const runner = workerRunner(resolved.worker.type);
    if (!runner) throw new Error(`Unsupported worker adapter: ${String(resolved.worker.type ?? 'missing')}`);
    preflight = await runner.preflight({ worker: resolved.worker, profile: resolved.profile });
  } catch (error) {
    throw tinyError('WORKER_PREFLIGHT_FAILED', error instanceof Error ? error.message : String(error));
  }
  if (preflight.errors.length > 0) {
    throw tinyError('WORKER_PREFLIGHT_FAILED', `worker preflight failed: ${preflight.errors.join('; ')}`, { errors: preflight.errors, warnings: preflight.warnings });
  }
  const packet = options['baseline-run']
    ? await resolveBenchmarkPacket(project, options.task)
    : await resolveTaskPacket(project, options.task);
  // Refused before the launch directory exists, as runWorker refuses before it writes anything.
  await refuseMissingDependencyMounts({
    projectRoot: resolved.projectRoot,
    checks: packet.checks ?? null,
    availability: probeCheckRunner({ test: false }, undefined, workerRunner(resolved.worker.type)),
  });
  const warnings = declaredRunCheckWarningsForPacket(packet);
  const planWarnings = await planWarningsFor(project, options.task);
  const qualification = await assessQualification({
    projectRoot: resolved.projectRoot,
    resolved,
    workerName: resolved.workerName,
    checksDeclared: packet.checks !== undefined && packet.checks !== null,
  });
  const qualificationWarnings = qualification.warnings ?? [];
  const id = `launch-${randomUUID()}`;
  const location = await launchDirectory(project, id);
  await ensureDirectory(location.directory);
  const requestPath = join(location.directory, 'request.json');
  await atomicWriteJson(requestPath, {
    schemaVersion: 1,
    id,
    taskId: options.task,
    worker: resolved.workerName,
    requestedAt: new Date().toISOString(),
    status: 'starting',
  });
  const launcher = fileURLToPath(new URL('../src/worker-launcher.mjs', import.meta.url));
  // The launcher repeats the selection, so an explicit --worker is passed only when one was given.
  const child = spawn(process.execPath, [launcher, location.root, options.task, options.worker ?? '', location.directory, options['base-run'] ?? '', options['baseline-run'] ?? '', options.profile ?? '', options['escalated-from'] ?? '', cliProjectFlag ?? ''], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  await atomicWriteJson(requestPath, {
    schemaVersion: 1,
    id,
    taskId: options.task,
    worker: resolved.workerName,
    workerSource: selection.source,
    ...(options['escalated-from'] ? { escalatedFrom: options['escalated-from'] } : {}),
    ...(options['base-run'] ? { baseRun: options['base-run'] } : {}),
    ...(options['baseline-run'] ? { baselineRun: options['baseline-run'] } : {}),
    ...(options.profile ? { profile: options.profile } : {}),
    ...(cliProjectFlag ? { project: cliProjectFlag } : {}),
    requestedAt: new Date().toISOString(),
    status: 'running',
    pid: child.pid,
  });
  return {
    id,
    taskId: options.task,
    worker: resolved.workerName,
    status: 'running',
    pid: child.pid,
    statusCommand: `tinysdd worker status --id ${id}`,
    qualification,
    preflight: { thinking: preflight.thinking, maxTokens: preflight.maxTokens, warnings: [...preflight.warnings, ...(firstWriteProfileNotice(resolved.limitProvenance, resolved.profile?.id) ? [firstWriteProfileNotice(resolved.limitProvenance, resolved.profile?.id)] : []), ...qualificationWarnings] },
    ...((warnings.length > 0 || qualificationWarnings.length > 0 || planWarnings.length > 0) ? { warnings: [...warnings, ...qualificationWarnings, ...planWarnings] } : {}),
  };
}

async function declaredRunCheckWarnings(project, options) {
  const packet = options['baseline-run']
    ? await resolveBenchmarkPacket(project, options.task)
    : await resolveTaskPacket(project, options.task);
  return declaredRunCheckWarningsForPacket(packet);
}

function declaredRunCheckWarningsForPacket(packet) {
  if (packet.checks === undefined || packet.checks === null) return [];
  const runner = checkRunnerAvailable();
  return runner.available ? [] : [`run_checks unavailable: ${runner.reason}`];
}

async function runWorkerCommand(project, options) {
  const warnings = await declaredRunCheckWarnings(project, options);
  try {
    const data = await dispatchWorker(project, {
      taskId: options.task,
      worker: options.worker,
      profile: options.profile,
      project: cliProjectFlag,
      baseRunId: options['base-run'],
      baselineRunId: options['baseline-run'],
      escalatedFrom: options['escalated-from'],
    });
    return warnings.length === 0 ? data : { ...data, warnings: [...new Set([...warnings, ...(data.warnings ?? [])])] };
  } catch (error) {
    if (warnings.length > 0 && error && typeof error === 'object') error.cliWarnings = warnings;
    throw error;
  }
}

function parseBenchmarkRepeat(value) {
  if (value === undefined) return undefined;
  if (!/^\d+$/u.test(value)) throw cliError('--repeat must be an integer from 1 to 1000');
  const repeat = Number(value);
  if (!Number.isSafeInteger(repeat) || repeat < 1 || repeat > 1000) {
    throw cliError('--repeat must be an integer from 1 to 1000');
  }
  return repeat;
}

function parseQualificationTargets(values) {
  if (values === undefined) return {};
  const targets = {};
  for (const value of values) {
    const separator = value.indexOf('=');
    if (separator <= 0 || separator === value.length - 1) throw cliError('--target must use ROLE=NUMBER');
    const role = value.slice(0, separator);
    if (!BENCHMARK_ROLES.includes(role)) throw cliError(`--target role must be one of ${BENCHMARK_ROLES.join(', ')}`);
    const raw = value.slice(separator + 1);
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) throw cliError('--target number must be finite and between 0 and 1');
    if (Object.hasOwn(targets, role)) throw cliError(`duplicate --target role: ${role}`);
    targets[role] = parsed;
  }
  return targets;
}

async function resolveBenchmarkSuite(project, requested) {
  try {
    return await resolveCurrentBenchmarkSuite(project, requested);
  } catch (error) {
    if (error?.code === 'QUALIFICATION_UNAVAILABLE') throw cliError(error.message, 'QUALIFICATION_SUITE_UNAVAILABLE');
    throw error;
  }
}

function observedReasoningTokens(options) {
  const raw = options['observed-reasoning-tokens'];
  if (raw === undefined) return undefined;
  if (!/^\d+$/u.test(raw) || !Number.isSafeInteger(Number(raw))) throw cliError('--observed-reasoning-tokens must be a non-negative integer');
  return Number(raw);
}

async function workerSettingsCommand(project, options) {
  const resolved = await configShow(project, { worker: options.worker, profile: options.profile });
  if (!resolved.worker) throw tinyError('WORKER_NOT_SELECTED', 'no worker selected; pass --worker');
  return inspectEffectiveModelSettings({ worker: resolved.worker, profile: resolved.profile, entryKind: options['entry-kind'], observedReasoningTokens: observedReasoningTokens(options) });
}

async function runBenchmarkCommand(project, options) {
  if (!options.worker) throw cliError('--worker requires a value');
  const repeat = parseBenchmarkRepeat(options.repeat);
  const resolved = await configShow(project, { worker: options.worker, profile: options.profile });
  if (!resolved.workerName || !resolved.worker) throw tinyError('WORKER_NOT_SELECTED', 'no worker selected; pass --worker');
  const suite = await resolveBenchmarkSuite(resolved.projectRoot, options.suite ?? resolved.config?.qualification?.suite ?? 'bench');
  const settingsConfirmation = { entryKind: options['entry-kind'], settingsDigest: options['confirm-settings'], acknowledgedFindings: options['ack-finding'] ?? [], observedReasoningTokens: observedReasoningTokens(options) };
  process.stderr.write(`Benchmark ${suite.relative} started with worker ${resolved.workerName}.\n`);
  const pinned = benchmarkWorker(resolved);
  const result = await runBenchmark({
    projectRoot: resolved.projectRoot,
    suiteRoot: suite.root,
    suitePath: suite.path,
    repeat,
    settingsConfirmation,
    worker: pinned,
    workerName: resolved.workerName,
    profile: resolved.profile,
    model: resolved.worker.modelMetadata,
    maxCheckRuns: pinned.limits.maxCheckRuns,
  });
  const warnings = [
    ...(result.config.checkRunner.available ? [] : [`run_checks unavailable: ${result.config.checkRunner.reason}`]),
    ...(result.effectiveModelSettings?.findings ?? []).map((finding) => `${finding.code}: ${finding.message}`),
  ];
  process.stderr.write(`Benchmark complete: ${result.invocation.caseResults.length} attempt(s); results ${result.directory}\n`);
  return warnings.length === 0 ? result : { ...result, warnings };
}

function suiteFilePath(suite) {
  return suite.relative.endsWith('/suite.json') ? suite.relative : `${suite.relative}/suite.json`;
}

function qualificationApplicabilityUnavailable() {
  return { status: 'not_checked', reason: 'current_identity_unavailable' };
}

async function currentQualificationIdentity(project, suite, workerName) {
  const resolved = await configShow(project, { worker: workerName });
  if (!resolved.workerName || !resolved.worker) return { resolved, applicability: qualificationApplicabilityUnavailable() };
  const pinned = benchmarkWorker(resolved);
  const current = await inspectBenchmarkIdentity({
    projectRoot: resolved.projectRoot,
    suiteRoot: suite.root,
    suitePath: suite.path,
    worker: pinned,
    profile: resolved.profile,
    model: resolved.worker.modelMetadata,
    maxCheckRuns: pinned.limits.maxCheckRuns,
  });
  return { resolved, current };
}

async function qualifyBenchmarkCommand(project, options) {
  const resultPaths = options.results;
  if (!Array.isArray(resultPaths) || resultPaths.length === 0) throw cliError('--results requires a value');
  let configured = { config: {} };
  try {
    configured = await configShow(project, { worker: options.worker });
  } catch (error) {
    if (options.worker !== undefined || error?.code !== 'CONFIG_MISSING') throw error;
  }
  const requestedSuite = options.suite ?? configured.config?.qualification?.suite ?? 'bench';
  const suite = await resolveBenchmarkSuite(project, requestedSuite);
  const targets = parseQualificationTargets(options.target);
  const anchor = await readQualificationEvidence({
    projectRoot: project,
    results: [resultPaths[0]],
    suitePath: suiteFilePath(suite),
  });
  const evidence = await readQualificationEvidencePool({
    projectRoot: project,
    results: resultPaths,
    suitePath: suiteFilePath(suite),
    configDigest: anchor.configDigest,
  });
  const built = buildQualificationRecord({
    observations: evidence.observations,
    source: evidence.source,
    roster: evidence.roster,
    configIdentity: evidence.configIdentity,
    configDigest: evidence.configDigest,
    suite: evidence.suite,
    targets,
  });
  const current = options.worker === undefined ? { resolved: undefined, current: undefined } : await currentQualificationIdentity(project, suite, options.worker);
  const applicability = current.current === undefined
    ? qualificationApplicabilityUnavailable()
    : compareQualificationApplicability(built, current.current);
  const stored = await accumulateQualificationRecord(project, built, {
    // A registry profile chosen by id lives outside the project, so the store
    // cannot re-read it; the config identity in the record still binds it.
    ...(current.resolved?.workerName ? (isProfileId(current.resolved.worker.profile) ? {
      profilePath: null,
      workerName: current.resolved.workerName,
    } : {
      profilePath: current.resolved.worker.profile ?? null,
      profile: current.resolved.profile,
      workerName: current.resolved.workerName,
    }) : {}),
    targets,
  });
  return {
    record: stored.record,
    path: stored.path,
    sha256: stored.sha256,
    applicability,
    duplicateInputs: evidence.duplicateInputs,
    registeredInputs: evidence.registeredInputs,
    configurationCauses: summarizeConfigurationCauses(evidence.observations),
  };
}

async function rescoreBenchmarkCommand(project, options) {
  const recordPath = requiredOption(options, 'record');
  const loaded = await readQualificationRecord(project, recordPath);
  const rescored = rescoreQualificationRecord(loaded.record, parseQualificationTargets(options.target));
  const stored = await replaceQualificationRecord(project, rescored);
  return { record: stored.record, path: stored.path, sha256: stored.sha256, applicability: qualificationApplicabilityUnavailable() };
}

async function showQualificationCommand(project, options) {
  const loaded = await readQualificationRecord(project, requiredOption(options, 'record'));
  let applicability = qualificationApplicabilityUnavailable();
  if (options.worker !== undefined && options.suite !== undefined) {
    const suite = await resolveBenchmarkSuite(project, options.suite);
    const current = await currentQualificationIdentity(project, suite, options.worker);
    applicability = current.current === undefined ? applicability : compareQualificationApplicability(loaded.record, current.current);
  }
  return { record: loaded.record, path: loaded.path, sha256: loaded.sha256, applicability };
}

async function loadLaunch(project, rawId) {
  const id = launchId(rawId);
  let location;
  try {
    location = await launchDirectory(project, id, { allowMissing: false });
  } catch (error) {
    if (error?.code === 'PATH_NOT_FOUND') throw cliError(`launch not found: ${id}`, 'LAUNCH_NOT_FOUND');
    throw error;
  }
  let info;
  try {
    const stat = await lstat(location.directory);
    if (!stat.isDirectory()) throw cliError('launch path is not a directory', 'INVALID_LAUNCH');
    info = await readJsonFile(join(location.directory, 'request.json'), { code: 'LAUNCH_MALFORMED' });
  } catch (error) {
    if (error?.code === 'ENOENT') throw cliError(`launch not found: ${id}`, 'LAUNCH_NOT_FOUND');
    throw error;
  }
  if (!info?.value || info.value.id !== id) throw cliError(`launch not found: ${id}`, 'LAUNCH_NOT_FOUND');
  // request.json is a launch-time snapshot. Expose its stored status as
  // launchStatus so pollers cannot mistake it for the current data.status.
  const { status: launchStatus, ...requestFields } = info.value;
  return { id, location, pid: info.value.pid, request: { ...requestFields, launchStatus } };
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

function parseEventsNumber(flag, raw, min, fallback) {
  if (raw === undefined) return fallback;
  const value = /^\d+$/u.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < min) throw cliError(`${flag} must be an integer of at least ${min}`);
  return value;
}

async function workerEvents(project, options) {
  return readWorkerEvents(project, requiredOption(options, 'run'), { after: options.after, limit: options.limit });
}

// Worker-written text reaches the terminal: one line, no control or format characters.
function terminalText(value) {
  if (typeof value !== 'string') return value;
  return value.replace(/[\p{Cc}\p{Cf}\u2028\u2029\s]+/gu, ' ').trim().slice(0, 100);
}

function describeEvent(event) {
  const time = terminalText(event.time)?.slice(11, 19) || '--:--:--';
  let detail;
  if (event.kind === 'tool_call') detail = `${terminalText(event.tool)}${event.path ? ` ${terminalText(event.path)}` : ''}`;
  else if (event.kind === 'tool_result') detail = `${terminalText(event.tool)} ${event.ok ? 'ok' : 'error'} ${terminalText(event.text)}`;
  else if (event.kind === 'check_run') detail = `${terminalText(event.checkId) ?? '?'} ${event.passed ? 'passed' : `failed (exit ${event.exitCode ?? 'none'}${event.timedOut ? ', timed out' : ''})`}`;
  else if (event.kind === 'usage') detail = `input ${event.input ?? '?'} output ${event.output ?? '?'} total ${event.totalTokens ?? '?'}`;
  else if (event.kind === 'outcome') detail = terminalText(event.outcome);
  else if (event.kind === 'other') detail = terminalText(event.type);
  else detail = terminalText(event.text);
  return `${event.index} ${time} ${terminalText(event.kind)} ${detail}`.trimEnd();
}

function renderWorkerEvents(data) {
  for (const event of data.events) process.stdout.write(`${describeEvent(event)}\n`);
  process.stdout.write(`next --after ${data.nextCursor}${data.hasMore ? ' (more)' : ''}${data.complete ? ` (complete${data.outcome ? `, outcome ${terminalText(data.outcome)}` : ''})` : ''}\n`);
}

async function workerStatus(project, options) {
  const { id, location, pid, request } = await loadLaunch(project, options.id);
  const result = await readJsonFile(join(location.directory, 'result.json'), { code: 'LAUNCH_MALFORMED' });
  const stop = await readJsonFile(join(location.directory, 'stop.json'), { code: 'LAUNCH_MALFORMED' });
  const stopFields = stop ? { stopRequestedAt: stop.value?.requestedAt ?? null } : {};
  if (result) {
    // The continue command is computed from the stored result, so launches made before it existed get it too (#299).
    const continuation = await launchContinuation(project, request, result.value?.data);
    return { id, status: 'finished', ...stopFields, request, result: result.value, ...(continuation ?? {}) };
  }
  if (!pidAlive(pid)) return { id, status: 'interrupted', ...stopFields, request };
  return { id, status: stop ? 'stopping' : 'running', ...stopFields, request };
}

async function workerStop(project, options) {
  const { id, location, pid, request } = await loadLaunch(project, options.id);
  const resultPath = join(location.directory, 'result.json');
  const stopPath = join(location.directory, 'stop.json');
  const readResult = () => readJsonFile(resultPath, { code: 'LAUNCH_MALFORMED' });
  const finished = async (result, stopRequested) => ({ id, status: 'finished', stopRequested, request, result: result.value, ...(await launchContinuation(project, request, result.value?.data) ?? {}) });
  const early = await readResult();
  if (early) return finished(early, false);
  if (!pidAlive(pid)) return { id, status: 'interrupted', stopRequested: false, request };
  if (process.platform !== 'linux') throw tinyError('UNSUPPORTED_PLATFORM', 'worker stop requires Linux /proc to verify the launcher');
  if (!await isLaunchLauncher(pid, location.directory)) {
    throw tinyError('LAUNCH_NOT_OURS', `process ${pid} is alive but is not the launcher of ${id}; refusing to signal it`);
  }
  // The launcher handles one SIGTERM; a second one would kill it before it
  // finalizes, so a repeated stop only waits.
  if (!await readJsonFile(stopPath, { code: 'LAUNCH_MALFORMED' })) {
    await atomicWriteJson(stopPath, { schemaVersion: 1, id, requestedAt: new Date().toISOString() });
    try {
      process.kill(pid, 'SIGTERM');
    } catch (error) {
      await unlink(stopPath).catch(() => {});
      // The launcher exited on its own between the checks and the signal.
      if (error?.code === 'ESRCH') {
        const late = await readResult();
        return late ? await finished(late, false) : { id, status: 'interrupted', stopRequested: false, request };
      }
      throw error;
    }
  }
  const deadline = Date.now() + options.waitMs;
  for (;;) {
    const result = await readResult();
    if (result) return await finished(result, true);
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(200, remaining)));
  }
  return { id, status: 'stopping', stopRequested: true, request, statusCommand: `tinysdd worker status --id ${id}` };
}

function requiredOption(options, name) {
  const value = options[name];
  if (typeof value !== 'string' || value.length === 0) throw cliError(`--${name} requires a value`);
  return value;
}

function parseUsageToken(value, flag) {
  if (typeof value !== 'string' || !/^\d+$/u.test(value)) throw cliError(`${flag} must be a nonnegative safe integer`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw cliError(`${flag} must be a nonnegative safe integer`);
  return parsed;
}

async function recordUsageCommand(project, options) {
  if (options.task === undefined && options.feature === undefined) throw cliError('--task or --feature is required for usage attribution');
  const record = await appendUsageRecord(project, {
    phase: requiredOption(options, 'phase'),
    model: requiredOption(options, 'model'),
    input: parseUsageToken(requiredOption(options, 'input'), '--input'),
    output: parseUsageToken(requiredOption(options, 'output'), '--output'),
    ...(options.reasoning === undefined ? {} : { reasoning: parseUsageToken(options.reasoning, '--reasoning') }),
    ...(options['cache-read'] === undefined ? {} : { cacheRead: parseUsageToken(options['cache-read'], '--cache-read') }),
    ...(options['cache-write'] === undefined ? {} : { cacheWrite: parseUsageToken(options['cache-write'], '--cache-write') }),
    ...(options.total === undefined ? {} : { totalTokens: parseUsageToken(options.total, '--total') }),
    ...(options.task === undefined ? {} : { taskId: options.task }),
    ...(options.feature === undefined ? {} : { feature: options.feature }),
  });
  return { record };
}

async function readUsageImportFile(project, requested) {
  const relative = normalizeProjectRelative(requiredOption({ file: requested }, 'file'), '--file');
  const path = await assertInternalPath(project, relative.split('/'), { allowMissing: false });
  const info = await lstat(path);
  if (!info.isFile()) throw tinyError('INVALID_FILE', `usage import file must be a regular file: ${relative}`);
  if (info.size > USAGE_LEDGER_MAX_BYTES) throw tinyError('USAGE_IMPORT_TOO_LARGE', `usage import exceeds ${USAGE_LEDGER_MAX_BYTES} bytes`);
  return readFile(path, 'utf8');
}

async function importUsageCommand(project, options) {
  const text = await readUsageImportFile(project, options.file);
  const records = await importUsageRecords(project, text);
  return { records };
}

function reportMetricText(report, component) {
  const value = report?.[component] ?? 'UNKNOWN';
  if (value !== 'UNKNOWN') return String(value);
  const known = report?.knownSubtotals?.[component];
  return known === null || known === undefined ? 'UNKNOWN' : `UNKNOWN (known subtotal ${known})`;
}

function renderUsageReport(data) {
  const state = data.accepted === true
    ? (data.stale ? 'accepted snapshot, stale' : 'accepted snapshot, current')
    : 'live report, not accepted';
  const frontier = data.report?.frontier?.totals;
  const local = data.report?.local?.totals;
  process.stdout.write(`Feature ${data.feature}: ${state}\n`);
  process.stdout.write(`Frontier input ${reportMetricText(frontier, 'input')}; output ${reportMetricText(frontier, 'output')}\n`);
  process.stdout.write(`Local input ${reportMetricText(local, 'input')}; output ${reportMetricText(local, 'output')}\n`);
}

function qualificationStatusLabel(status) {
  if (status === 'qualified') return 'qualified';
  if (status === 'not_qualified') return 'not qualified';
  return 'insufficient evidence';
}

function qualificationBoundLabel(value, reason) {
  if (value === null) return `unavailable (${reason ?? 'unknown'})`;
  return String(value);
}

function renderSetup(data) {
  const status = (value) => value ? 'ready' : 'not ready';
  process.stdout.write(`TinySDD ${data.version} skills installed.\n`);
  process.stdout.write(`Node ${data.checks.node.version}: ${status(data.checks.node.supported)} (requires ${data.checks.node.minimum})\n`);
  process.stdout.write(`Pi ${data.checks.pi.version ?? 'not found'}: ${data.checks.pi.supported ? 'ready' : data.checks.pi.status}\n`);
  process.stdout.write(`Worker sandbox: ${data.checks.sandbox.worker.supported ? data.checks.sandbox.worker.sandbox : 'unavailable'}\n`);
  process.stdout.write(`run_checks: ${data.checks.sandbox.checks.available ? 'available' : `unavailable (${data.checks.sandbox.checks.reason})`}\n`);
  process.stdout.write(`Explicit Pi models: ${data.checks.models.usable ? 'found' : data.checks.models.status}\n`);
  process.stdout.write(`Worker readiness: ${data.ready ? 'ready for an authorized smoke' : 'not ready'}\n`);
  for (const step of data.nextSteps ?? []) process.stdout.write(`Next: ${step}\n`);
}

function renderQualification(data) {
  const record = data.record;
  process.stdout.write(`Qualification ${record.suite.id}@${record.suite.version}\n`);
  for (const [role, score] of Object.entries(record.roles)) {
    process.stdout.write(`Role ${role}: ${qualificationStatusLabel(score.status)}\n`);
    process.stdout.write(`n: ${score.n}; passes: ${score.passes}; lowerBound: ${score.lowerBound}; upperBound: ${score.upperBound}; target: ${score.target}\n`);
    process.stdout.write(`passesToQualify: ${qualificationBoundLabel(score.passesToQualify, score.passesToQualifyReason)} (best-case bound, not a prediction)\n`);
    process.stdout.write(`failuresToRuleOut: ${qualificationBoundLabel(score.failuresToRuleOut, score.failuresToRuleOutReason)} (best-case bound, not a prediction)\n`);
  }
  if (data.configurationCauses?.responseTokenLimitCount > 0) {
    process.stdout.write(`Configuration-limited: ${data.configurationCauses.responseTokenLimitCount} response_token_limit attempt(s). ${data.configurationCauses.interpretation}\n`);
  }
  if (data.applicability) process.stdout.write(`Applicability: ${data.applicability.status}\n`);
  if (data.path) process.stdout.write(`Record: ${data.path}\n`);
  for (const duplicate of data.duplicateInputs ?? []) process.stdout.write(`Duplicate input ignored: ${duplicate}\n`);
}

// Configuration questions only; instructions are added to the JSON by hand.
const PROFILE_WIZARD_FIELDS = [
  { flag: 'route', key: 'route', required: true, question: 'Worker model id (the exact Pi model / route)' },
  { flag: 'id', key: 'id', question: 'Profile id', defaultFrom: (answers) => defaultProfileId(answers.route) },
  { flag: 'context-window', key: 'contextWindow', question: 'Context window in tokens (per request slot)' },
  { flag: 'parallel', key: 'parallel', question: 'Parallel server slots' },
  { flag: 'max-tokens', key: 'maxTokens', question: 'Max response tokens (Pi maxTokens)' },
  { flag: 'timeout-ms', key: 'timeoutMs', question: 'Worker timeout in ms' },
  { flag: 'thinking', key: 'thinking', question: `Thinking level (${THINKING_LEVELS.join(', ')})` },
  { flag: 'reasoning', key: 'reasoning', question: 'Model accepts reasoning controls (true or false)' },
  { flag: 'family', key: 'family', question: 'Model family, e.g. gemma4-26b-a4b' },
  { flag: 'quantization', key: 'quantization', question: 'Quantization, e.g. Q4_K_M' },
  { flag: 'server', key: 'server', question: 'Inference server, e.g. llama.cpp' },
  { flag: 'thinking-format', key: 'thinkingFormat', question: 'Thinking format (openai, qwen-chat-template, ...)', ask: false },
  { flag: 'supports-developer-role', key: 'supportsDeveloperRole', question: 'Supports developer role (true or false)', ask: false },
  { flag: 'thinking-token-budget-field', key: 'thinkingTokenBudgetField', question: 'Thinking token budget field', ask: false },
  { flag: 'thinking-budget-minimal', key: 'thinkingBudgetMinimal', question: 'Minimal thinking token cap', ask: false },
  { flag: 'thinking-budget-low', key: 'thinkingBudgetLow', question: 'Low thinking token cap', ask: false },
  { flag: 'thinking-budget-medium', key: 'thinkingBudgetMedium', question: 'Medium thinking token cap', ask: false },
  { flag: 'thinking-budget-high', key: 'thinkingBudgetHigh', question: 'High thinking token cap', ask: false },
];

async function profileWizardAnswers(values, interactive) {
  const answers = {};
  for (const field of PROFILE_WIZARD_FIELDS) if (values[field.flag] !== undefined) answers[field.key] = values[field.flag];
  if (!interactive) return answers;
  const { createInterface } = await import('node:readline');
  // Reading lines through the iterator keeps answers that arrive before their
  // question is printed (pasted or piped input).
  const prompt = createInterface({ input: process.stdin, terminal: false });
  const lines = prompt[Symbol.asyncIterator]();
  try {
    for (const field of PROFILE_WIZARD_FIELDS) {
      if (field.ask === false || answers[field.key] !== undefined) continue;
      const fallback = field.defaultFrom && answers.route ? field.defaultFrom(answers) : undefined;
      process.stderr.write(`${field.question}${fallback ? ` [${fallback}]` : field.required ? '' : ' (empty to skip)'}: `);
      const next = await lines.next();
      const reply = next.done ? '' : next.value.trim();
      if (reply) answers[field.key] = reply;
      else if (fallback) answers[field.key] = fallback;
      if (next.done) break;
    }
  } finally {
    prompt.close();
  }
  return answers;
}

function renderModels(data) {
  if (data.profiles.length === 0) process.stdout.write('No profiles found.\n');
  for (const profile of data.profiles) {
    const numbers = profile.headline
      ? `pass@1 ${Math.round(profile.headline.pass1 * 100)}% pass@2 ${Math.round(profile.headline.pass2 * 100)}%${profile.headline.minutesPerTask === undefined ? '' : ` ${profile.headline.minutesPerTask} min/task`}`
      : 'no benchmark';
    const settings = [
      profile.contextWindow ? `ctx ${profile.contextWindow}` : null,
      profile.maxTokens ? `maxTokens ${profile.maxTokens}` : null,
    ].filter(Boolean).join(', ');
    process.stdout.write(`${profile.id} [${profile.status ?? 'unrated'}, ${profile.location}]${profile.conflict ? ' CONFLICT' : ''}\n`);
    process.stdout.write(`  route: ${profile.route ?? 'not recorded'}${settings ? `; ${settings}` : ''}; ${numbers}\n`);
  }
}

// The --project the operator gave, if any: continue commands name it so they run the same project.
let cliProjectFlag;

async function run(argv) {
  const { args, json, help, version, project, projectSpecified } = extractGlobals(argv);
  cliProjectFlag = projectSpecified ? project : undefined;
  if (version) return { ok: true, data: { version: VERSION }, presentation: 'version' };
  if (help || args[0] === 'help') {
    let topic = args[0] === 'help' ? args.slice(1) : args;
    // `help help` and `help --help` mean the top-level help.
    while (topic[0] === 'help') topic = topic.slice(1);
    const firstFlag = topic.findIndex((token) => token.startsWith('-'));
    const words = firstFlag === -1 ? topic : topic.slice(0, firstFlag);
    const text = words.length === 0
      ? topLevelHelp(VERSION)
      : commandHelp(words[0], words.slice(1).join(' '));
    if (text === undefined) {
      const error = commandHelp(words[0]) === undefined
        ? unknownCommandHelp(words[0])
        : unknownSubcommandHelp(words[0], words.slice(1).join(' '));
      throw cliError(error, 'UNKNOWN_COMMAND');
    }
    return { ok: true, data: { help: text }, presentation: 'help' };
  }
  const parsed = parseCommand(args);
  let data;
  let presentation;
  if (parsed.command === 'setup') {
    if (projectSpecified) throw tinyError('SETUP_PROJECT_UNSUPPORTED', 'setup is global and cannot be combined with --project; use init for project configuration');
    data = await runSetup({ version: VERSION });
    presentation = 'setup';
  }
  else if (parsed.command === 'skills' || (parsed.command === 'profiles' && parsed.subcommand === 'update')) {
    if (projectSpecified) throw tinyError('SETUP_PROJECT_UNSUPPORTED', `${parsed.command} update is global and cannot be combined with --project`);
    data = parsed.command === 'skills' ? await updateSkills({ version: VERSION }) : await updateProfiles({ version: VERSION });
    presentation = `${parsed.command}-update`;
  }
  else if (parsed.command === 'profiles' && parsed.subcommand === 'import') {
    const file = requiredOption(parsed.values, 'file');
    data = await importLocalProfile(project, file);
    presentation = 'profiles-import';
  }
  else if (parsed.command === 'profiles') {
    const answers = await profileWizardAnswers(parsed.values, !json && process.stdin.isTTY === true && process.stderr.isTTY === true);
    data = await writeLocalProfile(project, buildLocalProfile(answers));
    presentation = 'profiles-new';
  }
  else if (parsed.command === 'models') {
    const listed = await listProfiles(project);
    const registry = await readRegistryInfo();
    const profiles = parsed.values.route === undefined ? listed.profiles : listed.profiles.filter((profile) => profile.route === parsed.values.route);
    const warnings = [];
    for (const entry of listed.invalid) warnings.push(`invalid profile ${entry.path}: ${entry.error}`);
    if (!registry.installed) warnings.push(`no profile registry installed at ${registry.dir}; run tinysdd setup (profiles shipped with the CLI are listed)`);
    else if (registry.version !== VERSION) warnings.push(`installed registry is from ${registry.version ?? 'an unknown version'}, CLI is ${VERSION}; run tinysdd profiles update`);
    data = { registry, profiles, invalid: listed.invalid, warnings };
    presentation = 'models';
  }
  else if (parsed.command === 'init') {
    data = await initProject(project, parsed.values);
    presentation = 'init';
  }
  else if (parsed.command === 'config') data = parsed.subcommand === 'show'
    ? await configShow(project, { worker: parsed.values.worker, profile: parsed.values.profile })
    : await configValidate(project, { worker: parsed.values.worker, profile: parsed.values.profile });
  else if (parsed.command === 'status') {
    const state = await readControllerState(project);
    data = await controllerStatus(project, { feature: parsed.values.feature, state });
    const plan = await planStatusFor(project, data.tasks, state);
    if (plan.changes.length > 0) data = { ...data, planChanges: plan.changes };
    if (plan.problems.length > 0) data = { ...data, planProblems: plan.problems };
    return { ok: true, data, presentation: 'status' };
  }
  else if (parsed.command === 'next') data = await controllerNext(project);
  else if (parsed.command === 'change' && parsed.subcommand === 'validate') {
    const plan = await buildRegistrationPlan({ projectRoot: project, changePath: requiredOption(parsed.values, 'change'), requireReady: parsed.values.ready === true });
    data = {
      schemaVersion: plan.schemaVersion,
      changeId: plan.changeId,
      readiness: plan.readiness,
      warnings: plan.warnings,
      metrics: plan.metrics,
      registrationPlan: plan.registrationPlan,
      preparationIdentity: plan.preparationIdentity,
      runtimeScope: plan.runtimeScope,
    };
    presentation = 'change-validate';
  }
  else if (parsed.command === 'change' && parsed.subcommand === 'new') {
    data = await createChange(project, { id: requiredOption(parsed.values, 'id'), title: requiredOption(parsed.values, 'title') });
    presentation = 'change-new';
  }
  else if (parsed.command === 'change' && parsed.subcommand === 'list') {
    data = await listChanges(project);
    presentation = 'change-list';
  }
  else if (parsed.command === 'change' && parsed.subcommand === 'status') {
    data = await changeStatus(project, { id: requiredOption(parsed.values, 'id') });
    presentation = 'change-status';
  }
  else if (parsed.command === 'change' && parsed.subcommand === 'approve') {
    data = await approveChangeDocument(project, {
      id: requiredOption(parsed.values, 'id'),
      doc: requiredOption(parsed.values, 'doc'),
      by: requiredOption(parsed.values, 'by'),
      digest: requiredOption(parsed.values, 'digest'),
    });
    presentation = 'change-approve';
  }
  else if (parsed.command === 'change' && parsed.subcommand === 'confirm') {
    data = await confirmChangeAcceptance(project, {
      id: requiredOption(parsed.values, 'id'),
      by: requiredOption(parsed.values, 'by'),
      digest: requiredOption(parsed.values, 'digest'),
    });
    presentation = 'change-confirm';
  }
  else if (parsed.command === 'change' && parsed.subcommand === 'skip') {
    data = await skipChangeDocument(project, {
      id: requiredOption(parsed.values, 'id'),
      doc: requiredOption(parsed.values, 'doc'),
      by: requiredOption(parsed.values, 'by'),
      reason: requiredOption(parsed.values, 'reason'),
    });
    presentation = 'change-skip';
  }
  else if (parsed.command === 'change' && parsed.subcommand === 'register') {
    data = await registerChange(project, {
      id: requiredOption(parsed.values, 'id'),
      update: parsed.values.update === true,
      by: parsed.values.by,
      reason: parsed.values.reason,
      digest: parsed.values.digest,
    });
    presentation = 'change-register';
  }
  else if (parsed.command === 'change' && parsed.subcommand === 'export') {
    const result = await exportSliceBundle({
      projectRoot: project,
      changePath: requiredOption(parsed.values, 'change'),
      sliceId: requiredOption(parsed.values, 'slice'),
      outputDir: requiredOption(parsed.values, 'out'),
    });
    data = {
      schemaVersion: result.schemaVersion,
      outputDir: result.outputDir,
      manifestPath: result.manifestPath,
      totalBytes: result.totalBytes,
      files: result.files,
      runtimeScope: result.manifest.runtimeScope,
      identity: result.manifest.identity,
    };
    presentation = 'change-export';
  }
  else if (parsed.command === 'task' && parsed.subcommand === 'add') data = await addTask(project, {
    id: parsed.values.id,
    brief: parsed.values.brief,
    context: parsed.values.context,
    checks: parsed.values.checks,
    dependsOn: parsed.values['depends-on'],
    allow: parsed.values.allow,
    protect: parsed.values.protect,
    preparation: parsed.values.preparation,
    feature: parsed.values.feature,
    worker: parsed.values.worker,
    workerReason: parsed.values['worker-reason'],
  });
  else if (parsed.command === 'task' && parsed.subcommand === 'update') data = await updateTask(project, {
    id: parsed.values.id,
    by: parsed.values.by,
    reason: parsed.values.reason,
    brief: parsed.values.brief,
    context: parsed.values.context,
    checks: parsed.values.checks,
    allow: parsed.values.allow,
    protect: parsed.values.protect,
    preparation: parsed.values.preparation,
    dependsOn: parsed.values['depends-on'],
    worker: parsed.values.worker,
    workerReason: parsed.values['worker-reason'],
  });
  else if (parsed.command === 'task' && parsed.subcommand === 'approve') {
    data = await approveTask(project, {
      id: parsed.values.id,
      by: parsed.values.by,
      reason: parsed.values.reason,
    });
    const planWarnings = await planWarningsFor(project, data.task.id);
    if (planWarnings.length > 0) data = { ...data, warnings: planWarnings };
    presentation = 'task-approve';
  }
  else if (parsed.command === 'task' && parsed.subcommand === 'packet') data = await resolveTaskPacket(project, parsed.values.id);
  else if (parsed.command === 'task' && parsed.subcommand === 'apply') data = await applyTask(project, {
    id: parsed.values.id,
    run: parsed.values.run,
    by: parsed.values.by,
    exclude: parsed.values.exclude,
  });
  else if (parsed.command === 'task' && parsed.subcommand === 'verify') {
    data = await verifyTask(project, { id: requiredOption(parsed.values, 'id'), run: requiredOption(parsed.values, 'run') });
    presentation = 'task-verify';
  }
  else if (parsed.command === 'task' && parsed.subcommand === 'review') data = await reviewTask(project, {
    id: parsed.values.id,
    verdict: parsed.values.verdict,
    evidence: parsed.values.evidence,
    by: parsed.values.by,
    candidatePaths: parsed.values['candidate-paths'],
  });
  else if (parsed.command === 'task' && parsed.subcommand === 'close') data = await closeTask(project, {
    id: parsed.values.id,
    by: parsed.values.by,
    reason: parsed.values.reason,
  });
  else if (parsed.command === 'task' && parsed.subcommand === 'supersede') data = await supersedeTask(project, {
    id: parsed.values.id,
    with: parsed.values.with,
    by: parsed.values.by,
    reason: parsed.values.reason,
  });
  else if (parsed.command === 'worker' && parsed.subcommand === 'set') {
    data = await setWorker(project, { ...parsed.values, opencodeConfig: parsed.values['opencode-config'], timeoutMs: parsed.values['timeout-ms'], idleMs: parsed.values['idle-ms'], maxToolCalls: parsed.values['max-tool-calls'] });
    presentation = 'worker-set';
  }
  else if (parsed.command === 'worker' && parsed.subcommand === 'remove') {
    data = await removeWorker(project, parsed.values);
    presentation = 'worker-remove';
  }
  else if (parsed.command === 'worker' && parsed.subcommand === 'default') {
    data = await setDefaultWorker(project, parsed.values);
    presentation = 'worker-default';
  }
  else if (parsed.command === 'worker' && parsed.subcommand === 'settings') data = await workerSettingsCommand(project, parsed.values);
  else if (parsed.command === 'worker' && parsed.subcommand === 'run') data = await runWorkerCommand(project, parsed.values);
  else if (parsed.command === 'worker' && parsed.subcommand === 'start') data = await startWorker(project, parsed.values);
  else if (parsed.command === 'worker' && parsed.subcommand === 'status') data = await workerStatus(project, parsed.values);
  else if (parsed.command === 'worker' && parsed.subcommand === 'events') {
    data = await workerEvents(project, parsed.values);
    presentation = 'worker-events';
  }
  else if (parsed.command === 'worker' && parsed.subcommand === 'stop') data = await workerStop(project, { id: parsed.values.id, waitMs: parsed.values['wait-ms'] });
  else if (parsed.command === 'bench' && parsed.subcommand === 'run') data = await runBenchmarkCommand(project, parsed.values);
  else if (parsed.command === 'bench' && parsed.subcommand === 'qualify') {
    data = await qualifyBenchmarkCommand(project, parsed.values);
    presentation = 'qualification';
  }
  else if (parsed.command === 'bench' && parsed.subcommand === 'rescore') {
    data = await rescoreBenchmarkCommand(project, parsed.values);
    presentation = 'qualification';
  }
  else if (parsed.command === 'bench' && parsed.subcommand === 'qualification' && parsed.action === 'show') {
    data = await showQualificationCommand(project, parsed.values);
    presentation = 'qualification';
  }
  else if (parsed.command === 'usage' && parsed.subcommand === 'record') {
    data = await recordUsageCommand(project, parsed.values);
    presentation = 'usage-record';
  }
  else if (parsed.command === 'usage' && parsed.subcommand === 'import') {
    data = await importUsageCommand(project, parsed.values);
    presentation = 'usage-import';
  }
  else if (parsed.command === 'usage' && parsed.subcommand === 'report') {
    data = await reportFeature(project, { feature: requiredOption(parsed.values, 'feature') });
    presentation = 'usage-report';
  }
  else if (parsed.command === 'feature' && parsed.subcommand === 'accept') {
    data = await acceptFeature(project, {
      feature: requiredOption(parsed.values, 'feature'),
      by: requiredOption(parsed.values, 'by'),
      reason: requiredOption(parsed.values, 'reason'),
    });
    presentation = 'feature-accept';
  }
  else if (parsed.command === 'feature' && parsed.subcommand === 'report') {
    data = await reportFeature(project, { feature: requiredOption(parsed.values, 'feature') });
    presentation = 'usage-report';
  }
  else if (parsed.command === 'phase' && (parsed.subcommand === 'record' || parsed.subcommand === 'research')) {
    const phase = parsed.values.phase ?? 'research';
    if (phase !== 'research') throw cliError('only the research phase can be recorded', 'PHASE_UNSUPPORTED');
    data = await recordPhase(project, {
      phase,
      feature: requiredOption(parsed.values, 'feature'),
      proposal: requiredOption(parsed.values, 'proposal'),
      context: requiredOption(parsed.values, 'context'),
      by: requiredOption(parsed.values, 'by'),
      reason: requiredOption(parsed.values, 'reason'),
      predecessor: parsed.values.predecessor,
      worker: parsed.values.worker,
    });
    presentation = 'phase-record';
  }
  else if (parsed.command === 'phase' && parsed.subcommand === 'status') {
    data = await phaseStatus(project, { feature: requiredOption(parsed.values, 'feature'), worker: parsed.values.worker });
    presentation = 'phase-status';
  }
  else if (parsed.command === 'phase' && parsed.subcommand === 'advance') {
    data = await advancePhase(project, {
      from: parsed.values.from,
      to: parsed.values.to,
      feature: requiredOption(parsed.values, 'feature'),
      recordId: parsed.values.record,
      by: requiredOption(parsed.values, 'by'),
      reason: requiredOption(parsed.values, 'reason'),
      worker: parsed.values.worker,
    });
    presentation = 'phase-advance';
  }
  else if (parsed.command === 'slice-tests' && parsed.subcommand !== 'report') {
    const values = parsed.values;
    const id = parsed.subcommand === 'dataset' ? undefined : requiredOption(values, 'id');
    if (parsed.subcommand === 'dataset') data = await exportSliceTestReviewDataset(project, { feature: values.feature, partition: requiredOption(values, 'partition') });
    else if (parsed.subcommand === 'status') data = await sliceTestReviewStatus(project, { id });
    else if (parsed.subcommand === 'check') data = await checkSliceTests(project, { id, eventId: requiredOption(values, 'event') });
    else if (parsed.subcommand === 'review') {
      if (requiredOption(values, 'attested') !== 'true') throw cliError('--attested must explicitly be true');
      data = await reviewSliceTests(project, { id, eventId: requiredOption(values, 'event'), inputDigest: requiredOption(values, 'input-digest'),
        reviewer: requiredOption(values, 'reviewer'), strength: requiredOption(values, 'strength'), attested: true,
        verdict: requiredOption(values, 'verdict'), evidence: requiredOption(values, 'evidence') });
    } else {
      const path = (await resolveProjectPath(project, requiredOption(values, 'provider-config'), { allowMissing: false })).absolutePath;
      const info = await lstat(path);
      if (!info.isFile() || info.nlink !== 1 || info.size > 64 * 1024) throw cliError('provider configuration must be a bounded regular file');
      const text = await readFile(path, 'utf8');
      if (Buffer.byteLength(text) > 64 * 1024) throw cliError('provider configuration is too large');
      const envName = requiredOption(values, 'credential-env');
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(envName)) throw cliError('--credential-env must be an environment variable name');
      data = await assessSliceTests(project, { id, run: requiredOption(values, 'run'), change: requiredOption(values, 'change'),
        implementer: requiredOption(values, 'implementer'), producer: requiredOption(values, 'producer'), providerConfig: JSON.parse(text), credential: process.env[envName] });
    }
    presentation = 'slice-test-review-event';
  }
  else if (parsed.command === 'slice-tests' && parsed.subcommand === 'report') {
    data = await reportSliceTestReviews(project, { feature: parsed.values.feature });
    presentation = 'slice-test-review-report';
  }
  else throw cliError('unsupported command');
  if (presentation === 'task-verify' && data.verification.status !== 'passed') {
    const failing = data.verification.checks.filter((check) => check.outcome !== 'passed').map((check) => `${check.id} (${check.outcome})`);
    return {
      ok: false,
      error: {
        code: 'VERIFY_CHECKS_FAILED',
        message: `verification of run ${data.runId} failed: ${failing.join(', ')}; the result is recorded at ${data.verification.path}`,
        details: { verificationId: data.verification.verificationId, failing: failing.length },
      },
      data,
      presentation,
    };
  }
  // `worker events` only reads a run: the run's outcome is data it reports, not this command's result.
  const readsRun = parsed.command === 'worker' && parsed.subcommand === 'events';
  const failedOutcome = !readsRun && isFailedWorkerOutcome(data?.outcome);
  const scopeViolations = !readsRun && Array.isArray(data?.scopeViolations) && data.scopeViolations.length > 0;
  if (failedOutcome || scopeViolations) {
    return {
      ok: false,
      error: {
        code: scopeViolations ? 'WORKER_SCOPE_VIOLATION' : 'WORKER_FAILED',
        message: scopeViolations
          ? 'worker changed paths outside packet.allowedPaths'
          : `worker ended with outcome ${data.outcome}${data.escalation ? `; suggested next worker: ${data.escalation.suggestedWorker} (${data.escalation.command})` : ''}${data.continueWith ? `; continue with: ${data.continueWith}` : data.continueError ? `; the continue command could not be decided: ${data.continueError.message}` : data.continueNote ? `; a fresh start is needed: ${data.continueNote}` : ''}`,
        details: { outcome: data?.outcome, scopeViolations: data?.scopeViolations ?? [] },
      },
      data,
    };
  }
  return { ok: true, data, presentation };
}

function renderTaskVerify(data) {
  const { verification } = data;
  process.stdout.write(`${data.task}: verification of ${data.runId} ${verification.status}\n`);
  for (const check of verification.checks) {
    const detail = check.outcome === 'passed' ? '' : `, exit ${check.exitCode ?? 'none'}`;
    process.stdout.write(`  ${check.id}: ${check.outcome} (${check.durationMs} ms${detail})\n`);
  }
  process.stdout.write(`Evidence: ${verification.path}\n`);
}

function describeStop(data) {
  if (data.status === 'stopping') return `stopping; poll: ${data.statusCommand}`;
  if (data.status !== 'finished') return data.status;
  const outcome = data.result?.data?.outcome;
  if (outcome === 'stopped') return 'finished (stopped by operator)';
  return outcome ? `finished (outcome ${outcome})` : 'finished';
}

function describeTask(task) {
  if (task.closure?.kind === 'superseded') return `superseded by ${task.closure.supersededBy.join(', ')}`;
  return task.status ?? 'registered';
}

// One cause that makes an accepted slice stale, in words. The slice's own brief is
// named `brief`; a shared document is named by its place in the change folder.
function describeCause(reason) {
  switch (reason.code) {
    case 'approval': return 'approved again';
    case 'brief': return 'brief changed';
    case 'context': return 'context changed';
    case 'checks': return 'checks changed';
    case 'shape': return 'task shape changed';
    case 'dependency': return `dependency ${reason.task} no longer matches this approval`;
    case 'evidence': return 'evidence changed';
    case 'candidate': return `candidate files changed (${reason.paths.join(', ')})`;
    case 'slice-tests': return 'slice test review changed';
    case 'shared': return `${reason.path.replace(/^changes\/[^/]+\//u, '')} changed`;
    case 'protected': return reason.path === undefined ? 'protected files changed' : `${reason.path} changed`;
    default: return reason.path === undefined ? reason.code : `${reason.path} changed`;
  }
}

// The causes that make the slice stale, then the one next step. Kept sibling files
// and confirmed documents are not causes; --json still lists every file.
function describeStaleAcceptance(stale, task) {
  const own = stale.reasons.filter((reason) => reason.settles !== true);
  const causes = (own.length > 0 ? own : stale.reasons).map(describeCause);
  const next = stale.confirmable && stale.reasons.some((reason) => reason.code === 'shared')
    ? 'confirm it with change confirm once the change documents are approved, on the operator\'s decision'
    : task.blockedBy?.length
      ? `settle ${task.blockedBy.join(', ')} first`
      : task.approval?.current && stale.reasons.some((reason) => reason.code === 'approval')
        ? 'review the slice again'
        : 'approve and review it again, on the operator\'s decision';
  return `${causes.join('; ')}; ${next}`;
}

function describeStatusTask(task) {
  let description = `${task.id}  ${describeTask(task)}`;
  if (task.status === 'accepted' && task.applied) description += ` (applied from ${task.applied.runId})`;
  if (task.staleAcceptance) description += ` (stale: ${describeStaleAcceptance(task.staleAcceptance, task)})`;
  if (task.blockedBy?.length) description += ` (requires ${task.blockedBy.join(', ')})`;
  for (const verification of task.verifications ?? []) description += ` (verify ${verification.runId}: ${verification.status}${verification.current ? '' : `, stale: ${verification.staleReasons.join('/')}`})`;
  for (const shift of task.contextShifts ?? []) description += ` (cited ${shift.path}:${shift.from.join('-')} shifted to ${shift.to.join('-')})`;
  return description;
}

// The registered tasks follow a re-cut plan only after `change register --update`; these name the changes that do not yet (#304).
// A plan that cannot be checked is a problem of its own: status still succeeds and names it.
async function planStatusFor(project, tasks, state) {
  const features = [...new Set(tasks.map((task) => task.feature).filter((feature) => feature !== undefined))].sort();
  const changes = [];
  const problems = [];
  for (const feature of features) {
    const diff = await planDifferences(project, feature, { state });
    if (diff?.problem) {
      problems.push({ feature, ...diff.problem });
      continue;
    }
    if (diff === null || diff.updates.length + diff.named.length + diff.news.length === 0) continue;
    changes.push({ feature, digest: diff.digest, open: diff.updates.map((item) => item.id), named: diff.named.map((item) => ({ id: item.id, status: item.status })), news: diff.news });
  }
  return { changes, problems };
}

function planProblemText(problem) {
  return `${problem.code}: ${problem.message}${problem.slice ? `; slice ${problem.slice}` : ''}`;
}

// A warning for task approve and worker start when the task differs from the approved plan of its change.
async function planWarningsFor(project, taskId) {
  const state = await readControllerState(project);
  const feature = state.tasks[taskId]?.feature;
  if (feature === undefined) return [];
  const diff = await planDifferences(project, feature, { state });
  const entry = diff === null || diff.problem !== undefined ? undefined : [...diff.updates, ...diff.named].find((item) => item.id === taskId && item.status !== 'closed');
  if (entry === undefined) return [];
  const what = entry.status === 'open' ? `differs in ${entry.fields.join(', ')}` : entry.status;
  return [`task ${taskId} ${what} from the approved plan of change ${feature}; run tinysdd change register --id ${feature} to list the differences`];
}

// A register run that renewed tasks: no differences are left to list and the renewed ids are named.
function isRenewal(report) {
  return Array.isArray(report.updated) && report.updated.length > 0;
}

// One line per task, in plain words. The file list of the change is named once, with its counts, on the
// first task that carries it; protect entries that are only those preparation files are left out of the lines
// (--json keeps every field).
function describeDifferences(items) {
  const shownFileList = { done: false };
  // The file list of the change is the same for every task: accepted tasks show its files in protect too.
  const listed = new Set(items.flatMap((item) => [...(item.changes?.preparation?.added ?? []), ...(item.changes?.preparation?.removed ?? [])]));
  return items.map((item) => {
    const parts = [];
    for (const field of item.fields) {
      const change = item.changes?.[field];
      if (field === 'brief' || field === 'context') {
        parts.push(`${field}: the registered copy ${change.registered ?? change.path} is replaced by ${change.source}`);
      } else if (field === 'checks') {
        parts.push(...checkParts(change));
      } else if (field === 'allow') {
        const signed = signedChanges(change.from, change.to);
        if (signed) parts.push(`allow: ${signed}`);
      } else if (field === 'protect') {
        const signed = signedChanges(change.from.filter((path) => !listed.has(path)), change.to.filter((path) => !listed.has(path)));
        if (signed) parts.push(`protect: ${signed}`);
      } else if (field === 'dependsOn') {
        const before = new Set(change.from);
        const after = new Set(change.to);
        for (const id of change.to.filter((value) => !before.has(value))) parts.push(`also waits for ${id}`);
        for (const id of change.from.filter((value) => !after.has(value))) parts.push(`no longer waits for ${id}`);
      } else if (field === 'worker') {
        parts.push(`worker: ${change.from.worker ?? 'none'} -> ${change.to.worker}`);
      } else if (field === 'preparation' && !shownFileList.done) {
        const counts = [change.added.length > 0 ? `${change.added.length} new` : null, change.removed.length > 0 ? `${change.removed.length} gone` : null].filter(Boolean);
        parts.push(`file list of the change (${counts.join(', ')})`);
        shownFileList.done = true;
      }
    }
    // The applied files of a run that is not accepted are still in the project after the renewal.
    if (item.applied !== undefined) parts.push(`applied files of run ${item.applied.runId} (${item.applied.files} file(s)) stay in the project`);
    if (item.status === 'open') return `${item.id} (open): ${parts.join('; ') || 'file list of the change (named above)'}`;
    if (item.status === 'accepted') return `${item.id} (accepted, not renewed): ${[...parts, item.command ?? item.message].join('; ')}`;
    if (item.status === 'active') return `${item.id} (worker running, refuses the update): ${item.message}; ${item.command}`;
    return `${item.id} (${item.status}): ${item.message}${item.command ? `; ${item.command}` : ''}`;
  });
}

// A checks copy against its planned checks, per check id. Long values are shortened in the middle.
function checkParts(change) {
  if (!change.detail) return [`checks: the registered copy ${change.registered ?? change.path} is replaced by ${change.source}`];
  const parts = [];
  for (const id of change.detail.added) parts.push(`check ${id} is new`);
  for (const id of change.detail.removed) parts.push(`check ${id} is gone`);
  for (const entry of change.detail.changed) parts.push(`check ${entry.id} changed: ${entry.fields.map((field) => `${field.field} ${shortened(field.from)} -> ${shortened(field.to)}`).join('; ')}`);
  if (change.detail.dependencyMounts) parts.push(`dependencyMounts ${shortened(change.detail.dependencyMounts.from)} -> ${shortened(change.detail.dependencyMounts.to)}`);
  if (parts.length === 0) parts.push(`checks: no check changed, only the text of the file; ${change.registered ?? change.path} is replaced by ${change.source}`);
  return parts;
}

function shortened(value) {
  const text = value === null || value === undefined ? 'none' : Array.isArray(value) ? value.join(' ') : typeof value === 'string' ? value : JSON.stringify(value);
  return text.length <= 120 ? text : `${text.slice(0, 50)} … ${text.slice(-50)}`;
}

// The signed entries that go from one list to another: +x for an added entry, -x for a dropped one.
function signedChanges(from, to) {
  const before = new Set(from);
  const after = new Set(to);
  return [...to.filter((path) => !before.has(path)).map((path) => `+${path}`), ...from.filter((path) => !after.has(path)).map((path) => `-${path}`)].join(' ');
}

// The steps after an update, in the order they must be taken: confirm the accepted slices that wait,
// then approve the renewed tasks, dependencies first.
function renewalNextSteps(report) {
  const steps = [];
  if (report.confirmation) {
    steps.push(`  ${steps.length + 1}. tinysdd change confirm --id ${report.id} --by OPERATOR --digest ${report.confirmation.digest} (accepted slices waiting: ${report.confirmation.tasks.join(', ')}; a task that waits for one cannot be approved before)`);
  }
  const [first, ...rest] = report.approvalOrder ?? [];
  if (first !== undefined) {
    steps.push(`  ${steps.length + 1}. tinysdd task approve --id ${first} --by OPERATOR --reason TEXT${rest.length > 0 ? `, then ${rest.join(', then ')}` : ''} (dependencies first; a task is approved only after every task it waits for is accepted)`);
  }
  return steps;
}

function renderStatusTree(data) {
  const tasks = data.tasks ?? [];
  if (tasks.length === 0) {
    process.stdout.write(`${Object.hasOwn(data, 'feature') ? `No tasks in feature ${data.feature}.` : 'No tasks registered.'}\n`);
    return;
  }
  const open = tasks.filter((task) => !task.closure);
  const openById = new Map(open.map((task) => [task.id, task]));
  const children = new Map(open.map((task) => [task.id, []]));
  const roots = [];
  for (const task of open) {
    const parent = task.dependsOn
      .filter((dependency) => openById.has(dependency))
      .sort((left, right) => openById.get(left).order - openById.get(right).order)[0];
    if (parent === undefined) roots.push(task);
    else children.get(parent).push(task);
  }
  const byOrder = (left, right) => left.order - right.order;
  roots.sort(byOrder);
  for (const childList of children.values()) childList.sort(byOrder);
  const lines = [];
  const draw = (task, prefix, connector) => {
    lines.push(`${prefix}${connector}${describeStatusTask(task)}`);
    const childPrefix = connector === '' ? prefix : `${prefix}${connector === '└─ ' ? '   ' : '│  '}`;
    const childList = children.get(task.id);
    childList.forEach((child, index) => draw(child, childPrefix, index === childList.length - 1 ? '└─ ' : '├─ '));
  };
  roots.forEach((task) => draw(task, '', ''));
  const retired = tasks.filter((task) => task.closure).sort(byOrder);
  if (retired.length > 0) {
    if (lines.length > 0) lines.push('');
    lines.push('Closed or superseded:');
    for (const task of retired) lines.push(`${task.id}: ${describeTask(task)}`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
}

function writeRunCheckWarnings(result) {
  const warnings = [
    ...(result.warnings ?? []),
    ...(result.data?.warnings ?? []),
    ...(result.data?.preflight?.warnings ?? []),
    ...(result.error?.details?.qualification?.warnings ?? []),
  ].filter((warning) => typeof warning === 'string');
  for (const warning of [...new Set(warnings)]) process.stderr.write(`Warning: ${warning}\n`);
}

// The command that continues a run from its candidate, or why a fresh start is needed (#299).
function writeContinuation(data) {
  if (data.continueError) process.stdout.write(`The continue command could not be decided: ${data.continueError.code}: ${data.continueError.message}. The run's result is unchanged.\n`);
  if (data.continueWith) process.stdout.write(`Continue from the candidate: ${data.continueWith}\n`);
  if (data.continueNote && data.continueWith) process.stdout.write(`Note: ${data.continueNote}.\n`);
  else if (data.continueNote) process.stdout.write(`A fresh start is needed: ${data.continueNote}.\n`);
}

// The continue command for a launch that finished, with the profile and project it was started with (#299).
async function launchContinuation(project, request, data) {
  if (data?.outcome === undefined) return null;
  return finishedRunContinuation(project, { ...data, taskId: request.taskId, worker: request.worker, profile: request.profile, project: request.project });
}

function writeResult(result, json) {
  const envelope = { ...result };
  delete envelope.presentation;
  writeRunCheckWarnings(result);
  if (json) {
    process.stdout.write(`${JSON.stringify(envelope)}\n`);
    return;
  }
  if (result.presentation === 'version') {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  if (result.presentation === 'help') {
    process.stdout.write(result.data.help);
    return;
  }
  if (result.presentation === 'setup') {
    renderSetup(result.data);
    return;
  }
  if (result.presentation === 'models') {
    renderModels(result.data);
    return;
  }
  if (result.presentation === 'skills-update') {
    process.stdout.write(`Skills ${result.data.version} installed at ${result.data.bundleRoot}${result.data.previousVersion ? ` (was ${result.data.previousVersion})` : ''}.\n`);
    return;
  }
  if (result.presentation === 'profiles-update') {
    const registry = result.data.registry;
    process.stdout.write(`Profile registry ${registry.version}: ${registry.profiles.length} profile(s) ${registry.action === 'preserve' ? 'already current' : 'installed'} at ${registry.registryDir}${registry.previousVersion && registry.action !== 'preserve' ? ` (was ${registry.previousVersion})` : ''}.\n`);
    return;
  }
  if (result.presentation === 'profiles-new') {
    process.stdout.write(`Created profile ${result.data.profile.id}: ${result.data.path}\nAdd instructions to its \"instructions\" field, then select it with init --profile or worker --profile.\n`);
    return;
  }
  if (result.presentation === 'profiles-import') {
    process.stdout.write(`Imported profile ${result.data.profile.id}: ${result.data.path}\n`);
    return;
  }
  if (result.presentation === 'init') {
    const data = result.data;
    process.stdout.write(`${data.configCreated ? 'Created' : 'Preserved'} config: ${data.configPath}\n`);
    if (data.profile?.id) process.stdout.write(`Profile: ${data.profile.id} (${data.profile.selectedBy === 'route' ? 'matched on the model route' : 'selected'}, ${data.profile.location})\n`);
    else if (data.profile?.selectedBy === 'none') process.stderr.write('Warning: no profile matches this model route; create one with tinysdd profiles new, then set workers.<name>.profile\n');
    return;
  }
  if (result.presentation === 'worker-set') {
    const data = result.data;
    const entry = data.current;
    const profile = data.profile.id === undefined ? 'no profile' : `profile ${data.profile.id} (${data.profile.measured ? 'measured' : data.profile.status})`;
    const limits = entry.limits ? `, limits ${Object.entries(entry.limits).map(([key, value]) => `${key} ${value}`).join(', ')}` : data.previous?.limits ? ', limits back to defaults' : '';
    process.stdout.write(`${data.created ? 'Added' : data.changed ? 'Changed' : 'Unchanged'} worker ${data.worker} (${entry.type}): ${entry.provider} / ${entry.model}, ${profile}${limits}.\n`);
    if (data.changed) process.stdout.write('Takes effect at the next worker start; approvals are not changed.\n');
    for (const warning of data.warnings) process.stderr.write(`Warning: ${warning}\n`);
    return;
  }
  if (result.presentation === 'worker-remove') {
    process.stdout.write(`Removed worker ${result.data.worker}.\n`);
    return;
  }
  if (result.presentation === 'worker-default') {
    process.stdout.write(`${result.data.changed ? 'Default worker is now' : 'Default worker already is'} ${result.data.worker}.\n`);
    for (const warning of result.data.warnings) process.stderr.write(`Note: ${warning}\n`);
    return;
  }
  if (result.presentation === 'slice-test-review-report') {
    const report = result.data;
    process.stdout.write(`Slice-test review: ${report.assessments} assessments, ${report.escalations} escalations.\n`);
    process.stdout.write(`Positive review disagreement: ${report.positiveReviewDisagreement.numerator}/${report.positiveReviewDisagreement.denominator}; unreviewed negatives: ${report.unreviewedNegatives}.\n`);
    return;
  }
  if (result.presentation === 'worker-events') {
    renderWorkerEvents(result.data);
    return;
  }
  if (result.presentation === 'status') {
    renderStatusTree(result.data);
    for (const change of result.data.planChanges ?? []) {
      process.stdout.write(`Change ${change.feature}: the approved plan differs from ${change.open.length + change.named.length + change.news.length} task(s) (${[...change.open, ...change.named.map((item) => item.id), ...change.news].join(', ')}); run tinysdd change register --id ${change.feature} to list them.\n`);
    }
    for (const problem of result.data.planProblems ?? []) {
      process.stdout.write(`Change ${problem.feature}: the plan cannot be checked (${planProblemText(problem)}); fix it, then run tinysdd change validate --change changes/${problem.feature}/change.json --ready.\n`);
    }
    return;
  }
  if (result.presentation === 'task-approve') {
    // An accepted slice approved again must be reviewed again before it is accepted.
    const again = result.data.task.review?.verdict === 'accepted' ? '; it must be reviewed again' : '';
    process.stdout.write(`${result.data.task.id}: ${describeTask(result.data.task)}${again}\n`);
    for (const warning of result.data.sizing?.warnings ?? []) process.stderr.write(`Warning: ${warning}\n`);
    for (const warning of result.data.warnings ?? []) process.stderr.write(`Warning: ${warning}\n`);
    return;
  }
  if (result.presentation === 'task-verify') {
    renderTaskVerify(result.data);
    if (!result.ok) process.stderr.write(`ERROR [${result.error.code}] ${result.error.message}\n`);
    return;
  }
  if (result.presentation === 'usage-record') {
    process.stdout.write(`Recorded usage ${result.data.record.id} (${result.data.record.phase}, input ${result.data.record.input}, output ${result.data.record.output}).\n`);
    return;
  }
  if (result.presentation === 'usage-import') {
    process.stdout.write(`Imported ${result.data.records.length} usage record(s).\n`);
    return;
  }
  if (result.presentation === 'usage-report' || result.presentation === 'feature-accept') {
    if (result.presentation === 'feature-accept') process.stdout.write(`Feature ${result.data.feature}: acceptance recorded.\n`);
    renderUsageReport(result.data);
    return;
  }
  if (result.presentation === 'qualification') {
    renderQualification(result.data);
    return;
  }
  if (result.presentation === 'phase-record') {
    process.stdout.write(`Phase ${result.data.phase}: approval recorded for ${result.data.feature}.\n`);
    return;
  }
  if (result.presentation === 'phase-advance') {
    process.stdout.write(`Phase ${result.data.feature}: advanced ${result.data.from} to ${result.data.to}.\n`);
    return;
  }
  if (result.presentation === 'change-validate') {
    const report = result.data;
    process.stdout.write(`Change ${report.changeId}: ${report.readiness.ready ? 'ready' : 'not ready'} (${report.metrics.sliceCount} slice(s), ${report.metrics.deltaCount} delta(s)).\n`);
    for (const warning of report.warnings) process.stderr.write(`Warning: ${warning.message}\n`);
    for (const issue of report.readiness.issues) process.stderr.write(`Not ready: ${issue.message}\n`);
    return;
  }
  if (result.presentation === 'change-new') {
    process.stdout.write(`Created change ${result.data.id} in ${result.data.path}/. Write ${result.data.path}/proposal.md, then \`change status --id ${result.data.id}\`.\n`);
    return;
  }
  if (result.presentation === 'change-list') {
    if (result.data.changes.length === 0) process.stdout.write('No changes. Create one with `change new --id ID --title TEXT`.\n');
    for (const item of result.data.changes) {
      if (!item.valid) process.stdout.write(`${item.id}: invalid [${item.error.code}] ${item.error.message}\n`);
      else process.stdout.write(`${item.id}: ${item.stage}${item.title ? ` - ${item.title}` : ''} (${Object.entries(item.documents).map(([doc, value]) => `${doc} ${value.state}`).join(', ')})\n`);
    }
    return;
  }
  if (result.presentation === 'change-status') {
    const report = result.data;
    process.stdout.write(`Change ${report.id}${report.title ? ` - ${report.title}` : ''}: stage ${report.stage}, next ${report.next}\n`);
    for (const [doc, value] of Object.entries(report.documents)) {
      process.stdout.write(`  ${doc}: ${value.state}${value.digest ? ` ${value.digest}` : ''}\n`);
      if (value.approvable && !value.approvable.ok) process.stdout.write(`    cannot approve yet: [${value.approvable.code}] ${value.approvable.message}\n`);
    }
    process.stdout.write(`  tasks: ${report.registration.registered.length}/${report.registration.expected.length} registered\n`);
    if (report.confirmation.tasks.length > 0) {
      process.stdout.write(`  accepted slices waiting for a confirmation (digest ${report.confirmation.digest}; \`change confirm --digest\` only on the operator\x27s decision):\n`);
      for (const item of report.confirmation.tasks) {
        process.stdout.write(`    ${item.id}: ${item.documents.map((doc) => `${doc.path} (${doc.current ? 'changed' : 'deleted'}${doc.oldCopy ? `, old copy ${doc.oldCopy.path}` : ', no old copy retained: use git'})`).join('; ')}
`);
      }
    }
    if (report.registration.problem) {
      process.stdout.write(`  the plan cannot be checked (${planProblemText({ ...report.registration.problem, feature: report.id })}); fix it, then run tinysdd change validate --change changes/${report.id}/change.json --ready\n`);
    }
    if (report.registration.differences) {
      const differences = report.registration.differences;
      process.stdout.write(`  the plan differs from the registered tasks (digest ${differences.digest}): ${[...differences.open, ...differences.named.map((item) => item.id), ...differences.news].join(', ')}; run \`tinysdd change register --id ${report.id}\` to list them\n`);
    }
    if (report.confirmation.refused.length > 0) {
      process.stdout.write(`  accepted slices not settled by change confirm:\n`);
      for (const item of report.confirmation.refused) process.stdout.write(`    ${item.id}: ${item.reasons.map(describeCause).join('; ')}\n`);
    }
    return;
  }
  if (result.presentation === 'change-approve') {
    const report = result.data;
    process.stdout.write(report.alreadyApproved
      ? `Change ${report.id}: ${report.doc} was already approved for ${report.digest}.\n`
      : `Change ${report.id}: ${report.doc} approved (${report.digest}). Stage: ${report.stage}.\n`);
    for (const warning of report.warnings ?? []) process.stderr.write(`Warning: ${warning.message}\n`);
    return;
  }
  if (result.presentation === 'change-confirm') {
    const report = result.data;
    process.stdout.write(`Change ${report.id}: confirmed ${report.confirmed.length} accepted slice(s) for ${report.digest} (${report.confirmed.map((item) => `${item.id} ${item.status}`).join(', ') || 'none'}).\n`);
    for (const item of report.refused) process.stdout.write(`Not confirmed: ${item.id} (${item.status}): ${item.reasons.map(describeCause).join('; ')}\n`);
    return;
  }
  if (result.presentation === 'change-skip') {
    process.stdout.write(`Change ${result.data.id}: ${result.data.doc} skipped. Stage: ${result.data.stage}.\n`);
    return;
  }
  if (result.presentation === 'change-register') {
    const report = result.data;
    if (isRenewal(report)) {
      process.stdout.write(`Change ${report.id}: renewed ${report.updated.length} open task(s) (${report.updated.join(', ') || 'none'}) and registered ${report.registered.length} (${report.registered.join(', ') || 'none'}). Their approvals are removed.\n`);
    } else {
      const approve = report.differences.length === 0 || report.registered.length > 0 ? ' Approve each with `task approve`.' : '';
      process.stdout.write(`Change ${report.id}: registered ${report.registered.length} task(s)${report.alreadyRegistered.length > 0 ? `, ${report.alreadyRegistered.length} already registered` : ''}.${approve}\n`);
    }
    if ((report.stillDiffering ?? []).length > 0) {
      process.stdout.write('Still differs, not renewed by this update:\n');
      for (const line of describeDifferences(report.stillDiffering)) process.stdout.write(`  ${line}\n`);
    }
    if (isRenewal(report)) for (const line of renewalNextSteps(report)) process.stdout.write(`${line}\n`);
    if (report.differences.length > 0) {
      process.stdout.write(`Differences from the approved plan (digest ${report.digest}):\n`);
      for (const line of describeDifferences(report.differences)) process.stdout.write(`  ${line}\n`);
      const open = report.differences.filter((item) => item.status === 'open');
      if (open.length > 0) process.stdout.write(`To renew the open task(s) (${open.map((item) => item.id).join(', ')}): tinysdd change register --id ${report.id} --update --by OPERATOR --reason TEXT --digest ${report.digest}\n`);
    }
    for (const warning of report.warnings) process.stderr.write(`Warning: ${warning.message}\n`);
    return;
  }
  if (result.presentation === 'change-export') {
    const report = result.data;
    process.stdout.write(`Exported slice bundle to ${report.outputDir} (${report.files.length} file(s), ${report.totalBytes} bytes). Manifest: ${report.manifestPath}\n`);
    return;
  }
  if (result.presentation === 'phase-status') {
    process.stdout.write(`Feature ${result.data.feature ?? 'all'} phases:\n`);
    for (const [name, value] of Object.entries(result.data.phases ?? {})) process.stdout.write(`${name}: ${value.status}\n`);
    return;
  }
  if (result.ok) {
    const data = result.data;
    if (typeof data?.stopRequested === 'boolean') {
      process.stdout.write(`Launch ${data.id}: ${describeStop(data)}\n`);
      writeContinuation(data);
    } else if (data?.status === 'finished') {
      writeContinuation(data);
    } else if (data?.outcome) {
      process.stdout.write(`Worker ${data.outcome}; verification and review are pending.\n`);
      for (const change of data.changedPaths ?? []) process.stdout.write(`  ${change.change}: ${change.path}\n`);
      if (data.artifactPaths?.directory) process.stdout.write(`Evidence: ${data.artifactPaths.directory}\n`);
    } else if (Array.isArray(data?.tasks)) {
      if (data.tasks.length === 0) process.stdout.write('No tasks registered.\n');
      for (const task of data.tasks) {
        // A retired task's blockers no longer matter.
        process.stdout.write(`${task.id}: ${describeTask(task)}${task.blockedBy?.length && !task.closure ? ` (requires ${task.blockedBy.join(', ')})` : ''}\n`);
      }
      if (Object.hasOwn(data, 'next')) process.stdout.write(data.next ? `Next: ${data.next.taskId} — ${data.next.action}\n` : 'No pending task.\n');
    } else if (Array.isArray(data?.applied?.files)) {
      const already = data.applied.files.filter((file) => file.status === 'already-applied').length;
      const notes = [...(already > 0 ? [`${already} already applied`] : []), ...(data.applied.excluded?.length > 0 ? [`excluded ${data.applied.excluded.join(', ')}`] : [])];
      process.stdout.write(`${data.task.id}: applied ${data.applied.files.length} file(s) from ${data.applied.runId}${notes.length > 0 ? ` (${notes.join('; ')})` : ''}\n`);
      for (const item of data.extended ?? []) process.stdout.write(`${item.taskId}: still accepted; ${data.task.id} extended ${item.paths.join(', ')}\n`);
    } else if (data?.task?.id) {
      process.stdout.write(`${data.task.id}: ${describeTask(data.task)}\n`);
      for (const warning of data.sizing?.warnings ?? []) process.stderr.write(`Warning: ${warning}\n`);
    } else if (data?.taskId && data?.brief?.text) {
      process.stdout.write(`Task: ${data.taskId}\nAllowed files: ${data.allowedPaths.join(', ')}\n\n${data.brief.text}\n`);
      if (data.review?.evidence?.text) process.stdout.write(`\nReview feedback:\n${data.review.evidence.text}\n`);
    } else if (data?.statusCommand) {
      process.stdout.write(`Started ${data.id} (${data.worker}, task ${data.taskId}). Poll: ${data.statusCommand}\n`);
      for (const warning of data.preflight?.warnings ?? []) process.stderr.write(`Warning: ${warning}\n`);
    } else if (data?.invocation?.invocationId && data?.summary?.groups) {
      const scheduled = data.summary.groups.reduce((total, group) => total + group.scheduled, 0);
      process.stdout.write(`Benchmark ${data.invocation.invocationId}: ${scheduled} attempt(s) recorded.\nResults: ${data.directory}\n`);
      if (data.effectiveModelSettings) process.stdout.write(`Model entry: ${data.effectiveModelSettings.settings.entryKind} (operator-declared); confirmed settings ${data.effectiveModelSettings.settingsDigest}\n`);
    } else if (data?.configPath) {
      process.stdout.write(`${data.configCreated ? 'Created' : 'Preserved'} config: ${data.configPath}\n`);
    } else {
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    }
  } else {
    process.stderr.write(`ERROR [${result.error.code}] ${result.error.message}\n`);
    if (result.data?.artifactPaths?.directory) process.stderr.write(`Evidence: ${result.data.artifactPaths.directory}\n`);
    if (result.data?.candidateState?.allowedPathsTouched > 0) {
      const { allowedPathsTouched, allowedPaths } = result.data.candidateState;
      process.stderr.write(`Candidate: ${allowedPathsTouched} of ${allowedPaths} allowed paths changed; review it before discarding.\n`);
    }
  }
}

const requestedJson = process.argv.slice(2).includes('--json');
try {
  const result = await run(process.argv.slice(2));
  writeResult(result, requestedJson);
  if (!result.ok) process.exitCode = 1;
} catch (error) {
  const result = { ok: false, error: publicError(error), ...(error.cliWarnings ? { warnings: error.cliWarnings } : {}) };
  writeResult(result, requestedJson);
  process.exitCode = 1;
}
