import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createConversationManager, type ConversationManager } from './conversations/manager.js';
import { checkExposure, effectiveProjectRoots, loadOrCreateConfig, type Config } from './config.js';
import { logFilePath, pidFilePath, type Env, type Locations } from './paths.js';
import {
  acquirePidFile,
  inspectPidFile,
  isProcessAlive,
  releasePidFile,
  removeStalePidFile,
  type PidInfo,
  type PidState,
} from './pidfile.js';
import { describeError, fail, ok, type Result } from './result.js';
import type { ReviewEngine } from './review/engine.js';
import { createReviewService } from './review/wiring.js';
import type { FeatureEngine } from './features/engine.js';
import { createFeatureService } from './features/wiring.js';
import { createLiveSettings } from './settings/live-settings.js';
import { createSettingsService, type SettingsService } from './settings/service.js';
import { createProjectHub, type ProjectHub } from './projects/hub.js';
import { closeServer, createServer, listen, type ServerOptions } from './server.js';
import { connectHost, isRecordedDaemon } from './daemon-verify.js';
import { requireMinimumVersion, resolveBinary, type TinysddBinary } from './tinysdd-binary.js';
import { PROFILE_CATALOG_URL } from './workers/catalog.js';

export interface StartContext {
  readonly locations: Locations;
  readonly env: Env;
  readonly siblingBinaryPath: string;
  readonly version: string;
}

export interface Prepared {
  readonly config: Config;
  readonly configFile: string;
  readonly configCreated: boolean;
  readonly tinysdd: TinysddBinary;
  readonly pidFile: string;
}

const STOP_TIMEOUT_MS = 10_000;
/** A busy machine starts the daemon slowly; half a minute before `start --detach` gives up waiting. */
const DETACH_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 50;
const HEALTH_TIMEOUT_MS = 2000;
const MS_PER_SECOND = 1000;
const PRIVATE_DIR_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;

export async function prepareStart(context: StartContext): Promise<Result<Prepared>> {
  const loaded = loadOrCreateConfig(context.locations);
  if (!loaded.ok) {
    return loaded;
  }
  const { config, created } = loaded.value;
  const exposed = checkExposure(config, context.locations.configFile);
  if (!exposed.ok) {
    return exposed;
  }
  const found = await resolveBinary(
    config.tinysddBin === undefined
      ? { env: context.env, siblingPath: context.siblingBinaryPath }
      : { configured: config.tinysddBin, env: context.env, siblingPath: context.siblingBinaryPath },
  );
  if (!found.ok) {
    return found;
  }
  const compatible = requireMinimumVersion(found.value, context.version);
  if (!compatible.ok) {
    return compatible;
  }
  const pidFile = pidFilePath(config.dataDir);
  const state = inspectPidFile(pidFile);
  if (!state.ok) {
    return state;
  }
  if (state.value.state === 'running') {
    const { info } = state.value;
    return fail('ALREADY_RUNNING', `tiny-sdd-ui is already running (pid ${String(info.pid)}, http://${info.host}:${String(info.port)}).`);
  }
  return ok({ config, configFile: context.locations.configFile, configCreated: created, tinysdd: compatible.value, pidFile });
}

function waitForSignal(): Promise<void> {
  return new Promise((resolve) => {
    const finish = (): void => {
      process.off('SIGINT', finish);
      process.off('SIGTERM', finish);
      resolve();
    };
    process.on('SIGINT', finish);
    process.on('SIGTERM', finish);
  });
}

const STATIC_ROOT = fileURLToPath(new URL('./web/', import.meta.url));
const PROMPT_FILE = fileURLToPath(new URL('./conversations/controller-prompt.md', import.meta.url));
const REVIEW_PROMPT_FILE = fileURLToPath(new URL('./review/reviewer-prompt.md', import.meta.url));
const WRITER_PROMPT_FILE = fileURLToPath(new URL('./features/writer-prompt.md', import.meta.url));
const DOC_REVIEWER_PROMPT_FILE = fileURLToPath(new URL('./features/doc-reviewer-prompt.md', import.meta.url));
const ENTRY_FILE = fileURLToPath(new URL('./bin.js', import.meta.url));

