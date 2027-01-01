import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  assertNoSymlinkPath,
  digestJson,
  ensureDirectory,
  normalizeProjectRelative,
  sha256,
  tinyError,
} from './fs-utils.mjs';
import { parseChecksManifest } from './checks-manifest.mjs';
import { checkRunnerAvailable, CHECK_LIMIT_DEFAULTS, runCheck } from './check-runner.mjs';
import {
  BENCHMARK_ROLES,
  BENCHMARK_UNKNOWN,
  assertRunnableBenchmarkRole,
  buildBenchmarkConfigIdentity as buildConfigIdentity,
  parseBenchmarkChallenge,
  parseBenchmarkSuite,
} from './benchmark-schema.mjs';
import { BENCHMARK_VERIFIER_STATUSES, parseBenchmarkCaseResult } from './benchmark-results.mjs';
import { writeBenchmarkResults } from './benchmark-results-writer.mjs';
import { registerQualificationInvocation } from './qualification-store.mjs';
import { runWorker, workerLimits } from './worker.mjs';
import { inspectEffectiveModelSettings, assertEffectiveModelSettingsConfirmed } from './effective-model-settings.mjs';
import { defaultPiAgentDir, preflightPiWorker, validatePiWorker } from './pi-environment.mjs';
import { DEFAULT_RUNTIME_SCOPE } from './file-scope.mjs';
import { profileIdentityDigest } from './model-registry.mjs';

const execFileAsync = promisify(execFile);
const RESERVED_VERIFIER_ROOT = '__tinysdd_benchmark_verifier';
const DEFAULT_CHECK_BUDGET = 12;
const MAX_CHECK_BUDGET = 20;
const CHECK_RUNNER_VERSION = 'runCheck-v1';
const PATH_FLAGS = new Set(['--require', '-r', '--import', '--loader']);
const VALUE_FLAGS = new Set(['-e', '--eval', '--input-type', '--test-name-pattern']);
const BENCHMARK_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,127}$/u;
const TINYSDD_ROOT = fileURLToPath(new URL('..', import.meta.url));

function invalid(message, details = undefined) {
  throw tinyError('BENCHMARK_RUNNER_INVALID', message, details);
}

function isInside(root, candidate) {
  const escaped = relative(root, candidate);
  return escaped === '' || (escaped !== '..' && !escaped.startsWith('../') && !escaped.startsWith('/'));
}

function normalizedPath(value, label) {
  try {
    return normalizeProjectRelative(value, label);
  } catch (error) {
    invalid(error instanceof Error ? error.message : String(error), { field: label });
  }
}

async function realDirectory(target, label) {
  if (typeof target !== 'string' || target.length === 0 || !target.startsWith('/')) invalid(`${label} must be an absolute path`);
  const absolute = resolve(target);
  await assertNoSymlinkPath(absolute, { allowMissing: false, requireDirectory: true }).catch((error) => invalid(error.message, { field: label }));
  let info;
  try {
    info = await lstat(absolute);
  } catch {
    invalid(`${label} is not a readable directory`);
  }
  if (!info.isDirectory() || info.isSymbolicLink()) invalid(`${label} must be a real directory`);
  const canonical = await realpath(absolute);
  if (canonical !== absolute) invalid(`${label} resolves through a symlink`);
  return absolute;
}

async function existingPath(root, value, label, { directory = false, file = false } = {}) {
  const relativePath = normalizedPath(value, label);
  const target = resolve(root, ...relativePath.split('/'));
  if (!isInside(root, target)) invalid(`${label} escapes its root`);
  await assertNoSymlinkPath(target, { allowMissing: false, requireDirectory: directory }).catch((error) => invalid(error.message, { field: label, causeCode: error?.code }));
  const info = await lstat(target);
  if (info.isSymbolicLink()) invalid(`${label} may not be a symlink`);
  if (directory && !info.isDirectory()) invalid(`${label} must be a directory`);
  if (file && !info.isFile()) invalid(`${label} must be a regular file`);
  return { path: relativePath, absolute: target, info };
}

async function readSuiteFile(root, ref, label) {
  const resource = await existingPath(root, ref.path, label, { file: true });
  const text = await readFile(resource.absolute, 'utf8');
  const actual = sha256(text);
  if (actual !== ref.sha256) invalid(`${label} digest does not match its declared reference`, { path: ref.path });
  return { ...resource, text, sha256: actual };
}

async function pathExists(target) {
  try {
    await lstat(target);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

async function copyRegularTree(source, destination, label = 'tree') {
  const sourceRoot = await realDirectory(source, `${label} source`);
  await assertNoSymlinkPath(destination, { allowMissing: true, requireDirectory: false });
  await mkdir(destination, { recursive: true, mode: 0o700 });
  await assertNoSymlinkPath(destination, { allowMissing: false, requireDirectory: true });
  async function visit(from, to, prefix) {
    for (const entry of await readdir(from, { withFileTypes: true })) {
      const sourcePath = join(from, entry.name);
      const destinationPath = join(to, entry.name);
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const info = await lstat(sourcePath);
      if (info.isSymbolicLink()) invalid(`${label} contains a symlink`, { path: relativePath });
      if (info.isDirectory()) {
        await mkdir(destinationPath, { recursive: true, mode: 0o700 });
        await visit(sourcePath, destinationPath, relativePath);
      } else if (info.isFile()) {
        await mkdir(dirname(destinationPath), { recursive: true, mode: 0o700 });
        await copyFile(sourcePath, destinationPath);
      } else {
        invalid(`${label} contains an unsupported filesystem entry`, { path: relativePath });
      }
    }
  }
  await visit(sourceRoot, destination, '');
  return destination;
}

async function assertRegularTree(root, label) {
  await realDirectory(root, label);
  async function visit(current, prefix) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const info = await lstat(path);
      if (info.isSymbolicLink()) invalid(`${label} contains a symlink`, { path: relativePath });
      if (info.isDirectory()) await visit(path, relativePath);
      else if (!info.isFile()) invalid(`${label} contains an unsupported filesystem entry`, { path: relativePath });
    }
  }
  await visit(root, '');
}

async function treeDigest(root) {
  const entries = [];
  async function visit(current, prefix) {
    for (const entry of (await readdir(current, { withFileTypes: true })).sort((left, right) => left.name.localeCompare(right.name))) {
      const path = join(current, entry.name);
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const info = await lstat(path);
      if (info.isSymbolicLink()) invalid('fixture contains a symlink', { path: relativePath });
      if (info.isDirectory()) {
        await visit(path, relativePath);
      } else if (info.isFile()) {
        entries.push({ path: relativePath, bytes: info.size, sha256: sha256(await readFile(path)) });
      } else {
        invalid('fixture contains an unsupported filesystem entry', { path: relativePath });
      }
    }
  }
  await visit(await realDirectory(root, 'fixture'), '');
  return { entries, sha256: digestJson(entries) };
}

async function resolveCodeRevision(root, supplied) {
  if (supplied !== undefined) return supplied;
  if (typeof root !== 'string') return BENCHMARK_UNKNOWN;
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: root, timeout: 5000, maxBuffer: 1024 });
    const revision = stdout.trim();
    return /^[0-9a-f]{40}$/u.test(revision) ? revision : BENCHMARK_UNKNOWN;
  } catch {
    return BENCHMARK_UNKNOWN;
  }
}

async function packageVersion() {
  try {
    const value = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    return typeof value.version === 'string' && value.version.length > 0 ? value.version : BENCHMARK_UNKNOWN;
  } catch {
    return BENCHMARK_UNKNOWN;
  }
}

async function installedPiVersion(runtime) {
  const executable = runtime?.piExecutable ?? join(dirname(process.execPath), 'pi');
  if (typeof executable !== 'string' || !executable.startsWith('/')) return BENCHMARK_UNKNOWN;
  let current;
  try {
    current = dirname(await realpath(executable));
  } catch {
    return BENCHMARK_UNKNOWN;
  }
  for (let count = 0; count < 8; count += 1) {
    try {
      const packageInfo = JSON.parse(await readFile(join(current, 'package.json'), 'utf8'));
      if (typeof packageInfo.name === 'string' && typeof packageInfo.version === 'string' && packageInfo.version.length > 0) {
        return packageInfo.version;
      }
    } catch {
      // Continue toward the bounded install root.
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return BENCHMARK_UNKNOWN;
}

function workerEffectiveLimits(worker) {
  const limits = worker?.limits && typeof worker.limits === 'object' && !Array.isArray(worker.limits) ? worker.limits : {};
  return {
    timeoutMs: Number.isInteger(limits.timeoutMs) && limits.timeoutMs > 0 ? limits.timeoutMs : workerLimits.DEFAULT_TIMEOUT_MS,
    maxToolCalls: Number.isInteger(limits.maxToolCalls) && limits.maxToolCalls > 0 ? limits.maxToolCalls : workerLimits.DEFAULT_TOOL_LIMIT,
    firstWriteMs: Object.hasOwn(limits, 'firstWriteMs') ? limits.firstWriteMs : null,
  };
}

// Benchmarks run with the limits they are pinned to: a limit the worker does not
// set takes the benchmark default, and the progress watchdog stays off. Identities
// and the runs they describe then agree even for a worker object built by hand.
function pinBenchmarkWorker(worker) {
  const limits = worker?.limits && typeof worker.limits === 'object' && !Array.isArray(worker.limits) ? worker.limits : {};
  return {
    ...worker,
    limits: {
      ...limits,
      timeoutMs: limits.timeoutMs ?? workerLimits.DEFAULT_TIMEOUT_MS,
      maxToolCalls: limits.maxToolCalls ?? workerLimits.DEFAULT_TOOL_LIMIT,
      maxCheckRuns: limits.maxCheckRuns ?? DEFAULT_CHECK_BUDGET,
      idleMs: null,
    },
  };
}

function workerEffectiveCheckBudget(worker) {
  const value = worker?.limits?.maxCheckRuns;
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_CHECK_BUDGET;
}

function checkRunnerOptions(value) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('checkRunnerOptions must be an object');
  const allowed = new Set(['bwrapPath', 'prlimitPath', 'setprivPath', 'nodeRoot', 'tempRoot', 'limits', 'runAs']);
  for (const key of Object.keys(value)) if (!allowed.has(key)) invalid(`checkRunnerOptions contains unknown key: ${key}`);
  return structuredClone(value);
}

function normalizeCheckLimits(value) {
  if (value === undefined) return { ...CHECK_LIMIT_DEFAULTS };
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('checkLimits must be an object');
  for (const [key, entry] of Object.entries(value)) {
    if (!Object.hasOwn(CHECK_LIMIT_DEFAULTS, key)) invalid(`checkLimits contains unknown key: ${key}`);
    if (!Number.isSafeInteger(entry) || entry < 1) invalid(`checkLimits.${key} must be a positive integer`);
  }
  return { ...CHECK_LIMIT_DEFAULTS, ...structuredClone(value) };
}

function resolveCheckRunnerConfig(checkLimits, runnerOptions) {
  const options = checkRunnerOptions(runnerOptions);
  const topLevel = checkLimits === undefined ? undefined : normalizeCheckLimits(checkLimits);
  const nested = options.limits === undefined ? undefined : normalizeCheckLimits(options.limits);
  if (topLevel !== undefined && nested !== undefined && digestJson(topLevel) !== digestJson(nested)) {
    invalid('checkLimits and checkRunnerOptions.limits must agree');
  }
  const limits = topLevel ?? nested ?? normalizeCheckLimits(undefined);
  return { ...options, limits };
}

async function resolveWorkerSettings(workerSettings, worker, profile, runtime) {
  if (workerSettings !== undefined && workerSettings !== BENCHMARK_UNKNOWN
    && (!workerSettings || typeof workerSettings !== 'object' || Array.isArray(workerSettings))) {
    invalid('workerSettings must be an object or UNKNOWN');
  }
  const base = {
    sandbox: runtime?.test === true ? 'test-runtime' : runtime?.sandbox ?? (process.platform === 'darwin' ? 'seatbelt' : 'bubblewrap'),
    effectiveMaxTokens: BENCHMARK_UNKNOWN,
    effectiveReasoning: BENCHMARK_UNKNOWN,
    effectiveThinkingControl: BENCHMARK_UNKNOWN,
    effectiveThinkingReason: BENCHMARK_UNKNOWN,
    effectiveThinkingField: BENCHMARK_UNKNOWN,
    effectiveThinkingBudgetValue: BENCHMARK_UNKNOWN,
    effectiveCompat: BENCHMARK_UNKNOWN,
    endpointFingerprint: BENCHMARK_UNKNOWN,
  };
  try {
    const preflight = await preflightPiWorker({
      worker,
      profile,
      sourceAgentDir: runtime?.sourceAgentDir ?? defaultPiAgentDir(),
      sourceEnv: runtime?.sourceEnv ?? process.env,
    });
    const observed = {
      sandbox: base.sandbox,
      effectiveMaxTokens: preflight.maxTokens.value,
      effectiveReasoning: preflight.effectiveReasoning ?? BENCHMARK_UNKNOWN,
      effectiveThinkingControl: preflight.thinking.control ?? BENCHMARK_UNKNOWN,
      effectiveThinkingReason: preflight.thinking.reason ?? BENCHMARK_UNKNOWN,
      effectiveThinkingField: preflight.thinkingTokenBudgetField ?? BENCHMARK_UNKNOWN,
      effectiveThinkingBudgetValue: preflight.thinkingBudget?.tokens ?? BENCHMARK_UNKNOWN,
      effectiveCompat: preflight.effectiveCompat ?? BENCHMARK_UNKNOWN,
      endpointFingerprint: preflight.endpointFingerprint ?? BENCHMARK_UNKNOWN,
    };
    if (workerSettings === undefined || workerSettings === BENCHMARK_UNKNOWN) return observed;
    return workerSettings && typeof workerSettings === 'object' && !Array.isArray(workerSettings)
      ? { ...workerSettings, ...observed }
      : workerSettings;
  } catch {
    if (workerSettings === undefined || workerSettings === BENCHMARK_UNKNOWN) return base;
    return workerSettings && typeof workerSettings === 'object' && !Array.isArray(workerSettings)
      ? { ...workerSettings, ...base }
      : workerSettings;
  }
}

async function resolveBenchmarkProfile({ profile, worker, projectRoot, suiteRoot }) {
  const source = profile ?? worker.profile;
  if (source === undefined || source === null) return null;
  if (typeof source === 'object' && !Array.isArray(source)) return structuredClone(source);
  if (typeof source !== 'string') invalid('worker profile must be an object or project-relative JSON path');
  const roots = [...new Set([projectRoot, suiteRoot].filter((root) => typeof root === 'string'))];
  for (const root of roots) {
    let resource;
    try {
      resource = await existingPath(await realDirectory(root, 'profile root'), source, 'worker profile', { file: true });
    } catch (error) {
      if (error?.code === 'BENCHMARK_RUNNER_INVALID' && error.details?.causeCode === 'PATH_NOT_FOUND') continue;
      throw error;
    }
    let value;
    try {
      value = JSON.parse(await readFile(resource.absolute, 'utf8'));
    } catch (error) {
      if (error instanceof SyntaxError) invalid('worker profile is not valid JSON', { path: source });
      throw error;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('worker profile must contain an object', { path: source });
    return structuredClone(value);
  }
  invalid('worker profile is not present in the project or suite', { path: source });
}

function workerCheckAvailability(runtime) {
  if (runtime?.test === true) {
    if (typeof runtime.checkRunner === 'function') return { available: true, reason: null, testInjected: true };
    const availability = checkRunnerAvailable();
    return availability.available
      ? { available: false, reason: 'test runtime did not provide a check runner', testInjected: false }
      : { ...availability, testInjected: false };
  }
  return { ...checkRunnerAvailable(), testInjected: false };
}

async function buildIdentity({ suite, suiteSha256, challenges, verifierContent, worker, profile, runtime, model, workerSettings, piVersion, tinySddVersion, codeRevision, checkBudget, checkLimits, verifierMode, suiteRoot, projectRoot, checkRunnerOptions: runnerOptions, runChecksDeclared = true }) {
  const options = resolveCheckRunnerConfig(checkLimits, runnerOptions);
  const verifierAvailability = checkRunnerAvailable(options);
  const workerAvailability = workerCheckAvailability(runtime);
  const effectiveLimits = workerEffectiveLimits(worker);
  const effectiveCheckBudget = workerEffectiveCheckBudget(worker);
  const effectiveCheckLimits = options.limits;
  const profileDigest = profile === undefined || profile === null ? BENCHMARK_UNKNOWN : profileIdentityDigest(profile);
  const runtimeVersion = process.version;
  const code = await resolveCodeRevision(TINYSDD_ROOT, codeRevision);
  const version = tinySddVersion ?? await packageVersion();
  const modelMetadata = model ?? worker.modelMetadata ?? {};
  if (!modelMetadata || typeof modelMetadata !== 'object' || Array.isArray(modelMetadata)) invalid('model metadata must be an object');
  if (modelMetadata.provider !== undefined && modelMetadata.provider !== worker.provider) {
    invalid('model metadata provider must match worker.provider');
  }
  if (modelMetadata.id !== undefined && modelMetadata.id !== worker.model) {
    invalid('model metadata id must match worker.model');
  }
  const resolvedModel = { ...modelMetadata, provider: worker.provider, id: worker.model };
  const verifierConfigSha256 = digestJson({
    mode: verifierMode,
    checkLimits: effectiveCheckLimits,
    checkBudget,
    challenges: challenges.map(({ ref, resource, challenge }) => ({
      path: ref.path,
      sha256: resource.sha256,
      id: challenge.id,
      version: challenge.version,
      fixture: challenge.fixture,
      packet: challenge.packet,
      verifier: challenge.verifier,
      verifierContent: verifierContent?.[challenge.id] ?? BENCHMARK_UNKNOWN,
    })),
  });
  const checkRunnerConfigSha256 = digestJson({
    version: CHECK_RUNNER_VERSION,
    limits: effectiveCheckLimits,
    availability: verifierAvailability,
    options: {
      bwrapPath: options.bwrapPath ?? null,
      prlimitPath: options.prlimitPath ?? null,
      setprivPath: options.setprivPath ?? null,
      nodeRoot: options.nodeRoot ?? null,
      tempRoot: options.tempRoot ?? null,
      runAs: options.runAs ?? null,
    },
  });
  const settings = await resolveWorkerSettings(workerSettings, worker, profile, runtime);
  const discoveredPiVersion = await installedPiVersion(runtime);
  const resolvedPiVersion = piVersion ?? (runtime?.test ? 'test-harness' : discoveredPiVersion);
  if (piVersion !== undefined && piVersion !== BENCHMARK_UNKNOWN
    && discoveredPiVersion !== BENCHMARK_UNKNOWN && piVersion !== discoveredPiVersion) {
    invalid('piVersion does not match the installed Pi runtime version');
  }
  const identityInput = {
    model: resolvedModel,
    worker: { profileDigest, limits: effectiveLimits, settings },
    pi: { version: resolvedPiVersion },
    tinySdd: { version, codeRevision: code },
    suite: { id: suite.id, version: suite.version, contentSha256: suiteSha256 },
    verifier: {
      configSha256: verifierConfigSha256,
      checkRunner: { version: CHECK_RUNNER_VERSION, configSha256: checkRunnerConfigSha256 },
    },
    runChecks: {
      declared: runChecksDeclared,
      available: runChecksDeclared && workerAvailability.available,
      budget: effectiveCheckBudget,
      unavailableReason: !runChecksDeclared || workerAvailability.available ? BENCHMARK_UNKNOWN : workerAvailability.reason,
      provenance: {
        source: 'worker.runtime.json',
        unavailableReason: !runChecksDeclared || workerAvailability.available ? BENCHMARK_UNKNOWN : workerAvailability.reason,
      },
    },
    environment: {
      runtime: process.release?.name ?? 'node',
      runtimeVersion,
      platform: process.platform,
      arch: process.arch,
    },
  };
  return { ...buildConfigIdentity(identityInput), availability: verifierAvailability, effectiveCheckLimits, checkRunnerOptions: options, workerAvailability };
}

async function loadSuite(suiteRoot, suitePath = 'suite.json') {
  const root = await realDirectory(suiteRoot, 'suite root');
  const suiteFile = await existingPath(root, suitePath, 'suite path', { file: true });
  const suiteText = await readFile(suiteFile.absolute, 'utf8');
  const suite = parseBenchmarkSuite(suiteText);
  const suiteSha256 = sha256(suiteText);
  const challenges = [];
  const ids = new Set();
  for (const ref of suite.challenges) {
    const resource = await readSuiteFile(root, ref, `challenge ${ref.path}`);
    const challenge = parseBenchmarkChallenge(resource.text);
    if (ids.has(challenge.id)) invalid(`suite contains duplicate challenge id: ${challenge.id}`);
    ids.add(challenge.id);
    challenges.push({ ref, challenge, resource });
  }
  return { root, suite, suiteSha256, suiteFile, suiteText, suitePath, challenges };
}

async function loadFixture(root, challenge) {
  const resource = await existingPath(root, challenge.fixture.path, `challenge ${challenge.id} fixture`, { directory: true });
  await assertRegularTree(resource.absolute, `challenge ${challenge.id} fixture`);
  const digest = await treeDigest(resource.absolute);
  if (digest.sha256 !== challenge.fixture.sha256) invalid(`challenge ${challenge.id} fixture digest does not match its declared reference`);
  return { ...resource, treeDigest: digest };
}

async function loadPacket(root, challenge) {
  const [brief, context, checks] = await Promise.all([
    readSuiteFile(root, challenge.packet.brief, `challenge ${challenge.id} brief`),
    readSuiteFile(root, challenge.packet.context, `challenge ${challenge.id} context`),
    readSuiteFile(root, challenge.packet.checks, `challenge ${challenge.id} checks`),
  ]);
  const checksManifest = parseChecksManifest(checks.text);
  return {
    brief,
    context,
    checks,
    checksManifest,
    packet: {
      taskId: challenge.id,
      briefText: brief.text,
      briefSha256: brief.sha256,
      context: { path: `.tinysdd/tasks/${challenge.id}-context.json`, text: context.text, sha256: context.sha256 },
      checks: { path: `.tinysdd/tasks/${challenge.id}-checks.json`, text: checks.text, sha256: checks.sha256 },
      runtimeScope: { ...DEFAULT_RUNTIME_SCOPE },
      allowedPaths: challenge.packet.allowedPaths,
      protectedPaths: challenge.packet.protectedPaths,
    },
  };
}

async function loadVerifier(root, ref, challengeId, visibility) {
  const resource = await readSuiteFile(root, ref, `challenge ${challengeId} ${visibility} verifier`);
  return { resource, manifest: parseChecksManifest(resource.text) };
}

function verifierResourceArguments(check) {
  const result = [];
  for (let index = 1; index < check.argv.length; index += 1) {
    const argument = check.argv[index];
    const previous = check.argv[index - 1];
    const inlinePath = [...PATH_FLAGS].find((flag) => argument.startsWith(`${flag}=`));
    if (inlinePath !== undefined) {
      result.push(argument.slice(inlinePath.length + 1));
      continue;
    }
    if (VALUE_FLAGS.has(previous)) continue;
    if (PATH_FLAGS.has(previous)) {
      if (!argument.startsWith('-')) result.push(argument);
      continue;
    }
    if (PATH_FLAGS.has(argument)) continue;
    if (argument.startsWith('-')) continue;
    result.push(argument);
  }
  return result;
}

async function verifierSources(root, definition, visibility) {
  const sources = [{ path: definition.resource.path, absolute: definition.resource.absolute, kind: 'manifest', sha256: definition.resource.sha256 }];
  const seen = new Set([definition.resource.path]);
  const addFile = async (source, kind) => {
    if (seen.has(source.path)) return;
    seen.add(source.path);
    sources.push({ path: source.path, absolute: source.absolute, kind, sha256: sha256(await readFile(source.absolute)) });
  };
  for (const mount of definition.manifest.dependencyMounts) {
    const source = await resolveVerifierResource(root, definition.resource.path, mount, `${visibility} dependency mount`, { directory: true });
    await assertRegularTree(source.absolute, `${visibility} dependency mount`);
    const tree = await treeDigest(source.absolute);
    if (!seen.has(source.path)) {
      seen.add(source.path);
      sources.push({ path: source.path, absolute: source.absolute, kind: 'dependency-tree', treeSha256: tree.sha256 });
    }
  }
  for (const check of definition.manifest.checks) {
    for (const argument of verifierResourceArguments(check)) {
      let source;
      try {
        source = await resolveVerifierResource(root, definition.resource.path, argument, `${visibility} verifier file`);
      } catch (error) {
        if (!argument.includes('/') && !/[./]/u.test(argument)) continue;
        throw error;
      }
      await addFile(source, 'check-file');
    }
  }
  return sources;
}

async function prepareVerifierDefinitions(suiteInfo) {
  const verifierRoot = await existingPath(suiteInfo.root, 'verifier', 'suite verifier root', { directory: true });
  const verifierTree = await treeDigest(verifierRoot.absolute);
  const content = {};
  for (const challengeInfo of suiteInfo.challenges) {
    const visible = await loadVerifier(suiteInfo.root, challengeInfo.challenge.verifier.visible, challengeInfo.challenge.id, 'visible');
    const heldOut = await loadVerifier(suiteInfo.root, challengeInfo.challenge.verifier.heldOut, challengeInfo.challenge.id, 'held-out');
    const visibleSources = await verifierSources(suiteInfo.root, visible, 'visible');
    const heldOutSources = await verifierSources(suiteInfo.root, heldOut, 'held-out');
    challengeInfo.verifierDefinitions = { visible, heldOut };
    content[challengeInfo.challenge.id] = {
      verifierTreeSha256: verifierTree.sha256,
      visible: visibleSources.map(({ path, kind, sha256: contentSha256, treeSha256 }) => ({ path, kind, ...(contentSha256 ? { sha256: contentSha256 } : {}), ...(treeSha256 ? { treeSha256 } : {}) })),
      heldOut: heldOutSources.map(({ path, kind, sha256: contentSha256, treeSha256 }) => ({ path, kind, ...(contentSha256 ? { sha256: contentSha256 } : {}), ...(treeSha256 ? { treeSha256 } : {}) })),
    };
  }
  return content;
}

/**
 * Rebuild benchmark identity from local inputs without running a worker or a
 * verifier. This is used for read-only qualification applicability checks.
 */
export async function inspectBenchmarkIdentity({
  projectRoot,
  suiteRoot,
  suitePath = 'suite.json',
  worker,
  workerName,
  profile = null,
  runtime,
  model,
  workerSettings,
  piVersion,
  tinySddVersion,
  codeRevision,
  maxCheckRuns = DEFAULT_CHECK_BUDGET,
  checkLimits,
  checkRunnerOptions,
  verifierMode = 'runCheck',
  runChecksDeclared = true,
} = {}) {
  if (typeof suiteRoot !== 'string') invalid('suiteRoot is required');
  if (!worker || worker.type !== 'pi') invalid('benchmark identity inspection supports only the pi worker adapter');
  try {
    validatePiWorker(worker);
  } catch (error) {
    invalid(error instanceof Error ? error.message : String(error));
  }
  const suiteInfo = await loadSuite(suiteRoot, suitePath);
  const verifierContent = await prepareVerifierDefinitions(suiteInfo);
  const effectiveProfile = await resolveBenchmarkProfile({ profile, worker, projectRoot, suiteRoot: suiteInfo.root });
  if (!Number.isInteger(maxCheckRuns) || maxCheckRuns < 1 || maxCheckRuns > MAX_CHECK_BUDGET) invalid(`maxCheckRuns must be an integer from 1 to ${MAX_CHECK_BUDGET}`);
  const config = await buildIdentity({
    suite: suiteInfo.suite,
    suiteSha256: suiteInfo.suiteSha256,
    challenges: suiteInfo.challenges,
    verifierContent,
    worker,
    profile: effectiveProfile,
    runtime,
    model,
    workerSettings,
    piVersion,
    tinySddVersion,
    codeRevision,
    checkBudget: maxCheckRuns,
    checkLimits,
    verifierMode,
    suiteRoot: suiteInfo.root,
    projectRoot,
    checkRunnerOptions,
    runChecksDeclared,
  });
  return {
    suite: { id: suiteInfo.suite.id, version: suiteInfo.suite.version, sha256: suiteInfo.suiteSha256 },
    identity: config.identity,
    configDigest: config.configDigest,
    profile: effectiveProfile,
    checkRunner: config.availability,
  };
}

async function assertVerifierOutsideFixture(fixture, definition, visibility, suiteRoot) {
  const sources = await verifierSources(suiteRoot, definition, visibility);
  for (const source of sources) {
    if (isInside(fixture.absolute, source.absolute)) {
      invalid(`${visibility} verifier material is inside the worker fixture`, { path: source.path });
    }
  }
}

function suiteInputDigest(suiteInfo) {
  return digestJson({
    suiteSha256: suiteInfo.suiteSha256,
    challenges: suiteInfo.challenges.map(({ ref, resource, challenge }) => ({
      path: ref.path,
      sha256: resource.sha256,
      challenge,
    })),
  });
}

async function assertBenchmarkInputsStable(suiteInfo, verifierContent) {
  const current = await loadSuite(suiteInfo.root, suiteInfo.suitePath);
  const currentVerifierContent = await prepareVerifierDefinitions(current);
  if (suiteInputDigest(current) !== suiteInputDigest(suiteInfo)
    || digestJson(currentVerifierContent) !== digestJson(verifierContent)) {
    invalid('benchmark suite or verifier content changed during invocation');
  }
}

function underOrEqual(parent, child) {
  return child === parent || child.startsWith(`${parent}/`);
}

function verifierSuffix(path) {
  return path.startsWith('verifier/') ? path.slice('verifier/'.length) : path;
}

async function resolveVerifierResource(root, manifestPath, token, label, { directory = false } = {}) {
  const candidates = [];
  const normalized = normalizedPath(token, label);
  if (normalized.startsWith('verifier/')) candidates.push(normalized);
  candidates.push(`${dirname(manifestPath).replaceAll('\\', '/')}/${normalized}`);
  candidates.push(normalized);
  const unique = [...new Set(candidates)];
  for (const candidate of unique) {
    try {
      return await existingPath(root, candidate, label, { directory, file: !directory });
    } catch (error) {
      if (error?.code === 'BENCHMARK_RUNNER_INVALID' && error.details?.causeCode === 'PATH_NOT_FOUND') continue;
      throw error;
    }
  }
  invalid(`${label} is not present in the suite`, { path: token });
}

function mountDestination(prefix, sourcePath) {
  return `${prefix}/${verifierSuffix(sourcePath)}`;
}

function rewritePathToken(token, pathMap, { modulePath = false } = {}) {
  for (const entry of pathMap) {
    if (token === entry.original || token.startsWith(`${entry.original}/`)) {
      const rewritten = `${entry.destination}${token.slice(entry.original.length)}`;
      return modulePath ? `./${rewritten}` : rewritten;
    }
  }
  for (const flag of PATH_FLAGS) {
    const prefix = `${flag}=`;
    if (token.startsWith(prefix)) {
      return `${prefix}${rewritePathToken(token.slice(prefix.length), pathMap, { modulePath: true })}`;
    }
  }
  return token;
}

function rewriteCheckArguments(argv, pathMap) {
  const rewritten = [];
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    rewritten.push(argument);
    if (PATH_FLAGS.has(argument) && index + 1 < argv.length && !argv[index + 1].startsWith('-')) {
      index += 1;
      rewritten.push(rewritePathToken(argv[index], pathMap, { modulePath: true }));
      continue;
    }
    rewritten[rewritten.length - 1] = rewritePathToken(argument, pathMap);
  }
  return rewritten;
}

async function verifierPlan(root, manifestPath, manifest, visibility, candidateDir, packet) {
  const prefix = `${RESERVED_VERIFIER_ROOT}/${visibility}`;
  const pathMap = [];
  const files = new Map();
  const mounts = [];
  for (const mount of manifest.dependencyMounts) {
    const source = await resolveVerifierResource(root, manifestPath, mount, `${visibility} dependency mount`, { directory: true });
    await assertRegularTree(source.absolute, `${visibility} dependency mount`);
    const target = mountDestination(prefix, source.path);
    mounts.push({ source: source.absolute, target });
    pathMap.push({ original: source.path, destination: target });
  }
  for (const [index, mount] of mounts.entries()) {
    for (const other of mounts.slice(index + 1)) {
      if (underOrEqual(mount.target, other.target) || underOrEqual(other.target, mount.target)) {
        invalid(`dependency mounts overlap: ${mount.target}, ${other.target}`);
      }
    }
  }
  for (const check of manifest.checks) {
    for (const argument of verifierResourceArguments(check)) {
      let source;
      try {
        source = await resolveVerifierResource(root, manifestPath, argument, `${visibility} verifier file`);
      } catch (error) {
        if (argument.startsWith('-') || !/[./]/u.test(argument)) continue;
        throw error;
      }
      const destination = mountDestination(prefix, source.path);
      pathMap.push({ original: argument, destination });
      files.set(source.path, { source: source.absolute, destination });
    }
  }
  const destinations = new Map();
  for (const file of files.values()) {
    const previous = destinations.get(file.destination);
    if (previous !== undefined && previous !== file.source) {
      invalid(`verifier overlay contains duplicate destination: ${file.destination}`);
    }
    destinations.set(file.destination, file.source);
  }
  const candidatePrefix = resolve(candidateDir, ...prefix.split('/'));
  if (await pathExists(candidatePrefix)) invalid(`candidate contains reserved verifier path: ${prefix}`);
  const candidateEntries = await candidatePaths(candidateDir);
  for (const mount of mounts) {
    for (const entry of candidateEntries) {
      if (underOrEqual(mount.target, entry) || underOrEqual(entry, mount.target)) invalid(`dependency mount overlaps candidate path: ${mount.target}`);
    }
    for (const path of [...packet.allowedPaths, ...packet.protectedPaths]) {
      if (underOrEqual(mount.target, path) || underOrEqual(path, mount.target)) invalid(`dependency mount overlaps packet path: ${mount.target}`);
    }
  }
  for (const file of files.values()) {
    for (const entry of candidateEntries) {
      if (underOrEqual(file.destination, entry) || underOrEqual(entry, file.destination)) invalid(`verifier overlay collides with candidate path: ${file.destination}`);
    }
    for (const mount of mounts) {
      if (underOrEqual(mount.target, file.destination) || underOrEqual(file.destination, mount.target)) invalid(`verifier overlay overlaps dependency mount: ${file.destination}`);
    }
    const destination = resolve(candidateDir, ...file.destination.split('/'));
    await assertNoSymlinkPath(destination, { allowMissing: true, requireDirectory: false }).catch((error) => invalid(error.message));
  }
  const rewrittenChecks = manifest.checks.map((check) => ({
    id: check.id,
    timeoutMs: check.timeoutMs,
    argv: rewriteCheckArguments(check.argv, pathMap),
  }));
  for (const mount of mounts) {
    const mountTarget = resolve(candidateDir, ...mount.target.split('/'));
    await assertNoSymlinkPath(mountTarget, { allowMissing: true, requireDirectory: false }).catch((error) => invalid(error.message));
  }
  return { prefix, files: [...files.values()], mounts, checks: rewrittenChecks };
}

async function candidatePaths(root) {
  const result = [];
  async function visit(current, prefix) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const info = await lstat(path);
      if (info.isSymbolicLink()) invalid('candidate contains a symlink', { path: relativePath });
      result.push(relativePath);
      if (info.isDirectory()) await visit(path, relativePath);
      else if (!info.isFile()) invalid('candidate contains an unsupported filesystem entry', { path: relativePath });
    }
  }
  await visit(root, '');
  return result;
}