function serverOptions(prepared: Prepared, version: string, services: { readonly hub: ProjectHub; readonly conversations: ConversationManager; readonly review: ReviewEngine; readonly features: FeatureEngine; readonly settings: SettingsService }, announce: (line: string) => void): ServerOptions {
  const { config, tinysdd } = prepared;
  return {
    version,
    tinysdd: { version: tinysdd.version, path: tinysdd.path },
    profileCatalogUrl: PROFILE_CATALOG_URL,
    host: config.host,
    allowedHosts: config.allowedHosts ?? [],
    trustProxy: config.trustProxy ?? false,
    accessKey: config.accessKey,
    hub: services.hub,
    dataDir: config.dataDir,
    projectRoots: effectiveProjectRoots(config),
    staticRoot: STATIC_ROOT,
    conversations: services.conversations,
    review: services.review,
    features: services.features,
    settings: services.settings,
    onError: announce,
  };
}

/** The services that read settings at use time: a saved controller, reviewer or review setting reaches the next conversation or review. */
function createServices(prepared: Prepared, hub: ProjectHub, announce: (line: string) => void): { readonly conversations: ConversationManager; readonly review: ReviewEngine; readonly features: FeatureEngine; readonly settings: SettingsService } {
  const { config, tinysdd } = prepared;
  const live = createLiveSettings(config);
  return {
    conversations: createConversationManager({ dataDir: config.dataDir, controller: config.controller, controllerSource: live.controller, promptFile: PROMPT_FILE }),
    review: createReviewService({ hub, dataDir: config.dataDir, binaryPath: tinysdd.path, config: live.reviewConfig, promptFile: REVIEW_PROMPT_FILE, announce }),
    features: createFeatureService({ hub, dataDir: config.dataDir, binary: tinysdd, config: { controller: live.controller, documentReviewer: live.documentConfig.documentReviewer, review: live.reviewConfig.review }, writerPromptFile: WRITER_PROMPT_FILE, reviewerPromptFile: DOC_REVIEWER_PROMPT_FILE, announce }),
    settings: createSettingsService({ configFile: prepared.configFile, dataDir: config.dataDir, live, hub }),
  };
}

async function closeAll(hub: ProjectHub, services: { readonly conversations: ConversationManager; readonly review: ReviewEngine; readonly features: FeatureEngine }): Promise<void> {
  await services.review.close();
  await services.features.close();
  await services.conversations.close();
  await hub.close();
}

/** Serves until SIGINT or SIGTERM, then removes the pid file. */
export async function runForeground(
  prepared: Prepared,
  version: string,
  announce: (line: string) => void,
): Promise<Result<void>> {
  const { config, tinysdd, pidFile } = prepared;
  const hub = await createProjectHub({ dataDir: config.dataDir, binaryPath: tinysdd.path, announce });
  const { conversations, review, features, settings } = createServices(prepared, hub, announce);
  const server = createServer(serverOptions(prepared, version, { hub, conversations, review, features, settings }, announce));
  const listening = await listen(server, config.host, config.port);
  if (!listening.ok) {
    await closeAll(hub, { conversations, review, features });
    return listening;
  }
  const info: PidInfo = {
    pid: process.pid,
    host: config.host,
    port: listening.value.port,
    startedAt: new Date().toISOString(),
    version,
    tinysdd: { version: tinysdd.version, path: tinysdd.path },
  };
  const acquired = acquirePidFile(pidFile, info);
  if (!acquired.ok) {
    await closeServer(server);
    await closeAll(hub, { conversations, review, features });
    return acquired;
  }
  const releaseOnExit = (): void => {
    releasePidFile(pidFile, process.pid);
  };
  process.once('exit', releaseOnExit);
  // Registered before announcing, so a signal sent right after the line is read is handled.
  review.start();
  features.start();
  const signalled = waitForSignal();
  announce(`tiny-sdd-ui ${version} listening on http://${config.host}:${String(info.port)} (pid ${String(process.pid)})`);
  await signalled;
  // Streams end first, so closing the server does not wait for them; then every agent process is stopped.
  await review.close();
  await features.close();
  await conversations.close();
  await closeServer(server);
  await hub.close();
  releaseOnExit();
  process.off('exit', releaseOnExit);
  return ok(undefined);
}