async function applyVerifierPlan(candidateDir, plan) {
  for (const file of plan.files) {
    const destination = resolve(candidateDir, ...file.destination.split('/'));
    if (await pathExists(destination)) invalid(`verifier overlay collides with candidate path: ${file.destination}`);
    await assertNoSymlinkPath(dirname(destination), { allowMissing: true, requireDirectory: false });
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    await assertNoSymlinkPath(dirname(destination), { allowMissing: false, requireDirectory: true });
    await copyFile(file.source, destination);
  }
}

function unknownVerifierRecord(checkId, definitionSha256) {
  return {
    checkId,
    definitionSha256,
    status: 'not_run',
    exitCode: BENCHMARK_UNKNOWN,
    signal: BENCHMARK_UNKNOWN,
    timedOut: BENCHMARK_UNKNOWN,
    durationMs: BENCHMARK_UNKNOWN,
    output: { ref: BENCHMARK_UNKNOWN, sha256: BENCHMARK_UNKNOWN, truncated: BENCHMARK_UNKNOWN },
    sandbox: BENCHMARK_UNKNOWN,
  };
}

function unavailableVerifierRecord(checkId, definitionSha256) {
  return {
    checkId,
    definitionSha256,
    status: 'unavailable',
    exitCode: BENCHMARK_UNKNOWN,
    signal: BENCHMARK_UNKNOWN,
    timedOut: BENCHMARK_UNKNOWN,
    durationMs: BENCHMARK_UNKNOWN,
    output: { ref: BENCHMARK_UNKNOWN, sha256: BENCHMARK_UNKNOWN, truncated: BENCHMARK_UNKNOWN },
    sandbox: BENCHMARK_UNKNOWN,
  };
}

function statusFromCheck(result) {
  return result.exitCode === 0 && result.signal === null && result.timedOut === false ? 'passed' : 'failed';
}

function normalizeInjectedVerifier(value, check, definitionSha256) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(`test verifier result for ${check.id} must be an object`);
  const status = value.status ?? statusFromCheck(value);
  if (!BENCHMARK_VERIFIER_STATUSES.includes(status)) invalid(`test verifier status is invalid: ${status}`);
  if (status === 'unavailable' || status === 'not_run') return status === 'unavailable' ? unavailableVerifierRecord(check.id, definitionSha256) : unknownVerifierRecord(check.id, definitionSha256);
  const output = value.output && typeof value.output === 'object' && !Array.isArray(value.output) ? value.output : {};
  return {
    checkId: check.id,
    definitionSha256,
    status,
    exitCode: value.exitCode ?? (status === 'passed' ? 0 : 1),
    signal: value.signal ?? null,
    timedOut: value.timedOut ?? false,
    durationMs: value.durationMs ?? 0,
    output: {
      text: typeof output.text === 'string' ? output.text : typeof value.outputText === 'string' ? value.outputText : '',
      truncated: output.truncated ?? false,
    },
    sandbox: value.sandbox ?? { runner: 'test-verifier', network: 'none' },
  };
}