async function answersHealth(info: PidInfo): Promise<boolean> {
  try {
    const response = await fetch(`http://${connectHost(info.host)}:${String(info.port)}/health`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function openLog(dataDir: string): Result<number> {
  try {
    mkdirSync(dataDir, { recursive: true, mode: PRIVATE_DIR_MODE });
    return ok(openSync(logFilePath(dataDir), 'a', PRIVATE_FILE_MODE));
  } catch (error) {
    return fail('START_FAILED', `Cannot open the daemon log in ${dataDir}: ${describeError(error)}`);
  }
}

/** Spawns `start` as a detached child and returns once /health answers. */
export async function startDetached(prepared: Prepared): Promise<Result<PidInfo>> {
  const logFd = openLog(prepared.config.dataDir);
  if (!logFd.ok) {
    return logFd;
  }
  const entry = fileURLToPath(new URL('./bin.js', import.meta.url));
  const child = spawn(process.execPath, [entry, 'start'], {
    detached: true,
    stdio: ['ignore', logFd.value, logFd.value],
    env: process.env,
  });
  closeSync(logFd.value);
  const progress = { exited: false };
  child.once('exit', () => {
    progress.exited = true;
  });
  const deadline = Date.now() + DETACH_TIMEOUT_MS;
  while (!progress.exited && Date.now() < deadline) {
    const state = inspectPidFile(prepared.pidFile);
    if (state.ok && state.value.state === 'running' && state.value.info.pid === child.pid && (await answersHealth(state.value.info))) {
      child.unref();
      return ok(state.value.info);
    }
    await sleep(POLL_INTERVAL_MS);
  }
  // A daemon that is only slow keeps starting; the message says so instead of calling it a failed start.
  const reason = progress.exited ? 'The daemon exited during startup' : 'The daemon did not answer /health in time. It was not stopped and may still be starting: check with "tiny-sdd-ui status"';
  return fail('START_FAILED', `${reason}. See ${logFilePath(prepared.config.dataDir)}.`);
}

export function daemonState(dataDir: string): Result<PidState> {
  return inspectPidFile(pidFilePath(dataDir));
}

export interface StopOutcome {
  readonly stopped: boolean;
  readonly pid?: number;
}

async function waitForExit(pid: number): Promise<boolean> {
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) {
      return true;
    }
    await sleep(POLL_INTERVAL_MS);
  }
  return !isProcessAlive(pid);
}

function unverifiedMessage(pid: number, pidFile: string): string {
  return (
    `Process ${String(pid)} is recorded in ${pidFile} as the daemon, but it did not confirm it (no /health answer with that pid, ` +
    `and /proc does not show it running ${ENTRY_FILE}), so no signal was sent. ` +
    `Check by hand: "ps -p ${String(pid)} -o args=". If it is a tiny-sdd-ui daemon, stop it with "kill ${String(pid)}"; ` +
    `if it is something else, delete ${pidFile}.`
  );
}

export async function stopDaemon(dataDir: string): Promise<Result<StopOutcome>> {
  const pidFile = pidFilePath(dataDir);
  const state = inspectPidFile(pidFile);
  if (!state.ok) {
    return state;
  }
  if (state.value.state === 'absent') {
    return ok({ stopped: false });
  }
  if (state.value.state === 'stale') {
    const removed = removeStalePidFile(pidFile);
    return removed.ok ? ok({ stopped: false }) : removed;
  }
  const { info } = state.value;
  const { pid } = info;
  if (!(await isRecordedDaemon(info, ENTRY_FILE))) {
    return fail('STOP_UNVERIFIED', unverifiedMessage(pid, pidFile));
  }
  process.kill(pid, 'SIGTERM');
  if (!(await waitForExit(pid))) {
    return fail('STOP_TIMEOUT', `Process ${String(pid)} did not exit within ${String(STOP_TIMEOUT_MS / MS_PER_SECOND)} seconds after SIGTERM.`);
  }
  releasePidFile(pidFile, pid);
  return ok({ stopped: true, pid });
}