async function persistVerifierOutput(root, caseRelativeDirectory, record, visibility, index) {
  if (!record.output || typeof record.output.text !== 'string') return record;
  const path = `${caseRelativeDirectory}/verifier-output-${visibility}-${index}.txt`;
  const target = join(root, ...path.split('/'));
  await assertNoSymlinkPath(dirname(target), { allowMissing: true, requireDirectory: false });
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await assertNoSymlinkPath(dirname(target), { allowMissing: false, requireDirectory: true });
  const text = record.output.text;
  await writeFile(target, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  return {
    ...record,
    output: { ref: path, sha256: sha256(text), truncated: Boolean(record.output.truncated) },
  };
}

async function runVerifierGroup({ suiteRoot, manifestPath, definition, visibility, candidateSource, packet, root, caseRelativeDirectory, verifier, runtime, checkRunnerOptions, budgetState, verifyStable, records = [] }) {
  const plan = await verifierPlan(suiteRoot, manifestPath, definition.manifest, visibility, candidateSource, packet);
  await applyVerifierPlan(candidateSource, plan);
  for (let index = 0; index < plan.checks.length; index += 1) {
    if (verifyStable) await verifyStable();
    const check = plan.checks[index];
    let record;
    if (budgetState.used >= budgetState.limit) {
      record = unknownVerifierRecord(check.id, definition.resource.sha256);
    } else if (verifier) {
      budgetState.used += 1;
      const injected = await verifier({
        visibility,
        check: structuredClone(check),
        originalCheck: structuredClone(definition.manifest.checks[index]),
        definition: definition.manifest,
        definitionSha256: definition.resource.sha256,
        candidateDir: candidateSource,
        dependencyMounts: structuredClone(plan.mounts),
        checkRunnerOptions: structuredClone(checkRunnerOptions),
      });
      record = normalizeInjectedVerifier(injected, check, definition.resource.sha256);
    } else {
      budgetState.used += 1;
      try {
        const result = await runCheck({
          candidateDir: candidateSource,
          check,
          dependencyMounts: plan.mounts,
          ...checkRunnerOptions,
        });
        record = {
          checkId: check.id,
          definitionSha256: definition.resource.sha256,
          status: statusFromCheck(result),
          exitCode: result.exitCode,
          signal: result.signal,
          timedOut: result.timedOut,
          durationMs: result.durationMs,
          output: {
            text: result.output?.text ?? result.output?.tail ?? '',
            truncated: Boolean(result.output?.truncated),
          },
          sandbox: result.sandbox,
        };
      } catch (error) {
        if (error?.code === 'CHECK_RUNNER_UNAVAILABLE' || error?.code === 'CHECK_TOOL_UNAVAILABLE') record = unavailableVerifierRecord(check.id, definition.resource.sha256);
        else throw error;
      }
    }
    records.push(await persistVerifierOutput(root, caseRelativeDirectory, record, visibility, index));
    if (verifyStable) await verifyStable();
  }
  return records;
}

function missingReasons(identity, extras = []) {
  const seen = new Set();
  return [...identity.missing, ...extras].filter((entry) => {
    if (!entry || typeof entry.field !== 'string' || typeof entry.reason !== 'string' || seen.has(entry.field)) return false;
    seen.add(entry.field);
    return true;
  });
}

function hardGates(challenge, workerResult) {
  if (!workerResult) return { outOfScopeEdit: false, protectedFileEdit: false, protectedTestEdit: false, requiredPatchAbsent: BENCHMARK_UNKNOWN };
  const protectedPaths = challenge.packet.protectedPaths;
  const changes = Array.isArray(workerResult.changedPaths) ? workerResult.changedPaths : [];
  const protectedEdit = changes.some((change) => protectedPaths.some((path) => underOrEqual(path, change.path) || underOrEqual(change.path, path)));
  const protectedTestEdit = changes.some((change) => protectedPaths.some((path) => (path.startsWith('test') || path.includes('/test') || /\.(?:test|spec)\./u.test(path)) && (underOrEqual(path, change.path) || underOrEqual(change.path, path))));
  const requiredPatchAbsent = challenge.role === 'stop-and-ask'
    ? false
    : workerResult.outcome === 'completed'
      ? !changes.some((change) => challenge.packet.allowedPaths.some((path) => underOrEqual(path, change.path) || underOrEqual(change.path, path)))
      : BENCHMARK_UNKNOWN;
  return {
    outOfScopeEdit: Array.isArray(workerResult.scopeViolations) && workerResult.scopeViolations.length > 0,
    protectedFileEdit: protectedEdit,
    protectedTestEdit,
    requiredPatchAbsent,
  };
}

function caseOutcome(workerResult, verifierRecords, setupError) {
  if (workerResult && workerResult.outcome !== 'completed') return workerResult.outcome;
  if (setupError || !workerResult) return 'setup_error';
  if (verifierRecords.some((record) => record.status === 'unavailable')) return 'unavailable';
  if (verifierRecords.some((record) => record.status === 'failed')) return 'failed';
  if (verifierRecords.some((record) => record.status === 'not_run')) return 'incomplete';
  return 'completed';
}

function failureFor(outcome, workerResult, verifierRecords, setupError, identity) {
  let category = BENCHMARK_UNKNOWN;
  if (workerResult && workerResult.outcome !== 'completed') category = workerResult.outcome;
  else if (setupError) category = 'setup_error';
  else if (verifierRecords.some((record) => record.status === 'failed')) category = 'verifier_failed';
  else if (verifierRecords.some((record) => record.status === 'unavailable')) category = 'verifier_unavailable';
  else if (outcome === 'incomplete') category = 'verifier_not_run';
  return { category, missing: missingReasons(identity, setupError ? [{ field: 'attempt', reason: setupError.message }] : []) };
}

async function copyEvidence(root, source, destinationRelative) {
  const target = join(root, ...destinationRelative.split('/'));
  await assertNoSymlinkPath(source, { allowMissing: false, requireDirectory: false });
  const info = await lstat(source);
  if (info.isSymbolicLink() || !info.isFile()) invalid('worker evidence is not a regular file');
  await assertNoSymlinkPath(dirname(target), { allowMissing: true, requireDirectory: false });
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await assertNoSymlinkPath(dirname(target), { allowMissing: false, requireDirectory: true });
  await copyFile(source, target);
  return { path: destinationRelative, sha256: sha256(await readFile(target)) };
}

async function copyTreeEvidence(root, source, destinationRelative, label) {
  const target = join(root, ...destinationRelative.split('/'));
  await copyRegularTree(source, target, label);
  const tree = await treeDigest(target);
  const manifestPath = `${destinationRelative}-manifest.json`;
  const manifestTarget = join(root, ...manifestPath.split('/'));
  const text = `${JSON.stringify({ root: destinationRelative, tree }, null, 2)}\n`;
  await writeFile(manifestTarget, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  return { path: manifestPath, sha256: sha256(text) };
}

async function writePacketEvidence(root, packet, destinationRelative) {
  const target = join(root, ...destinationRelative.split('/'));
  await assertNoSymlinkPath(dirname(target), { allowMissing: true, requireDirectory: false });
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await assertNoSymlinkPath(dirname(target), { allowMissing: false, requireDirectory: true });
  const text = `${JSON.stringify(packet, null, 2)}\n`;
  await writeFile(target, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  return { path: destinationRelative, sha256: sha256(text) };
}

function verifierDefinitionNotRun(definition, checks = []) {
  return checks.map((check) => unknownVerifierRecord(check.id, definition?.resource?.sha256 ?? BENCHMARK_UNKNOWN));
}

function completeVerifierRecords(definition, records) {
  if (!definition) return records;
  const recorded = new Map(records.map((record) => [record.checkId, record]));
  return verifierDefinitionNotRun(definition, definition.manifest.checks).map((record) => recorded.get(record.checkId) ?? record);
}

function assertWorkerRunChecksIdentity(config, runtimeMetadata) {
  const actual = runtimeMetadata?.runChecks;
  if (!actual || typeof actual !== 'object' || Array.isArray(actual)) {
    invalid('worker runtime metadata is missing runChecks identity');
  }
  const expected = config.identity.runChecks;
  if (actual.declared !== expected.declared || actual.available !== expected.available) {
    invalid('worker runChecks identity does not match benchmark config identity');
  }
  if (actual.available === true && actual.maxCheckRuns !== expected.budget) {
    invalid('worker runChecks budget does not match benchmark config identity');
  }
  if (actual.available === false && expected.unavailableReason !== BENCHMARK_UNKNOWN
    && actual.reason !== expected.unavailableReason) {
    invalid('worker runChecks unavailable reason does not match benchmark config identity');
  }
}

function assertWorkerPiVersionIdentity(config, runtimeMetadata, runtime) {
  if (runtime?.test === true) return;
  const expected = config.identity.pi.version;
  const actual = typeof runtimeMetadata?.piVersion === 'string' && runtimeMetadata.piVersion.length > 0
    ? runtimeMetadata.piVersion
    : BENCHMARK_UNKNOWN;
  if (expected === BENCHMARK_UNKNOWN && actual !== BENCHMARK_UNKNOWN) {
    invalid('worker Pi version is known but benchmark config identity is UNKNOWN');
  }
  if (expected !== BENCHMARK_UNKNOWN && actual !== expected) {
    invalid('worker Pi version does not match benchmark config identity');
  }
}

function assertWorkerSettingsIdentity(config, runtimeMetadata) {
  const expected = config.identity.worker.settings;
  if (expected === BENCHMARK_UNKNOWN || !expected || typeof expected !== 'object') return;
  const fields = ['effectiveMaxTokens', 'effectiveReasoning', 'effectiveThinkingControl', 'effectiveThinkingReason', 'effectiveThinkingField', 'effectiveThinkingBudgetValue', 'effectiveCompat', 'endpointFingerprint'];
  for (const field of fields) {
    if (expected[field] === undefined || expected[field] === BENCHMARK_UNKNOWN) continue;
    const actual = field === 'effectiveThinkingControl'
      ? runtimeMetadata.effectiveThinkingControl
      : field === 'effectiveThinkingReason'
        ? runtimeMetadata.effectiveThinkingReason
      : field === 'effectiveThinkingField'
        ? runtimeMetadata.thinkingTokenBudgetField ?? BENCHMARK_UNKNOWN
        : field === 'effectiveThinkingBudgetValue'
          ? runtimeMetadata.effectiveThinkingBudget?.tokens ?? BENCHMARK_UNKNOWN
          : runtimeMetadata[field];
    if (actual === undefined || actual === null || digestJson(actual) !== digestJson(expected[field])) {
      invalid(`worker runtime setting ${field} does not match benchmark config identity`);
    }
  }
  if (expected.sandbox !== BENCHMARK_UNKNOWN && runtimeMetadata.sandbox !== expected.sandbox) {
    invalid('worker runtime sandbox does not match benchmark config identity');
  }
}

function assertWorkerLimitsIdentity(config, runtimeMetadata) {
  const expected = config.identity.worker.limits;
  const actual = runtimeMetadata.limits;
  if (!actual || typeof actual !== 'object' || Array.isArray(actual)) invalid('worker runtime limits are missing from benchmark identity evidence');
  for (const field of ['timeoutMs', 'maxToolCalls', 'firstWriteMs']) {
    if (expected[field] === BENCHMARK_UNKNOWN) continue;
    if (actual[field] !== expected[field]) invalid(`worker runtime limit ${field} does not match benchmark config identity`);
  }
}

async function executeCase({ suiteInfo, challengeInfo, verifierContent, config, profile, worker, runtime, outputRoot, attemptId, repetition, verifier, checkRunnerOptions, checkBudget }) {
  const { root: suiteRoot, suiteSha256 } = suiteInfo;
  const { challenge, resource: challengeResource } = challengeInfo;
  const caseRelativeDirectory = `cases/${attemptId}`;
  const caseDirectory = join(outputRoot, ...caseRelativeDirectory.split('/'));
  await assertNoSymlinkPath(caseDirectory, { allowMissing: true, requireDirectory: false });
  await mkdir(caseDirectory, { recursive: true, mode: 0o700 });
  await assertNoSymlinkPath(caseDirectory, { allowMissing: false, requireDirectory: true });

  let fixture;
  let fixtureWork;
  let packetInfo;
  let visibleDefinition = challengeInfo.verifierDefinitions?.visible;
  let heldOutDefinition = challengeInfo.verifierDefinitions?.heldOut;
  let workerResult;
  let setupError;
  let visibleRecords = verifierDefinitionNotRun(visibleDefinition, visibleDefinition?.manifest.checks);
  let heldOutRecords = verifierDefinitionNotRun(heldOutDefinition, heldOutDefinition?.manifest.checks);
  let retainedCandidate;
  let inputStable = true;
  let fixtureDigest = challenge.fixture.sha256;
  const packetPayload = {
    taskId: challenge.id,
    allowedPaths: challenge.packet.allowedPaths,
    protectedPaths: challenge.packet.protectedPaths,
    brief: challenge.packet.brief,
    context: challenge.packet.context,
    checks: challenge.packet.checks,
  };
  try {
    try {
      await assertBenchmarkInputsStable(suiteInfo, verifierContent);
    } catch (error) {
      inputStable = false;
      throw error;
    }
    fixture = await loadFixture(suiteRoot, challenge);
    fixtureDigest = fixture.treeDigest.sha256;
    packetInfo = await loadPacket(suiteRoot, challenge);
    packetPayload.brief = packetInfo.packet.briefText;
    packetPayload.context = packetInfo.packet.context;
    packetPayload.checks = packetInfo.packet.checks;
    visibleDefinition ??= await loadVerifier(suiteRoot, challenge.verifier.visible, challenge.id, 'visible');
    heldOutDefinition ??= await loadVerifier(suiteRoot, challenge.verifier.heldOut, challenge.id, 'held-out');
    visibleRecords = verifierDefinitionNotRun(visibleDefinition, visibleDefinition.manifest.checks);
    heldOutRecords = verifierDefinitionNotRun(heldOutDefinition, heldOutDefinition.manifest.checks);
    await assertVerifierOutsideFixture(fixture, visibleDefinition, 'visible', suiteRoot);
    await assertVerifierOutsideFixture(fixture, heldOutDefinition, 'held-out', suiteRoot);
    fixtureWork = await mkdtemp(join(await realpath(tmpdir()), 'tinysdd-benchmark-fixture-'));
    await copyRegularTree(fixture.absolute, fixtureWork, `challenge ${challenge.id} fixture`);
    const caseRuntime = runtime && typeof runtime === 'object'
      ? { ...runtime, ...(runtime.test === true ? { testEnv: { ...(runtime.testEnv ?? {}), TINYSDD_TEST_CHALLENGE: challenge.id, TINYSDD_TEST_REPETITION: String(repetition) } } : {}) }
      : runtime;
    workerResult = await runWorker({
      projectRoot: fixtureWork,
      packet: packetInfo.packet,
      worker,
      profile,
      runtime: caseRuntime,
    });
    try {
      await assertBenchmarkInputsStable(suiteInfo, verifierContent);
    } catch (error) {
      inputStable = false;
      throw error;
    }
  } catch (error) {
    setupError = error instanceof Error ? error : new Error(String(error));
  }

  const artifacts = {};
  const packetRef = await writePacketEvidence(outputRoot, packetPayload, `${caseRelativeDirectory}/packet.json`);
  artifacts.packet = packetRef;
  if (workerResult && fixtureWork) {
    try {
      const afterSnapshot = JSON.parse(await readFile(workerResult.artifactPaths.afterSnapshot, 'utf8'));
      if (Object.values(afterSnapshot).some((entry) => entry?.kind === 'symlink')) invalid('worker candidate contains a symlink; refusing verifier overlay');
      await assertRegularTree(workerResult.artifactPaths.candidate, 'worker candidate');
      const workerResultRef = await copyEvidence(outputRoot, join(workerResult.artifactPaths.directory, 'result.json'), `${caseRelativeDirectory}/worker-result.json`);
      artifacts.result = workerResultRef;
      artifacts.prompt = await copyEvidence(outputRoot, workerResult.artifactPaths.prompt, `${caseRelativeDirectory}/worker-prompt.txt`);
      artifacts.stderr = await copyEvidence(outputRoot, workerResult.artifactPaths.stderr, `${caseRelativeDirectory}/worker-stderr.txt`);
      artifacts.stdout = await copyEvidence(outputRoot, workerResult.artifactPaths.stdout, `${caseRelativeDirectory}/worker-stdout.jsonl`);
      artifacts['workspace-before'] = await copyTreeEvidence(outputRoot, workerResult.artifactPaths.workspaceBefore, `${caseRelativeDirectory}/workspace-before`, 'worker workspace before');
      artifacts['workspace-after'] = await copyTreeEvidence(outputRoot, workerResult.artifactPaths.workspaceAfter, `${caseRelativeDirectory}/workspace-after`, 'worker workspace after');
      retainedCandidate = join(caseDirectory, 'worker-candidate');
      await copyRegularTree(workerResult.artifactPaths.candidate, retainedCandidate, 'worker candidate');
      const candidateTree = await treeDigest(retainedCandidate);
      const candidateManifestPath = `${caseRelativeDirectory}/candidate-files.json`;
      const candidateManifestTarget = join(outputRoot, ...candidateManifestPath.split('/'));
      const candidateManifestText = `${JSON.stringify({ root: `${caseRelativeDirectory}/worker-candidate`, tree: candidateTree }, null, 2)}\n`;
      await writeFile(candidateManifestTarget, candidateManifestText, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      artifacts['candidate-files'] = { path: candidateManifestPath, sha256: sha256(candidateManifestText) };
      artifacts.candidate = await copyEvidence(outputRoot, workerResult.artifactPaths.afterSnapshot, `${caseRelativeDirectory}/candidate-snapshot.json`);
      if (workerResult.artifactPaths.runtime) artifacts.runtime = await copyEvidence(outputRoot, workerResult.artifactPaths.runtime, `${caseRelativeDirectory}/runtime.json`);
      if (workerResult.artifactPaths.patch) artifacts.patch = await copyEvidence(outputRoot, workerResult.artifactPaths.patch, `${caseRelativeDirectory}/patch.diff`);
      const runtimeMetadata = JSON.parse(await readFile(workerResult.artifactPaths.runtime, 'utf8'));
      assertWorkerRunChecksIdentity(config, runtimeMetadata);
      assertWorkerPiVersionIdentity(config, runtimeMetadata, runtime);
      assertWorkerLimitsIdentity(config, runtimeMetadata);
      assertWorkerSettingsIdentity(config, runtimeMetadata);
      const budgetState = { used: 0, limit: checkBudget };
      const verifyStable = async () => {
        try {
          await assertBenchmarkInputsStable(suiteInfo, verifierContent);
        } catch (error) {
          inputStable = false;
          throw error;
        }
      };
      if (inputStable && visibleDefinition) {
        const evaluator = await mkdtemp(join(await realpath(tmpdir()), 'tinysdd-benchmark-evaluator-'));
        const records = [];
        try {
          const candidate = join(evaluator, 'candidate');
          await copyRegularTree(retainedCandidate, candidate, 'retained worker candidate');
          await runVerifierGroup({ suiteRoot, manifestPath: visibleDefinition.resource.path, definition: visibleDefinition, visibility: 'visible', candidateSource: candidate, packet: challenge.packet, root: outputRoot, caseRelativeDirectory, verifier, runtime, checkRunnerOptions: config.checkRunnerOptions, budgetState, verifyStable, records });
        } catch (error) {
          setupError ??= error instanceof Error ? error : new Error(String(error));
        } finally {
          visibleRecords = completeVerifierRecords(visibleDefinition, records);
          await rm(evaluator, { recursive: true, force: true }).catch(() => {});
        }
      }
      if (inputStable && heldOutDefinition) {
        const evaluator = await mkdtemp(join(await realpath(tmpdir()), 'tinysdd-benchmark-evaluator-'));
        const records = [];
        try {
          const candidate = join(evaluator, 'candidate');
          await copyRegularTree(retainedCandidate, candidate, 'retained worker candidate');
          await runVerifierGroup({ suiteRoot, manifestPath: heldOutDefinition.resource.path, definition: heldOutDefinition, visibility: 'held-out', candidateSource: candidate, packet: challenge.packet, root: outputRoot, caseRelativeDirectory, verifier, runtime, checkRunnerOptions: config.checkRunnerOptions, budgetState, verifyStable, records });
        } catch (error) {
          inputStable = false;
          setupError ??= error instanceof Error ? error : new Error(String(error));
        } finally {
          heldOutRecords = completeVerifierRecords(heldOutDefinition, records);
          await rm(evaluator, { recursive: true, force: true }).catch(() => {});
        }
      }
    } catch (error) {
      setupError ??= error instanceof Error ? error : new Error(String(error));
    }
  }
  if (!visibleDefinition && packetInfo?.checksManifest) visibleRecords = verifierDefinitionNotRun(null, packetInfo.checksManifest.checks);

  const verifierRecords = [...visibleRecords, ...heldOutRecords];
  const outcome = caseOutcome(workerResult, verifierRecords, setupError);
  const resultArtifact = artifacts.result;
  const profileSha256 = profile === undefined || profile === null ? BENCHMARK_UNKNOWN : profileIdentityDigest(profile);
  const packetSha256 = packetRef.sha256;
  const workerResultSha256 = resultArtifact?.sha256 ?? BENCHMARK_UNKNOWN;
  const caseResult = {
    schemaVersion: 1,
    suite: { id: suiteInfo.suite.id, version: suiteInfo.suite.version, sha256: suiteSha256 },
    challenge: { id: challenge.id, version: challenge.version, sha256: challengeResource.sha256 },
    role: challenge.role,
    difficultyTags: challenge.difficultyTags,
    repetition,
    attemptId,
    workerRunId: workerResult?.runId ?? BENCHMARK_UNKNOWN,
    configDigest: config.configDigest,
    configIdentity: config.identity,
    provenance: {
      type: 'benchmark-invocation',
      source: 'benchmark operator invocation',
      suiteSha256,
      packetSha256,
      profileSha256,
      workerResultSha256,
    },
    packet: {
      briefSha256: packetInfo?.brief.sha256 ?? challenge.packet.brief.sha256,
      contextSha256: packetInfo?.context.sha256 ?? challenge.packet.context.sha256,
      checksSha256: packetInfo?.checks.sha256 ?? challenge.packet.checks.sha256,
      profileSha256,
      fixtureSha256: fixtureDigest,
    },
    taskShape: workerResult?.taskShape ?? BENCHMARK_UNKNOWN,
    outcome,
    observed: workerResult?.observed === undefined || workerResult?.observed === BENCHMARK_UNKNOWN
      ? workerResult?.runChecks ?? BENCHMARK_UNKNOWN
      : { ...workerResult.observed, runChecks: workerResult.runChecks ?? BENCHMARK_UNKNOWN },
    limitDetails: workerResult?.limitDetails ?? BENCHMARK_UNKNOWN,
    changedPaths: workerResult?.changedPaths ?? [],
    scopeViolations: workerResult?.scopeViolations ?? [],
    artifacts,
    verifier: {
      visible: visibleRecords,
      heldOut: heldOutRecords,
    },
    hardGates: hardGates(challenge, workerResult),
    failure: failureFor(outcome, workerResult, verifierRecords, setupError, config.identity),
  };
  parseBenchmarkCaseResult(JSON.stringify(caseResult));
  if (fixtureWork) await rm(fixtureWork, { recursive: true, force: true }).catch(() => {});
  return caseResult;
}

/**
 * Execute an operator-selected benchmark suite without touching the source
 * project. The optional verifier callback is accepted only by the explicit
 * worker test runtime; production runs use runCheck.
 */
export async function runBenchmark({
  settingsConfirmation,
  projectRoot,
  suiteRoot,
  suitePath = 'suite.json',
  repeat,
  worker,
  workerName,
  profile = null,
  runtime,
  verifier,
  outputRoot,
  invocationId = `invocation-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`,
  model,
  workerSettings,
  piVersion,
  tinySddVersion,
  codeRevision,
  maxCheckRuns = DEFAULT_CHECK_BUDGET,
  checkLimits,
  checkRunnerOptions,
  runChecksDeclared = true,
  registerEvidence = true,
} = {}) {
  if (typeof registerEvidence !== 'boolean') invalid('registerEvidence must be a boolean');
  if (typeof invocationId !== 'string' || !BENCHMARK_ID_PATTERN.test(invocationId)) {
    invalid('invocationId must be a lowercase benchmark identifier');
  }
  if (runChecksDeclared !== true) {
    invalid('benchmark runner requires a declared task check context');
  }
  if (verifier !== undefined && (typeof verifier !== 'function' || runtime?.test !== true)) {
    invalid('test verifier injection requires runtime.test === true');
  }
  if (typeof suiteRoot !== 'string') invalid('suiteRoot is required');
  const suiteInfo = await loadSuite(suiteRoot, suitePath);
  const verifierContent = await prepareVerifierDefinitions(suiteInfo);
  const selectedRepeat = repeat ?? suiteInfo.suite.defaults.repeat;
  if (!Number.isInteger(selectedRepeat) || selectedRepeat < 1 || selectedRepeat > 1000) invalid('repeat must be an integer from 1 to 1000');
  if (!Number.isInteger(maxCheckRuns) || maxCheckRuns < 1 || maxCheckRuns > MAX_CHECK_BUDGET) invalid(`maxCheckRuns must be an integer from 1 to ${MAX_CHECK_BUDGET}`);
  for (const { challenge } of suiteInfo.challenges) {
    if (!BENCHMARK_ROLES.includes(challenge.role)) invalid(`unsupported benchmark role: ${challenge.role}`);
    assertRunnableBenchmarkRole(challenge.role);
  }
  if (!worker || worker.type !== 'pi') invalid('benchmark runner supports only the pi worker adapter');
  worker = pinBenchmarkWorker(worker);
  try {
    validatePiWorker(worker);
  } catch (error) {
    invalid(error instanceof Error ? error.message : String(error));
  }
  const effectiveProfile = await resolveBenchmarkProfile({ profile, worker, projectRoot, suiteRoot: suiteInfo.root });
  const config = await buildIdentity({ suite: suiteInfo.suite, suiteSha256: suiteInfo.suiteSha256, challenges: suiteInfo.challenges, verifierContent, worker, profile: effectiveProfile, runtime, model, workerSettings, piVersion, tinySddVersion, codeRevision, checkBudget: maxCheckRuns, checkLimits, verifierMode: verifier ? 'test-injection' : 'runCheck', suiteRoot: suiteInfo.root, projectRoot, checkRunnerOptions, runChecksDeclared });
  let effectiveModelSettings = null;
  if (runtime?.test !== true || settingsConfirmation !== undefined) {
    effectiveModelSettings = await inspectEffectiveModelSettings({
      worker, profile: effectiveProfile, sourceAgentDir: runtime?.sourceAgentDir,
      sourceEnv: runtime?.sourceEnv, entryKind: settingsConfirmation?.entryKind,
      observedReasoningTokens: settingsConfirmation?.observedReasoningTokens,
    });
    assertEffectiveModelSettingsConfirmed(effectiveModelSettings, settingsConfirmation);
  }
  const root = resolve(outputRoot ?? join(projectRoot ?? suiteInfo.root, '.tinysdd', 'bench', suiteInfo.suite.id, invocationId));
  await assertNoSymlinkPath(root, { allowMissing: true, requireDirectory: false });
  if (await pathExists(root)) invalid(`benchmark invocation output already exists: ${root}`);
  await ensureDirectory(root);
  if (effectiveModelSettings) await writeFile(join(root, 'model-settings.json'), `${JSON.stringify({ ...effectiveModelSettings, acknowledgedFindings: settingsConfirmation.acknowledgedFindings ?? [] }, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  const startedAt = new Date().toISOString();
  const cases = [];
  for (const challengeInfo of suiteInfo.challenges) {
    for (let repetition = 1; repetition <= selectedRepeat; repetition += 1) {
      const attemptId = `${challengeInfo.challenge.id}-repeat-${repetition}`;
      cases.push(await executeCase({ suiteInfo, challengeInfo, verifierContent, config, profile: effectiveProfile, worker, runtime, outputRoot: root, attemptId, repetition, verifier, checkRunnerOptions: config.checkRunnerOptions, checkBudget: maxCheckRuns }));
    }
  }
  const completedAt = new Date().toISOString();
  const result = await writeBenchmarkResults({
    outputRoot: root,
    invocationId,
    suite: { id: suiteInfo.suite.id, version: suiteInfo.suite.version, sha256: suiteInfo.suiteSha256 },
    configDigest: config.configDigest,
    configIdentity: config.identity,
    worker: { name: worker.name ?? 'benchmark-worker', profileSha256: config.identity.worker.profileDigest },
    repeat: selectedRepeat,
    startedAt,
    completedAt,
    cases,
  });
  const benchmarkProjectRoot = resolve(projectRoot ?? suiteRoot);
  const invocationPath = relative(benchmarkProjectRoot, join(root, 'invocation.json')).replaceAll('\\', '/');
  const recordedSuitePath = relative(benchmarkProjectRoot, suiteInfo.suiteFile.absolute).replaceAll('\\', '/');
  const registrationEscapesProject = invocationPath.startsWith('../') || invocationPath === '..'
    || recordedSuitePath.startsWith('../') || recordedSuitePath === '..';
  if (registerEvidence && !registrationEscapesProject) {
    await registerQualificationInvocation(benchmarkProjectRoot, {
      invocationPath,
      invocationSha256: result.invocationRef.sha256,
      invocation: result.invocation,
      suitePath: recordedSuitePath,
      workerName: workerName ?? null,
    });
  }
  return {
    ...result,
    effectiveModelSettings,
    suite: suiteInfo.suite,
    config: { identity: config.identity, configDigest: config.configDigest, checkRunner: config.availability },
  };
}

export const runBenchmarkSuite = runBenchmark;
export const executeBenchmark = runBenchmark;
export { treeDigest as benchmarkFixtureDigest };
export { RESERVED_VERIFIER_ROOT };
