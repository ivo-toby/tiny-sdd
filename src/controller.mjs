import { createHash, randomBytes } from 'node:crypto';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { constants as fsConstants, existsSync } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, open, readFile, readdir, readlink, realpath, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import {
  assertExactKeys,
  assertInternalPath,
  assertPlainObject,
  atomicWriteFile,
  atomicWriteJson,
  canonicalProjectRoot,
  digestJson,
  digestProjectFile,
  ensureDirectory,
  normalizeProjectRelative,
  publicError,
  readJsonFile,
  readProjectFile,
  resolveProjectPath,
  sha256,
  snapshotProjectFiles,
  stableStringify,
  TinySDDError,
  tinyError,
  withExclusiveLock,
} from './fs-utils.mjs';
import {
  checkWorkerProfileLimits,
  defaultConfig,
  loadProfile,
  parseLimitOption,
  resolveConfig,
  validateConfigDocument,
  validateProfileReference,
} from './config.mjs';
import { isMeasuredProfile } from './model-registry.mjs';
import { continuationFor } from './outcomes.mjs';
import { isLaunchLauncher } from './launcher-process.mjs';
import { profilesForRoute } from './profile-catalog.mjs';
import { WORKER_TYPES } from './runners/types.mjs';
import { compileContext, contextSizeMetrics, parseContextManifest } from './context-compiler.mjs';
import { checksRunTypecheck, isTypecheckRelevantPath, parseChecksManifest } from './checks-manifest.mjs';
import {
  extractAcceptanceCriteria,
  extractEvidenceChecks,
  judgeEvidenceSufficiency,
} from './jev.mjs';
import {
  aggregateGateOutcome,
  appendDecisionRecords,
  buildDecisionRecord,
  computeBand,
  JUDGE_UNAVAILABLE_ACTION,
  SHADOW_POLICY_ACTION,
} from './semantic-policy.mjs';
import {
  appendFeatureEvent,
  createFeatureAcceptanceEvent,
  readFeatureEvents,
} from './feature-events.mjs';
import {
  FEATURE_INTEGRATION_TEST_ENV,
  featureIntegrationConfigFor,
  featureIntegrationFreshness,
  runFeatureIntegration,
} from './feature-integration.mjs';
import { withUsageLedgerLock } from './usage.mjs';
import { checkRunnerAvailable, runCheck } from './check-runner.mjs';
import { freezeCandidate, identifyDependencyMounts } from './check-channel.mjs';
import {
  TASK_VERIFICATION_SCHEMA_VERSION,
  TASK_VERIFICATION_SOURCE,
  VERIFICATION_DIRECTORY,
  VERIFICATION_FILE,
  VERIFY_TEST_ENV,
  checkOutcome,
  parseVerificationRecord,
  publicVerification,
  candidateStaleness,
  verificationStaleness,
} from './task-verification.mjs';
import { buildUsageReport } from './usage-report.mjs';
import { assessQualification } from './qualification-dispatch.mjs';
import { readQualificationRecord } from './qualification-store.mjs';
import {
  advancePhase as advancePhaseGate,
  phaseStatus as phaseStatusGate,
  recordResearchDecision,
} from './phase-gates.mjs';
import { DEFAULT_RUNTIME_SCOPE, classifyFileScopeChange, detectFilesystemAliases, isReviewEvidencePath, pathsOverlap, preparationPaths, observedPathError } from './file-scope.mjs';
import {
  assertSliceTestAcceptance,
  publishSliceTestOperatorRevision,
  prepareSliceTestOperatorRevision,
  sliceTestAcceptanceFreshness,
  withSliceTestApplyGate,
  testReviewBlocksWorker,
  withSliceTestWorkerGate,
} from './slice-test-review-workflow.mjs';

export { resolveConfig } from './config.mjs';

export const CONTROLLER_SCHEMA_VERSION = 1;
const TASK_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
const TASKS_PREFIX = '.tinysdd/tasks/';
const REVIEWS_PREFIX = '.tinysdd/reviews/';
const RUN_ID_PATTERN = /^worker-[0-9A-Za-z-]+$/;
const MAX_APPLY_LINEAGE = 32;
const MAX_RUN_SNAPSHOT_ENTRIES = 20_000;
const MAX_RUN_SNAPSHOT_BYTES = 512 * 1024 * 1024;
const APPLY_CHANGES = ['created', 'modified', 'deleted'];
const APPLY_STATUSES = ['written', 'already-applied'];
const SLICE_TEST_REVIEW_TEST_ENV = 'TINYSDD_SLICE_TEST_REVIEW_TEST';
const SLICE_TEST_REVIEW_CONTROLLER_SAVE_FAILURE_ENV = 'TINYSDD_SLICE_TEST_REVIEW_FAIL_CONTROLLER_SAVE';

function normalizeTaskBrief(value, field) {
  return normalizeProjectRelative(value, field, { tinysddArtifactPrefix: TASKS_PREFIX });
}

function normalizeReviewEvidence(value, field) {
  return normalizeProjectRelative(value, field, { tinysddArtifactPrefix: REVIEWS_PREFIX });
}

function normalizeTaskContext(value, field) {
  const path = normalizeProjectRelative(value, field, { tinysddArtifactPrefix: TASKS_PREFIX });
  if (!path.toLowerCase().endsWith('.json')) throw tinyError('INVALID_CONTEXT', 'context manifest must be a JSON file');
  return path;
}

function normalizeTaskChecks(value, field) {
  const path = normalizeProjectRelative(value, field, { tinysddArtifactPrefix: TASKS_PREFIX });
  if (!path.toLowerCase().endsWith('.json')) throw tinyError('INVALID_CHECKS', 'checks manifest must be a JSON file');
  return path;
}

function normalizeTaskPaths(value, label, { required = false } = {}) {
  if (value !== undefined && !Array.isArray(value) && typeof value !== 'string') {
    throw tinyError('INVALID_ARGUMENT', `${label} must be a string or array of strings`);
  }
  const values = Array.isArray(value) ? value : String(value ?? '').split(',').filter(Boolean);
  if (required && values.length === 0) throw tinyError('INVALID_ARGUMENT', `at least one --${label} path is required`);
  return [...new Set(values.map((path) => {
    if (typeof path !== 'string') throw tinyError('INVALID_ARGUMENT', `${label} paths must contain only strings`);
    return normalizeProjectRelative(path.trim(), `${label} path`);
  }))].sort();
}

function normalizePreparation(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) && typeof value !== 'string') throw tinyError('INVALID_ARGUMENT', 'preparation must be a string or array of paths');
  const values = Array.isArray(value) ? value : String(value).split(',').filter(Boolean);
  const seen = new Set();
  const result = values.map((entry) => {
    if (typeof entry === 'string') entry = { path: entry };
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || typeof entry.path !== 'string') throw tinyError('INVALID_ARGUMENT', 'preparation entries must contain a path');
    const path = normalizeProjectRelative(entry.path.trim(), 'preparation path');
    if (seen.has(path)) throw tinyError('INVALID_ARGUMENT', `preparation contains duplicate path: ${path}`);
    seen.add(path);
    if (entry.exists !== undefined && typeof entry.exists !== 'boolean') throw tinyError('INVALID_ARGUMENT', 'preparation.exists must be boolean');
    if (entry.bytes !== undefined && (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0)) throw tinyError('INVALID_ARGUMENT', 'preparation.bytes must be a nonnegative safe integer');
    if (entry.sha256 !== undefined && (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256))) throw tinyError('INVALID_ARGUMENT', 'preparation.sha256 must be a digest');
    return { path, ...(entry.exists === undefined ? {} : { exists: entry.exists }), ...(entry.bytes === undefined ? {} : { bytes: entry.bytes }), ...(entry.sha256 === undefined ? {} : { sha256: entry.sha256 }) };
  });
  return result.sort((left, right) => left.path.localeCompare(right.path));
}

function normalizeTaskShape(options) {
  const brief = normalizeTaskBrief(requireText(options.brief, 'brief'), 'brief');
  if (!brief.toLowerCase().endsWith('.md')) throw tinyError('INVALID_BRIEF', 'brief must be a Markdown file');
  const context = options.context === undefined ? undefined : normalizeTaskContext(requireText(options.context, 'context'), 'context');
  const checks = options.checks === undefined ? undefined : normalizeTaskChecks(requireText(options.checks, 'checks'), 'checks');
  const dependsOn = parseIds(options.dependsOn);
  const allow = normalizeTaskPaths(options.allow, 'allow', { required: true });
  const protect = normalizeTaskPaths(options.protect, 'protect');
  const preparation = normalizePreparation(options.preparation);
  assertProtectAllowDisjoint(allow, protect);
  const worker = normalizeTaskWorker(options.worker);
  const workerReason = options.workerReason === undefined ? undefined : requireText(options.workerReason, 'workerReason');
  if (workerReason !== undefined && worker === undefined) throw tinyError('INVALID_ARGUMENT', 'workerReason needs a worker');
  return {
    brief,
    ...(context === undefined ? {} : { context }),
    ...(checks === undefined ? {} : { checks }),
    dependsOn,
    allow,
    ...(protect.length > 0 ? { protect } : {}),
    ...(preparation === undefined || preparation.length === 0 ? {} : { preparation }),
    ...(worker === undefined ? {} : { worker }),
    ...(workerReason === undefined ? {} : { workerReason }),
  };
}

function normalizeTaskWorker(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/.test(value)) {
    throw tinyError('INVALID_ARGUMENT', 'worker must contain only lowercase letters, digits, hyphens, or underscores');
  }
  return value;
}

const TASK_SHAPE_FIELDS = ['brief', 'context', 'checks', 'allow', 'protect', 'preparation', 'dependsOn', 'worker', 'workerReason'];

function taskShape(task) {
  return structuredClone(Object.fromEntries(TASK_SHAPE_FIELDS.filter((field) => task[field] !== undefined).map((field) => [field, task[field]])));
}

function candidatePathsForTask(task) {
  return [...new Set([
    ...task.allow,
    ...(task.applied?.actualPaths ?? []),
    ...(task.review?.candidatePaths ?? []),
  ])].sort();
}

function assertProtectAllowDisjoint(allow, protect) {
  const paths = protect.filter((path) => allow.includes(path));
  if (paths.length > 0) throw tinyError('PROTECT_ALLOW_OVERLAP', `protected paths overlap allowed paths: ${paths.join(', ')}`, { paths });
}

async function validateTaskInputs(root, task, { refreshPreparation = false } = {}) {
  await readProjectFile(root, task.brief, taskBriefOptions());
  // Validate the manifest schema, source ranges and budget before recording it.
  const compiled = task.context === undefined ? null : await compileTaskContext(root, task.context);
  const checks = task.checks === undefined ? null : parseChecksManifest(await readProjectFile(root, task.checks, taskBriefOptions()));
  assertProtectAllowDisjoint(task.allow, task.protect ?? []);
  for (const [label, paths] of [['allowed', task.allow], ['protected', task.protect ?? []]]) {
    for (const path of paths) {
      const absolute = await assertInternalPath(root, path.split('/'), { allowMissing: true });
      try {
        const info = await lstat(absolute);
        if (!info.isFile()) throw tinyError('INVALID_FILE', `${label} path must be a regular file: ${path}`);
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
        if (label === 'protected') throw tinyError('PROTECT_MISSING', `protected file is missing: ${path}`);
      }
    }
  }
  const preparation = [];
  for (const entry of task.preparation ?? []) {
    const absolute = (await resolveProjectPath(root, entry.path, { allowMissing: true })).absolutePath;
    let info;
    try {
      info = await lstat(absolute);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    if (!info) {
      if (entry.exists === true) throw tinyError('PREPARATION_MISSING', `preparation file is missing: ${entry.path}`);
      preparation.push({ path: entry.path, exists: false });
      continue;
    }
    if (info.isSymbolicLink() || !info.isFile()) throw tinyError('INVALID_FILE', `preparation path must be a regular file: ${entry.path}`);
    const content = await readFile(absolute);
    const actual = { path: entry.path, exists: true, bytes: content.byteLength, sha256: sha256(content) };
    if (!refreshPreparation && (entry.exists === false || entry.sha256 !== undefined && entry.sha256 !== actual.sha256 || entry.bytes !== undefined && entry.bytes !== actual.bytes)) {
      throw tinyError('PREPARATION_STALE', `preparation identity changed: ${entry.path}`, { path: entry.path, expected: entry, actual });
    }
    preparation.push(actual);
  }
  return { compiled, preparation, checks };
}

// One read per bound preparation file. The digest and the acceptance
// classification both use these records, so they see the same bytes. A symlink
// or special file is kept as an `invalid` record: the digest refuses it, and the
// acceptance check reports it as a change that is never confirmable.
// `cache` is the per-pass cache of one inspection: every task of a change binds the same files,
// so each file is read once per pass, not once per task.
async function preparationFacts(root, preparation, cache) {
  const facts = [];
  for (const entry of preparation) {
    const key = cache === undefined ? undefined : `preparation:${entry.path}`;
    if (key !== undefined && cache.has(key)) {
      facts.push(cache.get(key));
      continue;
    }
    const fact = await preparationFact(root, entry);
    if (key !== undefined) cache.set(key, fact);
    facts.push(fact);
  }
  return facts;
}

async function preparationFact(root, entry) {
  const absolute = (await resolveProjectPath(root, entry.path, { allowMissing: true })).absolutePath;
  try {
    const info = await lstat(absolute);
    if (info.isSymbolicLink() || !info.isFile()) return { path: entry.path, invalid: true };
    const content = await readFile(absolute);
    return { path: entry.path, exists: true, bytes: content.byteLength, sha256: sha256(content) };
  } catch (caught) {
    if (caught?.code !== 'ENOENT') throw caught;
    return { path: entry.path, exists: false };
  }
}

function factRecord(fact) {
  return fact.exists ? { path: fact.path, exists: true, bytes: fact.bytes, sha256: fact.sha256 } : { path: fact.path, exists: false };
}

// null when nothing is bound; undefined when a bound file is not a regular file.
function preparationDigestOf(facts) {
  if (facts.length === 0) return null;
  if (facts.some((fact) => fact.invalid)) return undefined;
  return digestJson(facts.map(factRecord));
}

async function preparationFilesDigest(root, preparation) {
  if (!preparation || preparation.length === 0) return null;
  const facts = await preparationFacts(root, preparation);
  const invalid = facts.find((fact) => fact.invalid);
  if (invalid) throw tinyError('INVALID_FILE', `preparation path must be a regular file: ${invalid.path}`);
  return preparationDigestOf(facts);
}

// The snapshot protectedFilesDigest takes, built from facts already read. A
// substitution puts an approved record back for a file that changed in a way
// the acceptance allows, so the digest still compares every other file.
async function protectDigestOf(root, protect, facts, substitutions = new Map()) {
  const snapshot = [];
  for (const path of protect) {
    if (substitutions.has(path)) {
      snapshot.push(substitutions.get(path));
    } else if (facts.has(path)) {
      const fact = facts.get(path);
      if (fact.invalid) throw tinyError('INVALID_FILE', `${path} is not a regular file`);
      snapshot.push(factRecord(fact));
    } else {
      snapshot.push((await snapshotProjectFiles(root, [path]))[0]);
    }
  }
  const missing = snapshot.filter((item) => !item.exists).map((item) => item.path);
  if (missing.length > 0) throw tinyError('PROTECT_MISSING', `protected files are missing: ${missing.join(', ')}`, { paths: missing });
  return digestJson(snapshot);
}

async function protectedFilesDigest(root, protect) {
  if (!protect) return null;
  const snapshot = await snapshotProjectFiles(root, protect);
  const paths = snapshot.filter((item) => !item.exists).map((item) => item.path);
  if (paths.length > 0) throw tinyError('PROTECT_MISSING', `protected files are missing: ${paths.join(', ')}`, { paths });
  return digestJson(snapshot);
}

function taskBriefOptions() {
  return { tinysddArtifactPrefix: TASKS_PREFIX };
}

function reviewEvidenceOptions() {
  return { tinysddArtifactPrefix: REVIEWS_PREFIX };
}

async function compileTaskContext(projectRoot, path, options) {
  const text = await readProjectFile(projectRoot, path, taskBriefOptions());
  return compileContext(projectRoot, { path, text, sha256: sha256(text) }, options);
}

// The approval bound the context the worker started from, but an apply moves the
// files it writes to the candidate. Only those paths are displaced: while the
// apply is recorded they are read from the workspace-before of the lineage run the
// project matched (the root, or a revision dispatched from an applied run), which
// is what the project held there (the drift check requires it). Every other cited
// file, including allowed files the lineage never changed and already-applied
// paths, is read from the project, so the approval keeps binding its current text.
// A missing run artifact fails closed (stale).
function pinnedPaths(entries) {
  return new Set(entries.filter((entry) => entry.status === 'written').map((entry) => entry.path));
}

// `approvedSha256` lets a cited excerpt that moved within its file match the
// approval it was taken under; approval itself compiles without it, so it
// always binds the recorded lines.
function compilePinnedContext(root, task, rootRunId, pinned, approvedSha256) {
  if (pinned.size === 0) return compileTaskContext(root, task.context, { approvedSha256 });
  const readSource = async (path) => {
    if (!pinned.has(path)) return readProjectFile(root, path);
    const start = await readRunFile(root, rootRunId, 'workspace-before', path);
    if (start === null) throw tinyError('RUN_NOT_FOUND', `run ${rootRunId} no longer holds ${path}`, { runId: rootRunId });
    return start.bytes.toString('utf8');
  };
  return compileTaskContext(root, task.context, { readSource, approvedSha256 });
}

function compileApprovedContext(root, task, approvedSha256) {
  if (!task.applied) return compileTaskContext(root, task.context, { approvedSha256 });
  return compilePinnedContext(root, task, appliedStartRunId(task.applied), pinnedPaths(task.applied.files), approvedSha256);
}

function appliedStartRunId(applied) {
  return applied.startRunId ?? applied.rootRunId;
}

// Provisional advisory thresholds from one observed failure (talon
// broker-contract: 8 files, 43 KB context, 64 tests, zero worker writes).
// They warn; they never block registration or approval.
export const TASK_SIZE_THRESHOLDS = Object.freeze({ allowedFiles: 3, compiledContextBytes: 40 * 1024, citedTestLines: 300 });
// Provisional and uncalibrated; tune on the talon reruns.
export const BEHAVIOR_SPLIT_THRESHOLDS = Object.freeze({ citedOrderingAssertions: 8 });
function taskSizing(allow, compiled, checks) {
  const metrics = { allowedFiles: allow.length, ...contextSizeMetrics(compiled) };
  const warnings = Object.entries(TASK_SIZE_THRESHOLDS)
    .filter(([key, limit]) => metrics[key] > limit)
    .map(([key, limit]) => `${key} ${metrics[key]} exceeds the advisory limit ${limit}; consider splitting the task`);
  const reasons = [];
  if (metrics.citedFakeTimers > 0 && (metrics.citedDeferredPromises > 0 || metrics.citedConcurrencyMarkers > 0)) {
    reasons.push('fake timers with deferred promises or concurrency markers');
  }
  if (metrics.citedOrderingAssertions >= BEHAVIOR_SPLIT_THRESHOLDS.citedOrderingAssertions) {
    reasons.push(`citedOrderingAssertions ${metrics.citedOrderingAssertions} meets the advisory limit ${BEHAVIOR_SPLIT_THRESHOLDS.citedOrderingAssertions}`);
  }
  const recommended = reasons.length > 0;
  if (recommended) warnings.push(`behavior split recommended (${reasons.join('; ')}): separate the sequential core from the async edge, each with its own test file; fewer files alone will not help`);
  // Only warn when a checks file is declared: a task with no checks has a
  // separate gap (no verification at all), not a missing typecheck.
  if (checks && allow.some(isTypecheckRelevantPath) && !checksRunTypecheck(checks.checks)) {
    warnings.push('TypeScript/Vue/Svelte files in allow but no declared check runs a typecheck; add one (e.g. tsc --noEmit), or mark a wrapper check that runs it with "covers": ["typecheck"], because test runners strip types');
  }
  return { ...metrics, behaviorSplit: { recommended, reasons }, thresholds: { ...TASK_SIZE_THRESHOLDS, ...BEHAVIOR_SPLIT_THRESHOLDS }, warnings };
}

async function citedPaths(root, task) {
  if (!task.context) return [];
  try {
    return parseContextManifest(await readProjectFile(root, task.context, taskBriefOptions())).resources.map((resource) => resource.path);
  } catch {
    return [];
  }
}

// Advisory planning check: an edit to cited lines by another task of the same
// feature makes the citing task stale (a pure line shift does not).
async function citedFileWarnings(root, state, task) {
  const warnings = [];
  const cited = new Set(await citedPaths(root, task));
  for (const other of Object.values(state.tasks)) {
    if (other.id === task.id || other.closure || (other.feature ?? null) !== (task.feature ?? null)) continue;
    for (const path of other.allow.filter((item) => cited.has(item))) {
      warnings.push(`task ${task.id} cites ${path}, which task ${other.id} may modify; an edit to the cited lines makes ${task.id} stale`);
    }
    const otherCited = new Set(await citedPaths(root, other));
    for (const path of task.allow.filter((item) => otherCited.has(item))) {
      warnings.push(`task ${other.id} cites ${path}, which task ${task.id} may modify; an edit to the cited lines makes ${other.id} stale`);
    }
  }
  return warnings;
}

function nowIso() {
  return new Date().toISOString();
}

function requireText(value, label) {
  if (typeof value !== 'string' || value.trim().length === 0) throw tinyError('INVALID_ARGUMENT', `${label} must be nonempty`);
  return value;
}

function validateTaskId(value) {
  requireText(value, 'task id');
  if (!TASK_ID_PATTERN.test(value)) throw tinyError('INVALID_TASK_ID', 'task id must use lowercase letters, digits, hyphens, or underscores');
  return value;
}

function validateFeature(value) {
  if (typeof value !== 'string' || value.trim().length === 0 || !TASK_ID_PATTERN.test(value)) {
    throw tinyError('INVALID_FEATURE', 'feature must use lowercase letters, digits, hyphens, or underscores');
  }
  return value;
}

function parseIds(value, label = 'depends-on') {
  if (value === undefined || value === '') return [];
  if (!Array.isArray(value) && typeof value !== 'string') throw tinyError('INVALID_ARGUMENT', `${label} must be a string or array of strings`);
  const values = Array.isArray(value) ? value : String(value).split(',');
  const result = [];
  for (const item of values) {
    if (typeof item !== 'string') throw tinyError('INVALID_ARGUMENT', `${label} must contain only strings`);
    const id = validateTaskId(item.trim());
    if (!result.includes(id)) result.push(id);
  }
  return result;
}

async function layout(projectRoot, { create = false } = {}) {
  const root = await canonicalProjectRoot(projectRoot);
  const tinysdd = await assertInternalPath(root, ['.tinysdd'], { allowMissing: true });
  const runs = join(tinysdd, 'runs');
  if (create) {
    await ensureDirectory(tinysdd);
    await ensureDirectory(runs);
  } else {
    let tinysddExists = false;
    try {
      const info = await lstat(tinysdd);
      tinysddExists = true;
      if (info.isSymbolicLink()) throw tinyError('SYMLINK_PATH', 'refusing symlinked .tinysdd directory');
      if (!info.isDirectory()) throw tinyError('INVALID_INTERNAL_PATH', '.tinysdd must be a directory');
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    if (tinysddExists) await assertInternalPath(root, ['.tinysdd', 'runs'], { allowMissing: true });
  }
  return {
    projectRoot: root,
    tinysdd,
    runs,
    state: join(runs, 'controller.json'),
    lock: join(runs, 'controller.lock'),
    config: join(tinysdd, 'config.json'),
    localConfig: join(tinysdd, 'config.local.json'),
    gitignore: join(tinysdd, '.gitignore'),
  };
}

function emptyState() {
  return { schemaVersion: CONTROLLER_SCHEMA_VERSION, tasks: {}, updatedAt: nowIso() };
}

const CLOSURE_KINDS = ['closed', 'superseded'];
// Statuses with nothing left to do, so `next` skips them.
const SETTLED_STATUSES = ['accepted', ...CLOSURE_KINDS];

function validateClosure(id, closure) {
  const label = `task ${id} closure`;
  assertPlainObject(closure, 'STATE_MALFORMED', label);
  if (!CLOSURE_KINDS.includes(closure.kind)) throw tinyError('STATE_MALFORMED', `${label} kind must be closed or superseded`);
  for (const field of ['by', 'reason', 'closedAt']) {
    if (typeof closure[field] !== 'string' || closure[field].trim().length === 0) throw tinyError('STATE_MALFORMED', `${label} ${field} must be a nonempty string`);
  }
  if (closure.kind === 'closed') {
    if (closure.supersededBy !== undefined) throw tinyError('STATE_MALFORMED', `${label} supersededBy is only valid for a superseded task`);
    return;
  }
  if (!Array.isArray(closure.supersededBy) || closure.supersededBy.length === 0) throw tinyError('STATE_MALFORMED', `${label} supersededBy must be a nonempty array`);
  try {
    for (const successor of closure.supersededBy) validateTaskId(successor);
  } catch {
    throw tinyError('STATE_MALFORMED', `${label} supersededBy contains an invalid task id`);
  }
}

function validateApplied(id, applied) {
  const label = `task ${id} applied`;
  assertPlainObject(applied, 'STATE_MALFORMED', label);
  for (const field of ['runId', 'rootRunId']) {
    if (typeof applied[field] !== 'string' || !RUN_ID_PATTERN.test(applied[field])) throw tinyError('STATE_MALFORMED', `${label} ${field} must be a worker run id`);
  }
  if (applied.startRunId !== undefined && (typeof applied.startRunId !== 'string' || !RUN_ID_PATTERN.test(applied.startRunId))) {
    throw tinyError('STATE_MALFORMED', `${label} startRunId must be a worker run id`);
  }
  for (const field of ['by', 'appliedAt']) {
    if (typeof applied[field] !== 'string' || applied[field].trim().length === 0) throw tinyError('STATE_MALFORMED', `${label} ${field} must be a nonempty string`);
  }
  if (applied.allowedDigest !== undefined && (typeof applied.allowedDigest !== 'string' || !/^[0-9a-f]{64}$/.test(applied.allowedDigest))) {
    throw tinyError('STATE_MALFORMED', `${label} allowedDigest must be a digest`);
  }
  if (applied.actualDigest !== undefined && (typeof applied.actualDigest !== 'string' || !/^[0-9a-f]{64}$/.test(applied.actualDigest))) {
    throw tinyError('STATE_MALFORMED', `${label} actualDigest must be a digest`);
  }
  if (applied.actualPaths !== undefined && (!Array.isArray(applied.actualPaths) || applied.actualPaths.some((path) => typeof path !== 'string'))) {
    throw tinyError('STATE_MALFORMED', `${label} actualPaths must be an array of paths`);
  }
  if (applied.actualPaths !== undefined) {
    const normalized = applied.actualPaths.map((path) => normalizeProjectRelative(path, `${label} actual path`));
    if (normalized.some((path, index) => path !== applied.actualPaths[index]) || new Set(normalized).size !== normalized.length) throw tinyError('STATE_MALFORMED', `${label} actualPaths must be canonical and unique`);
  }
  if (applied.excluded !== undefined) {
    let canonical = Array.isArray(applied.excluded) && applied.excluded.every((path) => typeof path === 'string');
    try {
      canonical &&= applied.excluded.every((path) => normalizeProjectRelative(path, `${label} excluded path`) === path) && new Set(applied.excluded).size === applied.excluded.length;
    } catch {
      canonical = false;
    }
    if (!canonical) throw tinyError('STATE_MALFORMED', `${label} excluded must be an array of canonical unique paths`);
  }
  if (!Array.isArray(applied.files)) throw tinyError('STATE_MALFORMED', `${label} files must be an array`);
  for (const file of applied.files) {
    assertPlainObject(file, 'STATE_MALFORMED', `${label} file`);
    try {
      normalizeProjectRelative(file.path, `${label} file path`);
    } catch {
      throw tinyError('STATE_MALFORMED', `${label} file path is invalid`);
    }
    if (!APPLY_CHANGES.includes(file.change)) throw tinyError('STATE_MALFORMED', `${label} file change must be created, modified or deleted`);
    if (!APPLY_STATUSES.includes(file.status)) throw tinyError('STATE_MALFORMED', `${label} file status must be written or already-applied`);
    const digestOk = file.change === 'deleted' ? file.sha256 === null : typeof file.sha256 === 'string' && /^[0-9a-f]{64}$/.test(file.sha256);
    if (!digestOk) throw tinyError('STATE_MALFORMED', `${label} file sha256 must be a digest, or null for a deletion`);
  }
}

function closureLabel(task) {
  return task.closure.kind === 'superseded' ? `superseded by ${task.closure.supersededBy.join(', ')}` : 'closed';
}

function publicClosure(closure) {
  const { kind, by, reason, closedAt, supersededBy } = closure;
  return { kind, by, reason, closedAt, ...(supersededBy ? { supersededBy: [...supersededBy] } : {}) };
}

// A retired task takes no further approval, review or dispatch.
function assertOpen(task) {
  if (task.closure) throw tinyError('TASK_CLOSED', `task ${task.id} is ${closureLabel(task)}`, publicClosure(task.closure));
}

function validateTaskShape(id, task) {
  assertPlainObject(task, 'STATE_MALFORMED', `task ${id} shape`);
  if (typeof task.brief !== 'string' || !Array.isArray(task.dependsOn) || !Array.isArray(task.allow) || (task.context !== undefined && typeof task.context !== 'string') || (task.checks !== undefined && typeof task.checks !== 'string')) {
    throw tinyError('STATE_MALFORMED', `task ${id} has invalid shape fields`);
  }
  if (task.feature !== undefined) {
    try {
      validateFeature(task.feature);
    } catch {
      throw tinyError('STATE_MALFORMED', `task ${id} has an invalid feature`);
    }
  }
  try {
    if (task.protect !== undefined && (!Array.isArray(task.protect) || task.protect.length === 0)) throw new Error('protect must be nonempty');
    normalizeTaskShape(task);
    for (const dependency of task.dependsOn) validateTaskId(dependency);
    for (const path of [...task.allow, ...(task.protect ?? [])]) normalizeProjectRelative(path, `task ${id} path`);
    if (task.preparation !== undefined) {
      if (!Array.isArray(task.preparation)) throw new Error('preparation must be an array');
      for (const entry of task.preparation) {
        if (!entry || typeof entry !== 'object' || typeof entry.path !== 'string') throw new Error('preparation entry must contain a path');
        normalizeProjectRelative(entry.path, `task ${id} preparation path`);
        if (entry.exists !== undefined && typeof entry.exists !== 'boolean') throw new Error('preparation exists must be boolean');
        if (entry.bytes !== undefined && (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0)) throw new Error('preparation bytes must be nonnegative');
        if (entry.sha256 !== undefined && (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256))) throw new Error('preparation sha256 must be a digest');
      }
    }
    if (task.review?.candidatePaths !== undefined) {
      if (!Array.isArray(task.review.candidatePaths) || task.review.candidatePaths.some((path) => typeof path !== 'string')) throw new Error('review candidatePaths must be an array');
      const normalized = task.review.candidatePaths.map((path) => {
        const clean = normalizeProjectRelative(path, `task ${id} candidate path`);
        if (clean !== path) throw new Error('review candidate path is not canonical');
        return clean;
      });
      if (new Set(normalized).size !== normalized.length) throw new Error('review candidatePaths must be unique');
    }
    if (task.review?.sliceTestReview !== undefined) {
      const proof = task.review.sliceTestReview;
      if (!proof || typeof proof !== 'object' || Object.keys(proof).sort().join(',') !== 'eventId,inputDigest,policyDigest'
        || typeof proof.eventId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/u.test(proof.eventId)
        || !/^[0-9a-f]{64}$/u.test(proof.inputDigest) || !/^[0-9a-f]{64}$/u.test(proof.policyDigest)) throw new Error('review slice-test binding is malformed');
    }
    for (const field of ['candidateDigest', 'allowedDigest']) {
      if (task.review?.[field] !== undefined && (typeof task.review[field] !== 'string' || !/^[0-9a-f]{64}$/.test(task.review[field]))) throw new Error(`review ${field} must be a digest`);
    }
  } catch {
    throw tinyError('STATE_MALFORMED', `task ${id} contains an invalid path or dependency`);
  }
}

// The operator's confirmation of changed shared documents. It records the exact
// bytes confirmed, so a later edit is not covered by it.
function validateDocumentConfirmation(id, review) {
  const label = `task ${id} review documentConfirmation`;
  const confirmation = review.documentConfirmation;
  assertPlainObject(confirmation, 'STATE_MALFORMED', label);
  if (review.verdict !== 'accepted') throw tinyError('STATE_MALFORMED', `${label} is only valid for an accepted review`);
  if (typeof confirmation.by !== 'string' || confirmation.by.trim() === '' || typeof confirmation.confirmedAt !== 'string') {
    throw tinyError('STATE_MALFORMED', `${label} needs by and confirmedAt`);
  }
  assertPlainObject(confirmation.documents, 'STATE_MALFORMED', `${label} documents`);
  const entries = Object.entries(confirmation.documents);
  if (entries.length === 0) throw tinyError('STATE_MALFORMED', `${label} documents must not be empty`);
  for (const [path, record] of entries) {
    try {
      if (normalizeProjectRelative(path, `task ${id} confirmed path`) !== path) throw new Error('not canonical');
    } catch {
      throw tinyError('STATE_MALFORMED', `${label} has an invalid path`);
    }
    if (!record || typeof record !== 'object' || record.path !== path || record.exists !== true
      || !Number.isSafeInteger(record.bytes) || record.bytes < 0 || typeof record.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(record.sha256)) {
      throw tinyError('STATE_MALFORMED', `${label} entry for ${path} must record an existing file`);
    }
  }
}

// An accepted prerequisite whose candidate files a dependent's apply rewrote.
// candidateDigest is the prerequisite's candidate snapshot right after that apply.
function validateExtendedBy(id, extendedBy) {
  const label = `task ${id} review extendedBy`;
  if (!Array.isArray(extendedBy) || extendedBy.length === 0) throw tinyError('STATE_MALFORMED', `${label} must be a nonempty array`);
  for (const entry of extendedBy) {
    assertPlainObject(entry, 'STATE_MALFORMED', `${label} entry`);
    try {
      validateTaskId(entry.taskId);
    } catch {
      throw tinyError('STATE_MALFORMED', `${label} taskId is invalid`);
    }
    if (typeof entry.runId !== 'string' || !RUN_ID_PATTERN.test(entry.runId)) throw tinyError('STATE_MALFORMED', `${label} runId must be a worker run id`);
    if (typeof entry.extendedAt !== 'string' || entry.extendedAt.trim().length === 0) throw tinyError('STATE_MALFORMED', `${label} extendedAt must be a nonempty string`);
    if (typeof entry.candidateDigest !== 'string' || !/^[0-9a-f]{64}$/.test(entry.candidateDigest)) throw tinyError('STATE_MALFORMED', `${label} candidateDigest must be a digest`);
    let canonical = Array.isArray(entry.paths) && entry.paths.length > 0 && entry.paths.every((path) => typeof path === 'string');
    try {
      canonical &&= entry.paths.every((path) => normalizeProjectRelative(path, `${label} path`) === path) && new Set(entry.paths).size === entry.paths.length;
    } catch {
      canonical = false;
    }
    if (!canonical) throw tinyError('STATE_MALFORMED', `${label} paths must be a nonempty array of canonical unique paths`);
  }
}

function validateRevisions(id, revisions) {
  if (!Array.isArray(revisions)) throw tinyError('STATE_MALFORMED', `task ${id} revisions must be an array`);
  for (const revision of revisions) {
    assertPlainObject(revision, 'STATE_MALFORMED', `task ${id} revision`);
    for (const field of ['revisedAt', 'by', 'reason']) {
      if (typeof revision[field] !== 'string' || revision[field].trim().length === 0) throw tinyError('STATE_MALFORMED', `task ${id} revision ${field} must be a nonempty string`);
    }
    validateTaskShape(id, revision.previous);
    if (revision.previous.applied !== undefined) validateApplied(id, revision.previous.applied);
  }
}

// Optional `changeApprovals`: operator decisions on change documents, written
// only by `change approve` / `change skip` (see src/change-stages.mjs).
const CHANGE_APPROVAL_DOCS = ['brief', 'design', 'slices'];
const CHANGE_APPROVAL_KEYS = {
  approved: ['kind', 'digest', 'by', 'approvedAt'],
  skipped: ['kind', 'by', 'reason', 'skippedAt'],
};

function validateChangeApprovals(value) {
  assertPlainObject(value, 'STATE_MALFORMED', 'controller state changeApprovals');
  for (const [changeId, docs] of Object.entries(value)) {
    if (!TASK_ID_PATTERN.test(changeId)) throw tinyError('STATE_MALFORMED', `changeApprovals id is invalid: ${changeId}`);
    assertPlainObject(docs, 'STATE_MALFORMED', `changeApprovals ${changeId}`);
    for (const [doc, record] of Object.entries(docs)) {
      const label = `changeApprovals ${changeId}.${doc}`;
      if (!CHANGE_APPROVAL_DOCS.includes(doc)) throw tinyError('STATE_MALFORMED', `${label} is not a change document`);
      assertPlainObject(record, 'STATE_MALFORMED', label);
      const keys = CHANGE_APPROVAL_KEYS[record.kind];
      if (keys === undefined) throw tinyError('STATE_MALFORMED', `${label} kind must be approved or skipped`);
      assertExactKeys(record, keys, 'STATE_MALFORMED', label);
      for (const key of keys) {
        if (typeof record[key] !== 'string' || record[key].length === 0) throw tinyError('STATE_MALFORMED', `${label}.${key} must be nonempty text`);
      }
      if (record.kind === 'approved' && !/^[a-f0-9]{64}$/u.test(record.digest)) throw tinyError('STATE_MALFORMED', `${label}.digest must be a SHA-256 digest`);
    }
  }
}

function validateState(value) {
  assertPlainObject(value, 'STATE_MALFORMED', 'controller state');
  if (value.schemaVersion !== CONTROLLER_SCHEMA_VERSION) throw tinyError('STATE_MALFORMED', `controller state schemaVersion must be ${CONTROLLER_SCHEMA_VERSION}`);
  if (value.changeApprovals !== undefined) validateChangeApprovals(value.changeApprovals);
  if (value.tasks === null || typeof value.tasks !== 'object' || Array.isArray(value.tasks)) {
    throw tinyError('STATE_MALFORMED', 'controller state tasks must be an object');
  }
  for (const [id, task] of Object.entries(value.tasks)) {
    try {
      validateTaskId(id);
    } catch {
      throw tinyError('STATE_MALFORMED', `task id is invalid: ${id}`);
    }
    assertPlainObject(task, 'STATE_MALFORMED', `task ${id}`);
    if (task.id !== id) throw tinyError('STATE_MALFORMED', `task ${id} has an invalid id`);
    validateTaskShape(id, task);
    if (task.revisions !== undefined) validateRevisions(id, task.revisions);
    if (task.closure !== undefined) validateClosure(id, task.closure);
    if (task.applied !== undefined) validateApplied(id, task.applied);
    if (task.review?.extendedBy !== undefined) {
      if (task.review.verdict !== 'accepted') throw tinyError('STATE_MALFORMED', `task ${id} review extendedBy is only valid for an accepted review`);
      validateExtendedBy(id, task.review.extendedBy);
    }
    if (task.review?.documentConfirmation !== undefined) validateDocumentConfirmation(id, task.review);
    // Only an accepted review binds the applied files. A revision or blocked
    // verdict can precede a later apply whose candidate adds paths.
    if (task.review?.verdict === 'accepted' && task.review.candidatePaths !== undefined && task.applied?.actualPaths !== undefined) {
      const missing = task.applied.actualPaths.filter((path) => !task.review.candidatePaths.includes(path));
      if (missing.length > 0) throw tinyError('STATE_MALFORMED', `task ${id} review candidatePaths omit applied paths: ${missing.join(', ')}`);
    }
  }
  return value;
}

export function topologicalOrder(tasks) {
  const ids = Object.keys(tasks);
  const indegree = new Map(ids.map((id) => [id, 0]));
  const dependents = new Map(ids.map((id) => [id, []]));
  for (const [id, task] of Object.entries(tasks)) {
    for (const dependency of task.dependsOn) {
      if (!indegree.has(dependency)) throw tinyError('STATE_MALFORMED', `missing dependency task: ${dependency}`);
      indegree.set(id, indegree.get(id) + 1);
      dependents.get(dependency).push(id);
    }
  }
  const ready = ids.filter((id) => indegree.get(id) === 0).sort();
  const order = [];
  while (ready.length > 0) {
    const id = ready.shift();
    order.push(id);
    for (const dependent of dependents.get(id)) {
      const remaining = indegree.get(dependent) - 1;
      indegree.set(dependent, remaining);
      if (remaining === 0) {
        ready.push(dependent);
        ready.sort();
      }
    }
  }
  if (order.length !== ids.length) throw tinyError('STATE_MALFORMED', 'controller task graph contains a dependency cycle');
  return order;
}

async function readState(layoutInfo) {
  const file = await readJsonFile(layoutInfo.state, { code: 'STATE_MALFORMED' });
  if (!file) return emptyState();
  return validateState(file.value);
}

// Shared with src/change-stages.mjs, which keeps its approval records here.
export async function readControllerState(projectRoot) {
  return readState(await layout(await canonicalProjectRoot(projectRoot), { create: false }));
}

export async function mutateControllerState(projectRoot, callback) {
  return mutateState(await canonicalProjectRoot(projectRoot), callback);
}

async function mutateState(projectRoot, callback) {
  const info = await layout(projectRoot, { create: true });
  return withExclusiveLock(info.lock, async () => {
    // Undo steps a callback registers run, still under the lock, when the
    // mutation fails after it touched the project, so project and state agree.
    const undo = [];
    try {
      const state = await readState(info);
      const result = await callback(state, info, (step) => undo.push(step));
      validateState(state);
      state.updatedAt = nowIso();
      if (process.env[SLICE_TEST_REVIEW_TEST_ENV] === '1'
        && process.env[SLICE_TEST_REVIEW_CONTROLLER_SAVE_FAILURE_ENV] === '1') {
        delete process.env[SLICE_TEST_REVIEW_CONTROLLER_SAVE_FAILURE_ENV];
        throw tinyError('WRITE_FAILED', 'synthetic controller state save failure');
      }
      await atomicWriteJson(info.state, state);
      return result;
    } catch (error) {
      for (const step of undo.reverse()) await step(error);
      throw error;
    }
  });
}

// Approvals recorded before the compiled text dropped its whole-file source
// digests hold the legacy digest; they stay fresh and keep binding the whole file.
// An anchored digest is the approved one, matched by unchanged excerpts that moved.
function contextDigestMatches(approved, compiled) {
  if (compiled === null) return approved === null;
  if (!compiled) return false;
  return [compiled.sha256, compiled.legacySha256, compiled.anchoredSha256].includes(approved);
}

function approvalBindsTaskShape(approval, task) {
  return Boolean(
    approval
      && stableStringify(approval.dependsOn) === stableStringify(task.dependsOn)
      && stableStringify(approval.allow) === stableStringify(task.allow)
      && (approval.context ?? null) === (task.context ?? null)
      && (approval.checks ?? null) === (task.checks ?? null)
      && stableStringify(approval.protect ?? null) === stableStringify(task.protect ?? null)
      && stableStringify(approval.preparation ?? null) === stableStringify(task.preparation ?? null)
      // Approvals from before per-task workers have no worker and bind tasks that have none.
      && (approval.worker ?? null) === (task.worker ?? null),
  );
}

const EXPECTED_SLICE_REVIEW_FRESHNESS_CODES = new Set([
  'FILE_READ_FAILED',
  'INVALID_FILE',
  'INVALID_INTERNAL_PATH',
  'PATH_NOT_FOUND',
  'SLICE_TEST_REVIEW_ARTIFACT_INVALID',
  'SLICE_TEST_REVIEW_INVALID',
  'SLICE_TEST_REVIEW_RUN_INVALID',
  'SLICE_TEST_REVIEW_SYMLINK',
  'SYMLINK_PATH',
  'TEST_REVIEW_ARTIFACT_INVALID',
  'TEST_REVIEW_HISTORY_INVALID',
  'TEST_REVIEW_INPUT_MISMATCH',
  'TEST_REVIEW_INPUT_STALE',
  'TEST_REVIEW_POLICY_MISSING',
  'TEST_REVIEW_POLICY_STALE',
]);

async function inspectSliceTestReviewFreshness(projectRoot, task) {
  try {
    return await sliceTestAcceptanceFreshness(projectRoot, task);
  } catch (error) {
    if (error instanceof TinySDDError && EXPECTED_SLICE_REVIEW_FRESHNESS_CODES.has(error.code)) return false;
    throw error;
  }
}

// The candidate files still hold what the operator accepted, or what the last
// apply of a dependent left there while this acceptance was current. Any other
// change, including one after that apply, matches neither digest.
function acceptedCandidateMatches(review, allowedDigest) {
  if (allowedDigest === undefined) return false;
  return (review.candidateDigest ?? review.allowedDigest) === allowedDigest
    || review.extendedBy?.at(-1)?.candidateDigest === allowedDigest;
}

function transitiveDependencies(state, id) {
  const found = new Set();
  const visit = (taskId) => {
    for (const dependency of state.tasks[taskId]?.dependsOn ?? []) {
      if (found.has(dependency)) continue;
      found.add(dependency);
      visit(dependency);
    }
  };
  visit(id);
  return found;
}

// A change folder's slice folders are changes/<feature>/slices/<dir>/. Exact path
// segments only: changes/f/slices/ab is not inside changes/f/slices/a.
function sliceFolderOf(path, slicesPrefix) {
  if (!path.startsWith(slicesPrefix)) return null;
  const segments = path.slice(slicesPrefix.length).split('/');
  return segments.length < 2 || segments[0] === '' ? null : `${slicesPrefix}${segments[0]}`;
}

function validFeatureOrNull(feature) {
  if (typeof feature !== 'string') return null;
  try {
    return validateFeature(feature);
  } catch {
    return null;
  }
}

// The four files of a slice folder that a sibling's edit may change without
// touching this acceptance. Stored data cannot separate a sibling's protected
// file from its preparation (task.protect repeats every preparation file), so the
// exact names are the rule. validate refuses protect entries and feature tests
// inside a slice or delta folder, so a protected contract cannot take one of these names.
const SIBLING_FILE_NAMES = ['brief.md', 'slice.json', 'checks.json', 'context.json'];
const SHARED_DOCUMENT_NAMES = ['change.json', 'proposal.md', 'design.md', 'feature-checks.json'];

// The change documents the approval bound for this task, or null when they
// cannot be named. Null keeps the strict rule: any changed preparation file
// makes the acceptance stale. The own slice folder is the one whose brief.md is
// the only bound file with the approved brief bytes; zero or several matches
// name no owner, so no folder counts as a sibling. The task's own context and
// checks are the bound files with the approved bytes of those inputs, wherever
// they sit: the approval names no source path, so their bytes name them.
function changeLayoutFor(task, approval, ownContextDigest) {
  const feature = validFeatureOrNull(task.feature);
  if (!approval || feature === null || typeof approval.briefDigest !== 'string') return null;
  const changeDir = `changes/${feature}`;
  const preparation = approval.preparation ?? [];
  const bound = new Map(preparation.map((entry) => [entry.path, entry]));
  if (!bound.has(`${changeDir}/change.json`)) return null;
  const briefMatches = preparation.filter((entry) => entry.exists === true && entry.sha256 === approval.briefDigest);
  if (briefMatches.length !== 1) return null;
  const slicesPrefix = `${changeDir}/slices/`;
  const ownFolder = sliceFolderOf(briefMatches[0].path, slicesPrefix);
  if (ownFolder === null || briefMatches[0].path !== `${ownFolder}/brief.md`) return null;
  const folders = new Set();
  for (const path of bound.keys()) {
    const folder = sliceFolderOf(path, slicesPrefix);
    if (folder !== null) folders.add(folder);
  }
  const own = new Set([briefMatches[0].path]);
  for (const digest of [ownContextDigest, approval.checksDigest]) {
    if (typeof digest !== 'string') continue;
    const matches = preparation.filter((entry) => entry.exists === true && entry.sha256 === digest);
    // A match in the own folder is the source; a sibling's identical file is not.
    if (matches.some((entry) => sliceFolderOf(entry.path, slicesPrefix) === ownFolder)) continue;
    for (const entry of matches) own.add(entry.path);
  }
  return {
    sharedPaths: new Set(SHARED_DOCUMENT_NAMES.map((name) => `${changeDir}/${name}`)),
    deltaPrefix: `${changeDir}/deltas/`,
    slicesPrefix,
    folders,
    ownFolder,
    own,
  };
}

// The approved bytes of the task's own context file. A context path that is a
// bound preparation file takes that file's approved digest. A registered copy
// (.tinysdd/tasks/...) is not bound, and the controller keeps it unchanged, so
// its current bytes are the approved ones.
async function ownContextDigestOf(projectRoot, task) {
  if (!task.context) return undefined;
  const entry = (task.approval?.preparation ?? []).find((item) => item.path === task.context);
  if (entry) return entry.exists === true ? entry.sha256 : undefined;
  return digestProjectFile(projectRoot, task.context, taskBriefOptions()).catch(() => undefined);
}

// 'sibling' changes do not affect an accepted slice; 'shared' ones need the
// operator's confirmation; 'other' is never confirmable. A delta is shared only
// as a direct deltas/<name>.json: it has no approval of its own.
function classifyPreparationChange(path, layout) {
  if (layout === null) return 'other';
  if (layout.sharedPaths.has(path)) return 'shared';
  if (path.startsWith(layout.deltaPrefix)) {
    const name = path.slice(layout.deltaPrefix.length);
    return name.endsWith('.json') && !name.includes('/') ? 'shared' : 'other';
  }
  if (layout.own.has(path)) return 'other';
  const folder = sliceFolderOf(path, layout.slicesPrefix);
  if (folder === null || folder === layout.ownFolder || !layout.folders.has(folder)) return 'other';
  const name = path.slice(folder.length + 1);
  return SIBLING_FILE_NAMES.includes(name) ? 'sibling' : 'other';
}

// Every bound preparation file whose bytes differ from the approval. `role` names
// the task's own brief, context or checks when the file is one of them.
function preparationChanges(task, approval, facts, layout) {
  const approved = new Map((approval.preparation ?? []).map((entry) => [entry.path, factRecord(entry)]));
  const confirmed = task.review?.documentConfirmation?.documents ?? {};
  const changes = [];
  for (const fact of facts) {
    const was = approved.get(fact.path) ?? { path: fact.path, exists: false };
    const now = fact.invalid ? null : factRecord(fact);
    if (now !== null && stableStringify(was) === stableStringify(now)) continue;
    let kind = fact.invalid ? 'other' : classifyPreparationChange(fact.path, layout);
    // A deleted shared document is stale, not a change that can be confirmed.
    if (kind === 'shared' && !fact.exists) kind = 'other';
    const isConfirmed = kind === 'shared' && stableStringify(confirmed[fact.path] ?? null) === stableStringify(now);
    changes.push({ path: fact.path, kind, approved: was, current: now, confirmed: isConfirmed, role: layout?.own.has(fact.path) ? ownRole(fact.path, approval, layout) : undefined });
  }
  return changes;
}

// brief, context or checks: the role of an own file, for the reason it names.
function ownRole(path, approval, layout) {
  if (path === `${layout.ownFolder}/brief.md`) return 'brief';
  const entry = (approval.preparation ?? []).find((item) => item.path === path);
  return entry?.sha256 !== undefined && entry.sha256 === approval.checksDigest ? 'checks' : 'context';
}

// The preparation an accepted task's approval differs on from the given current
// records (the validated preparation of its change). `ok` only when every
// difference is one an acceptance keeps: a sibling file, or a shared document the
// operator confirmed. A file the change added after the task was registered is
// not one the acceptance reads, so it is not a difference. A file the task
// binds that the change no longer names is one the acceptance reads, so it is
// blocking. Feature acceptance and archive use this, not a second set of rules.
export async function acceptedPreparationChanges(projectRoot, task, currentRecords) {
  const bound = new Set((task.preparation ?? []).map((entry) => entry.path));
  const named = new Set(currentRecords.map((record) => record.path));
  const removed = [...bound].filter((path) => !named.has(path)).sort();
  if (removed.length > 0) {
    return { ok: false, changes: [], blocking: removed.map((path) => ({ path, kind: 'removed' })) };
  }
  const bindingRecords = currentRecords.filter((record) => bound.has(record.path));
  const facts = bindingRecords.map((record) => (record.exists
    ? { path: record.path, exists: true, bytes: record.bytes, sha256: record.sha256 }
    : { path: record.path, exists: false }));
  const approval = task.approval ?? { preparation: [] };
  const layout = task.approval ? changeLayoutFor(task, approval, await ownContextDigestOf(projectRoot, task)) : null;
  const changes = preparationChanges(task, approval, facts, layout);
  const blocking = changes.filter((change) => !(change.kind === 'sibling' || (change.kind === 'shared' && change.confirmed)));
  return { ok: blocking.length === 0, changes, blocking };
}

// Every reason an accepted task is not current, each with a stable code and,
// where the stored data names one, the path. Reported together, not just the first.
// The candidate reason names the candidate files the acceptance covers: the changed
// one is among them, and the stored digest does not say which.
function acceptanceReasons({ task, approval, briefDigest, checksDigest, compiledContext, dependencyAcceptances, shapeBindsApproval, evidenceDigest, allowedDigest, coreBase, sliceReviewFresh, changes, protectMatchesApproval, confirmableDependencies }) {
  const review = task.review;
  const reasons = [];
  if (!approval || review.approvalDigest !== approval.approvalDigest) reasons.push({ code: 'approval' });
  if (approval?.briefDigest !== briefDigest || review.briefDigest !== briefDigest) reasons.push({ code: 'brief', path: task.brief });
  if (!(approval && contextDigestMatches(approval.contextDigest ?? null, compiledContext))) reasons.push({ code: 'context', path: task.context });
  if ((approval?.checksDigest ?? null) !== checksDigest) reasons.push({ code: 'checks', path: task.checks });
  if (!shapeBindsApproval) reasons.push({ code: 'shape' });
  for (const dependency of task.dependsOn) {
    const bound = Object.hasOwn(approval?.dependencyAcceptances ?? {}, dependency) && approval.dependencyAcceptances[dependency] === dependencyAcceptances[dependency];
    // A dependency that the same confirmation settles is named with settles, so a
    // reader can leave it out; it is not a cause of its own.
    if (!bound) reasons.push(confirmableDependencies.has(dependency) ? { code: 'dependency', task: dependency, settles: true } : { code: 'dependency', task: dependency });
  }
  if (review.evidenceDigest !== evidenceDigest) reasons.push({ code: 'evidence', path: review.evidence });
  // The candidate is only read when the rest of the approval binds; otherwise it is not known.
  if (coreBase && !acceptedCandidateMatches(review, allowedDigest)) reasons.push({ code: 'candidate', paths: candidatePathsForTask(task) });
  if (!sliceReviewFresh) reasons.push({ code: 'slice-tests' });
  for (const change of changes) {
    if (change.kind === 'shared' && change.confirmed) continue;
    if (change.kind === 'sibling') continue;
    if (change.kind === 'shared') reasons.push({ code: 'shared', path: change.path });
    else if (change.role !== undefined) reasons.push({ code: change.role, path: change.path });
    else reasons.push({ code: task.protect?.includes(change.path) ? 'protected' : 'other-input', path: change.path });
  }
  if (!protectMatchesApproval && !changes.some((change) => change.kind === 'other')) reasons.push({ code: 'protected' });
  if (reasons.length === 0) reasons.push({ code: 'approval' });
  return reasons;
}

// One inspection per task for each read of the state: a dependency that several
// tasks depend on is inspected once. A caller passes a fresh cache for each read
// of the state, so nothing computed before a mutation is reused after it.
async function inspectTask(projectRoot, state, task, seen = new Set(), cache = new Map()) {
  if (seen.has(task.id)) throw tinyError('STATE_MALFORMED', `dependency cycle reaches ${task.id}`);
  if (cache.has(task.id)) return cache.get(task.id);
  const inspected = await inspectTaskUncached(projectRoot, state, task, new Set(seen).add(task.id), cache);
  cache.set(task.id, inspected);
  return inspected;
}

async function inspectTaskUncached(projectRoot, state, task, nextSeen, cache) {
  // Keep recursive inspection explicit rather than relying on mutable status.
  const originalTasks = state.tasks;
  const dependencyStates = [];
  for (const dependency of task.dependsOn) {
    const dependencyTask = originalTasks[dependency];
    if (!Object.hasOwn(originalTasks, dependency)) throw tinyError('STATE_MALFORMED', `missing dependency task: ${dependency}`);
    dependencyStates.push(await inspectTask(projectRoot, state, dependencyTask, nextSeen, cache));
  }
  const briefDigest = await digestProjectFile(projectRoot, task.brief, taskBriefOptions()).catch(() => undefined);
  const compiledContext = task.context
    ? await compileApprovedContext(projectRoot, task, task.approval?.contextDigest).catch(() => undefined)
    : null;
  const contextDigest = compiledContext === null ? null : compiledContext?.sha256;
  const checksDigest = task.checks
    ? await readProjectFile(projectRoot, task.checks, taskBriefOptions()).then((text) => sha256(text)).catch(() => undefined)
    : null;
  const facts = await preparationFacts(projectRoot, task.preparation ?? [], cache).catch(() => undefined);
  const factMap = new Map((facts ?? []).map((fact) => [fact.path, fact]));
  const preparationDigest = facts === undefined ? undefined : preparationDigestOf(facts);
  const protectDigest = task.protect ? await protectDigestOf(projectRoot, task.protect, factMap).catch(() => undefined) : null;
  const dependencyAcceptances = Object.fromEntries(dependencyStates.filter((item) => item.acceptanceDigest).map((item) => [item.id, item.acceptanceDigest]));
  const approval = task.approval;
  const blockedAfterApproval = task.review?.verdict === 'blocked'
    && task.review.approvalDigest === approval?.approvalDigest;
  const shapeBindsApproval = approvalBindsTaskShape(approval, task);
  // The acceptance each dependency holds, current or not. A stale dependency reports
  // its own staleness; the relaxed check below must not also break its dependents.
  const storedDependencyAcceptances = Object.fromEntries(task.dependsOn.map((dependency) => {
    const holder = originalTasks[dependency];
    const stored = holder?.review?.verdict === 'accepted' && !holder.closure ? holder.review.acceptanceDigest : undefined;
    return [dependency, stored];
  }));
  const dependencyBinds = (acceptances) => task.dependsOn.every((dependency) => (
    Object.hasOwn(approval?.dependencyAcceptances ?? {}, dependency)
    && approval.dependencyAcceptances[dependency] === acceptances[dependency]
  ));
  // Everything the approval binds except the preparation files and the protect digest.
  const bindsBeyondPreparation = Boolean(
    approval
      && briefDigest
      && approval.briefDigest === briefDigest
      && contextDigestMatches(approval.contextDigest ?? null, compiledContext)
      && (approval.checksDigest ?? null) === checksDigest
      && shapeBindsApproval
      && dependencyBinds(dependencyAcceptances),
  );
  const bindsBeyondPreparationRelaxed = Boolean(
    approval
      && briefDigest
      && approval.briefDigest === briefDigest
      && contextDigestMatches(approval.contextDigest ?? null, compiledContext)
      && (approval.checksDigest ?? null) === checksDigest
      && shapeBindsApproval
      && dependencyBinds(storedDependencyAcceptances),
  );
  // approvalFresh decides dispatch, apply, approve, review and verify. It stays strict.
  const approvalFresh = Boolean(
    bindsBeyondPreparation
      && (approval.preparationDigest ?? null) === preparationDigest
      && (approval.protectDigest ?? null) === protectDigest
      && !blockedAfterApproval,
  );
  // An accepted slice keeps its acceptance when the only bound inputs that changed
  // are a sibling's slice folder or a shared document. Shared documents also need
  // the operator's confirmation (acceptance fields below), so they are reported.
  const layout = approval ? changeLayoutFor(task, approval, await ownContextDigestOf(projectRoot, task)) : null;
  const changes = approval && facts !== undefined ? preparationChanges(task, approval, facts, layout) : [];
  const substitutions = new Map(changes.filter((change) => change.kind !== 'other').map((change) => [change.path, change.approved]));
  let protectMatchesApproval = false;
  if (approval && facts !== undefined) {
    protectMatchesApproval = task.protect
      ? await protectDigestOf(projectRoot, task.protect, factMap, substitutions).then((digest) => digest === approval.protectDigest, () => false)
      : (approval.protectDigest ?? null) === null;
  }
  const relaxedOther = Boolean(
    bindsBeyondPreparationRelaxed
      && layout !== null
      && facts !== undefined
      && changes.every((change) => change.kind !== 'other')
      && protectMatchesApproval,
  );
  const sharedConfirmed = changes.every((change) => change.kind !== 'shared' || change.confirmed);
  const coreBase = approvalFresh || relaxedOther;
  let allowedDigest;
  let allowedSnapshot;
  if (task.review?.verdict === 'accepted' && coreBase) {
    const candidatePaths = candidatePathsForTask(task);
    allowedSnapshot = await snapshotProjectFiles(projectRoot, candidatePaths).catch(() => undefined);
    if (allowedSnapshot) allowedDigest = digestJson(allowedSnapshot);
  }
  const evidenceDigest = task.review?.evidence
    ? await digestProjectFile(projectRoot, task.review.evidence, reviewEvidenceOptions()).catch(() => undefined)
    : undefined;
  const needsSliceReviewFreshness = task.review?.verdict === 'accepted'
    && coreBase
    && task.review.sliceTestReview !== undefined;
  const sliceReviewFresh = !needsSliceReviewFreshness || await inspectSliceTestReviewFreshness(projectRoot, task);
  // Everything an acceptance checks except the changed documents themselves.
  const acceptedCore = Boolean(
    task.review?.verdict === 'accepted'
      && coreBase
      && sliceReviewFresh
      && task.review.approvalDigest === approval.approvalDigest
      && task.review.briefDigest === briefDigest
      && task.review.evidenceDigest === evidenceDigest
      && acceptedCandidateMatches(task.review, allowedDigest),
  );
  // A dependency that is not current (stale, or reviewed again) also holds its
  // dependents back: the stored acceptance alone must never keep them current.
  const dependenciesCurrent = dependencyBinds(dependencyAcceptances);
  const acceptedCurrent = acceptedCore && (approvalFresh || (dependenciesCurrent && sharedConfirmed));
  // A confirmation settles a dependent only when its dependencies are current or
  // settled by the same confirmation; any other cause holds the whole chain back.
  const dependenciesSettle = dependencyStates.every((item) => item.acceptanceDigest !== undefined || item.confirmable === true)
    && dependencyBinds(storedDependencyAcceptances);
  const confirmable = acceptedCore && !approvalFresh && !sharedConfirmed && dependenciesSettle;
  const acceptanceDigest = acceptedCurrent ? task.review.acceptanceDigest : undefined;
  const blockedBy = dependencyStates.filter((item) => !item.acceptanceDigest).map((item) => item.id);
  let status;
  if (blockedBy.length > 0) status = 'blocked';
  else if (task.review?.verdict === 'accepted' && acceptedCurrent) status = 'accepted';
  else if (task.review?.verdict === 'accepted') status = 'stale';
  else if (task.review?.verdict === 'blocked' && !approvalFresh) status = 'blocked';
  else if (!approval) status = 'pending_approval';
  else if (!approvalFresh) status = 'stale_approval';
  else status = 'ready';
  // A retired task never satisfies a dependency, whatever its review says.
  if (task.closure) status = task.closure.kind;
  const staleAcceptance = task.review?.verdict === 'accepted' && !acceptedCurrent && !task.closure
    ? {
      confirmable,
      files: changes.map(({ path, kind, confirmed }) => ({ path, kind, ...(kind === 'shared' ? { confirmed } : {}) })),
      reasons: acceptanceReasons({
        task,
        approval,
        briefDigest,
        checksDigest,
        compiledContext,
        dependencyAcceptances,
        shapeBindsApproval,
        evidenceDigest,
        allowedDigest,
        coreBase,
        sliceReviewFresh,
        changes,
        protectMatchesApproval,
        confirmableDependencies: new Set(dependencyStates.filter((item) => item.acceptanceDigest === undefined && item.confirmable === true).map((item) => item.id)),
      }),
    }
    : undefined;
  return {
    id: task.id,
    status,
    briefDigest,
    contextDigest,
    contextShifts: compiledContext?.shifts,
    checksDigest,
    approvalFresh,
    blockedBy,
    dependencyAcceptances,
    acceptanceDigest: task.closure ? undefined : acceptanceDigest,
    allowedSnapshot,
    allowedDigest,
    preparationDigest,
    evidenceDigest,
    staleAcceptance,
    confirmable,
    // The shared documents `change confirm` would record for this task.
    sharedChanges: confirmable ? changes.filter((change) => change.kind === 'shared').map(({ path, approved, current }) => ({ path, approved, current })) : undefined,
  };
}

function assertDependenciesExist(state, id, dependencies) {
  for (const dependency of dependencies) {
    if (dependency === id) throw tinyError('DEPENDENCY_CYCLE', `task ${id} cannot depend on itself`);
    if (!Object.hasOwn(state.tasks, dependency)) throw tinyError('DEPENDENCY_NOT_FOUND', `task ${id} depends on ${dependency}, which is not registered`, { taskId: id, dependency });
    // A retired dependency never becomes accepted, so the new task would stay blocked.
    const retired = state.tasks[dependency];
    if (retired.closure) throw tinyError('DEPENDENCY_CLOSED', `task ${id} depends on ${dependency}, which is ${closureLabel(retired)}`, { ...publicClosure(retired.closure), taskId: id, dependency });
  }
  const graph = Object.create(null);
  for (const [taskId, task] of Object.entries(state.tasks)) graph[taskId] = task.dependsOn;
  graph[id] = dependencies;
  const visit = (node, stack = new Set()) => {
    if (stack.has(node)) throw tinyError('DEPENDENCY_CYCLE', `dependency cycle includes ${node}`);
    const next = new Set(stack).add(node);
    for (const dependency of graph[node] ?? []) visit(dependency, next);
  };
  visit(id);
}

function publicTask(task, stateInfo) {
  return {
    id: task.id,
    ...(task.feature ? { feature: task.feature } : {}),
    brief: task.brief,
    ...(task.context ? { context: task.context } : {}),
    ...(task.checks ? { checks: task.checks } : {}),
    dependsOn: [...task.dependsOn],
    allow: [...task.allow],
    ...(task.protect ? { protect: [...task.protect] } : {}),
    ...(task.preparation ? { preparation: structuredClone(task.preparation) } : {}),
    ...(task.worker ? { worker: task.worker } : {}),
    ...(task.workerReason ? { workerReason: task.workerReason } : {}),
    ...(task.revisions?.length > 0 ? { revisions: structuredClone(task.revisions) } : {}),
    status: stateInfo.status,
    blockedBy: [...stateInfo.blockedBy],
    ...(stateInfo.contextShifts ? { contextShifts: structuredClone(stateInfo.contextShifts) } : {}),
    approval: task.approval ? {
      by: task.approval.by,
      reason: task.approval.reason,
      approvedAt: task.approval.approvedAt,
      current: stateInfo.approvalFresh,
    } : undefined,
    review: task.review ? {
      verdict: task.review.verdict,
      by: task.review.by,
      reviewedAt: task.review.reviewedAt,
      current: task.review.verdict === 'accepted' ? Boolean(stateInfo.acceptanceDigest) : undefined,
      ...(task.review.appliedFromRun ? { appliedFromRun: { ...task.review.appliedFromRun } } : {}),
      ...(task.review.documentConfirmation ? { documentConfirmation: { by: task.review.documentConfirmation.by, confirmedAt: task.review.documentConfirmation.confirmedAt, paths: Object.keys(task.review.documentConfirmation.documents).sort() } } : {}),
      ...(task.review.extendedBy ? { extendedBy: task.review.extendedBy.map(({ taskId, runId, extendedAt, paths }) => ({ taskId, runId, extendedAt, paths: [...paths] })) } : {}),
    } : undefined,
    ...(task.applied ? { applied: { runId: task.applied.runId, appliedAt: task.applied.appliedAt, files: task.applied.files.length } } : {}),
    ...(task.closure ? { closure: publicClosure(task.closure) } : {}),
    ...(stateInfo.staleAcceptance ? { staleAcceptance: structuredClone(stateInfo.staleAcceptance) } : {}),
  };
}

// Runs whose retained workspace can still hold an older copy of a document: the
// newest few runs only, so status stays cheap.
const RETAINED_COPY_SCAN_LIMIT = 20;

export async function inspectTaskStatus(projectRoot, state, id) {
  const inspected = await inspectTask(projectRoot, state, state.tasks[id]);
  return { status: inspected.status, staleAcceptance: inspected.staleAcceptance };
}

// What `change confirm` would record for one feature: every accepted, non-retired
// slice whose acceptance waits only for the operator to confirm changed shared
// documents, and the accepted slices it cannot settle. The digest covers exactly
// the confirmable list, so the operator confirms what they reviewed.
export async function confirmationPlanFor(projectRoot, state, feature) {
  const tasks = [];
  const refused = [];
  const cache = new Map();
  for (const task of Object.values(state.tasks).sort((left, right) => (left.id < right.id ? -1 : 1))) {
    if (task.feature !== feature || task.closure || task.review?.verdict !== 'accepted') continue;
    const inspected = await inspectTask(projectRoot, state, task, new Set(), cache);
    if (!inspected.staleAcceptance) continue;
    if (inspected.staleAcceptance.confirmable) tasks.push({ id: task.id, documents: inspected.sharedChanges });
    else refused.push({ id: task.id, status: inspected.status, files: inspected.staleAcceptance.files, reasons: inspected.staleAcceptance.reasons });
  }
  const digest = digestJson(tasks.map((item) => ({ taskId: item.id, documents: item.documents })));
  return { tasks, refused, digest };
}

// The retained runs of a change's tasks, read once per status call: a document's
// old copy is the copy in a retained run whose bytes are the approved ones. The
// task's own runs are tried first; sibling runs of the same change follow. Bounded
// to the newest RETAINED_COPY_SCAN_LIMIT worker runs.
export async function retainedCopyIndex(projectRoot, taskIds) {
  const runsDirectory = join(projectRoot, '.tinysdd', 'runs');
  const names = (await readdir(runsDirectory).catch(() => []))
    .filter((name) => name.startsWith('worker-'))
    .sort()
    .reverse()
    .slice(0, RETAINED_COPY_SCAN_LIMIT);
  const runs = [];
  for (const name of names) {
    const result = await readFile(join(runsDirectory, name, 'result.json'), 'utf8').then((text) => JSON.parse(text), () => null);
    if (result && taskIds.has(result.taskId)) runs.push({ name, taskId: result.taskId });
  }
  const digests = new Map();
  const digestOf = async (name, path) => {
    const key = `${name}\0${path}`;
    if (!digests.has(key)) {
      const file = join(runsDirectory, name, 'workspace-before', ...path.split('/'));
      const info = await lstat(file).catch(() => null);
      digests.set(key, info?.isFile() ? sha256(await readFile(file)) : null);
    }
    return digests.get(key);
  };
  return {
    async find(taskId, path, approvedSha256) {
      const ordered = [...runs.filter((run) => run.taskId === taskId), ...runs.filter((run) => run.taskId !== taskId)];
      for (const run of ordered) {
        if (await digestOf(run.name, path) === approvedSha256) {
          return { runId: run.name, path: `.tinysdd/runs/${run.name}/workspace-before/${path}` };
        }
      }
      return null;
    },
  };
}

export async function initProject(projectRoot, options = {}) {
  const root = await canonicalProjectRoot(projectRoot);
  const info = await layout(root, { create: true });
  return withExclusiveLock(info.lock, async () => {
    const configExists = await readJsonFile(info.config, { code: 'CONFIG_MALFORMED' });
    let configCreated = false;
    let profile;
    if (!configExists) {
      const hasWorkerArgs = [options.worker, options.provider, options.model].some((value) => value !== undefined);
      if (hasWorkerArgs && [options.worker, options.provider, options.model].some((value) => value === undefined)) {
        throw tinyError('INVALID_ARGUMENT', 'init worker, provider, and model must be supplied together');
      }
      if (options.profile !== undefined && !hasWorkerArgs) throw tinyError('INVALID_ARGUMENT', 'init --profile needs --worker, --provider and --model');
      const config = defaultConfig();
      if (hasWorkerArgs) {
        validateTaskId(options.worker);
        config.defaultWorker = options.worker;
        const model = requireText(options.model, 'model');
        config.workers[options.worker] = { type: 'pi', provider: requireText(options.provider, 'provider'), model };
        profile = await selectInitProfile(root, model, options.profile);
        if (profile.reference !== undefined) config.workers[options.worker].profile = profile.reference;
        delete profile.reference;
      }
      validateConfigDocument(config);
      await atomicWriteJson(info.config, config);
      configCreated = true;
    } else {
      const configStat = await lstat(info.config);
      if (configStat.isSymbolicLink()) throw tinyError('SYMLINK_PATH', 'refusing symlinked .tinysdd/config.json');
    }
    let gitignoreCreated = false;
    try {
      const gitignoreStat = await lstat(info.gitignore);
      if (gitignoreStat.isSymbolicLink()) throw tinyError('SYMLINK_PATH', 'refusing symlinked .tinysdd/.gitignore');
      if (!gitignoreStat.isFile()) throw tinyError('INVALID_FILE', '.tinysdd/.gitignore must be a regular file');
      const existing = await readFile(info.gitignore, 'utf8');
      const existingRules = new Set(existing.split(/\r?\n/u).map((line) => line.trim()));
      const missingRules = ['runs/', 'launches/', 'config.local.json'].filter((rule) => !existingRules.has(rule));
      if (missingRules.length > 0) {
        const separator = existing.length === 0 || existing.endsWith('\n') ? '' : '\n';
        await atomicWriteFile(info.gitignore, `${existing}${separator}${missingRules.join('\n')}\n`, { mode: gitignoreStat.mode & 0o777 });
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      await atomicWriteFile(info.gitignore, 'runs/\nlaunches/\nconfig.local.json\n');
      gitignoreCreated = true;
    }
    return { projectRoot: root, configPath: info.config, gitignorePath: info.gitignore, configCreated, gitignoreCreated, ...(profile ? { profile } : {}) };
  });
}

// init records the model, so it also picks the profile measured on that exact
// route. TinySDD never guesses between several: the operator names one.
async function selectInitProfile(root, model, requested, command = 'init') {
  if (requested !== undefined) {
    const reference = validateProfileReference(requested, `${command} --profile`);
    const loaded = await loadProfile(root, reference);
    const route = loaded.data.model?.route;
    if (route !== undefined && route !== model) {
      throw tinyError('PROFILE_ROUTE_MISMATCH', `profile ${loaded.data.id} was measured on route ${route}, not ${model}; select a profile for this route`);
    }
    return { selectedBy: 'argument', id: loaded.data.id, location: loaded.source.location, path: loaded.source.path, reference };
  }
  const matches = await profilesForRoute(root, model);
  if (matches.length === 1) {
    const [match] = matches;
    return { selectedBy: 'route', id: match.id, location: match.location, path: match.path, status: match.status, reference: match.id };
  }
  if (matches.length > 1) {
    throw tinyError('PROFILE_MATCH_AMBIGUOUS', `${matches.length} profiles match route ${model}: ${matches.map((match) => match.id).join(', ')}; pass ${command} --profile ID`, { candidates: matches.map((match) => match.id) });
  }
  return { selectedBy: 'none', reference: undefined };
}

// Worker commands. They write only the worker keys of .tinysdd/config.json, under
// the controller lock, and reuse init's profile selection. Approvals bind a
// task's worker name, never a worker's provider, model or profile, so none of
// these commands changes whether an approval is current.
const LAUNCH_STARTING_GRACE_MS = 120_000;

function launchPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

// A pid alone does not prove the launcher lives: the pid may have been reused.
// Where /proc is missing (macOS), the pid check is all there is.
async function launchRunning(pid, directory) {
  if (!launchPidAlive(pid)) return false;
  if (!existsSync('/proc/self/cmdline')) return true;
  return isLaunchLauncher(pid, directory);
}

// Launches of this worker that have no result and whose launcher is still alive.
async function runningLaunches(root, workerName, { taskId } = {}) {
  const directory = await assertInternalPath(root, ['.tinysdd', 'launches'], { allowMissing: true });
  let names;
  try {
    names = await readdir(directory);
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  const running = [];
  for (const name of names.sort()) {
    const request = await readJsonFile(join(directory, name, 'request.json'), { code: 'LAUNCH_MALFORMED' }).catch(() => null);
    const matches = taskId === undefined ? request?.value?.worker === workerName : request?.value?.taskId === taskId;
    if (!matches || request.value.id !== name) continue;
    if (await readJsonFile(join(directory, name, 'result.json'), { code: 'LAUNCH_MALFORMED' }).catch(() => null)) continue;
    const { pid, status, requestedAt } = request.value;
    const starting = status === 'starting' && Date.now() - Date.parse(requestedAt) < LAUNCH_STARTING_GRACE_MS;
    if (starting || await launchRunning(pid, join(directory, name))) running.push({ id: name, taskId: request.value.taskId ?? null });
  }
  return running;
}

// Every place a config document names a worker besides the workers table and defaultWorker.
function workerReferences(document, workerName, prefix) {
  const found = [];
  const walk = (value, path) => {
    if (Array.isArray(value)) {
      if (path.endsWith('workerTiers') && value.includes(workerName)) found.push(path);
      value.forEach((item, index) => walk(item, `${path}[${index}]`));
    } else if (value !== null && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        if (path === prefix && (key === 'workers' || key === 'defaultWorker')) continue;
        if ((key === 'worker' || key === 'producer') && child === workerName) found.push(`${path}.${key}`);
        else walk(child, `${path}.${key}`);
      }
    }
  };
  walk(document, prefix);
  return found;
}

function workerProfileInfo(selectedBy, loaded, previous) {
  if (loaded === undefined) return { selectedBy: 'none', status: null, measured: false, ...(previous === undefined ? {} : { previous }) };
  const status = loaded.data.status ?? null;
  return {
    selectedBy,
    id: loaded.data.id,
    status,
    measured: isMeasuredProfile(loaded.data),
    location: loaded.source.location,
    path: loaded.source.path,
    ...(previous === undefined ? {} : { previous }),
  };
}

async function withWorkerConfig(projectRoot, mutate) {
  const root = await canonicalProjectRoot(projectRoot);
  const info = await layout(root, { create: false });
  return withExclusiveLock(info.lock, async () => {
    const configStat = await lstat(info.config).catch((error) => {
      if (error?.code === 'ENOENT') throw tinyError('CONFIG_MISSING', 'missing .tinysdd/config.json; run tinysdd init first');
      throw error;
    });
    if (configStat.isSymbolicLink()) throw tinyError('SYMLINK_PATH', 'refusing symlinked .tinysdd/config.json');
    const file = await readJsonFile(info.config, { code: 'CONFIG_MALFORMED' });
    validateConfigDocument(file.value);
    const local = await readJsonFile(join(info.tinysdd, 'config.local.json'), { code: 'CONFIG_LOCAL_MALFORMED' });
    const document = structuredClone(file.value);
    const outcome = await mutate({ root, info, document, local: local?.value ?? {}, state: await readState(info) });
    if (stableStringify(document) !== stableStringify(file.value)) {
      validateConfigDocument(document);
      await atomicWriteJson(info.config, document);
    }
    return { projectRoot: root, configPath: info.config, ...outcome, config: document };
  });
}

function refuseLocalOverride(local, workerName, key) {
  if (key === 'worker' && local.workers !== undefined && Object.hasOwn(local.workers, workerName)) {
    throw tinyError('WORKER_LOCAL_OVERRIDE', `worker ${workerName} is also defined in .tinysdd/config.local.json, which wins over config.json; edit or remove that entry first`);
  }
  if (key === 'default' && local.defaultWorker !== undefined) {
    throw tinyError('WORKER_LOCAL_OVERRIDE', `defaultWorker is set in .tinysdd/config.local.json (${local.defaultWorker}), which wins over config.json; edit or remove that key first`);
  }
}

async function refuseRunningLaunch(root, workerName, action) {
  const running = await runningLaunches(root, workerName);
  if (running.length > 0) {
    throw tinyError('WORKER_LAUNCH_RUNNING', `a launch of worker ${workerName} is running (${running.map((launch) => launch.id).join(', ')}); wait for it to finish or stop it with tinysdd worker stop --id ${running[0].id}, then ${action}`, { launches: running });
  }
}

function publicWorkerEntry(worker) {
  return {
    type: worker.type,
    provider: worker.provider,
    model: worker.model,
    ...(worker.opencodeConfig === undefined ? {} : { opencodeConfig: worker.opencodeConfig }),
    ...(worker.profile === undefined ? {} : { profile: worker.profile }),
    ...(worker.limits === undefined ? {} : { limits: worker.limits }),
  };
}

// --timeout-ms / --max-tool-calls: write the given keys into workers.<name>.limits,
// remove a key given as "default", and leave the other limit keys alone.
function applyLimitOptions(next, options) {
  const requested = [['timeoutMs', '--timeout-ms'], ['idleMs', '--idle-ms'], ['maxToolCalls', '--max-tool-calls']]
    .filter(([key]) => options[key] !== undefined)
    .map(([key, flag]) => [key, parseLimitOption(flag, typeof options[key] === 'number' ? String(options[key]) : options[key])]);
  if (requested.length === 0) return;
  const limits = { ...(next.limits ?? {}) };
  for (const [key, value] of requested) {
    if (value === 'default') delete limits[key];
    else limits[key] = value;
  }
  if (Object.keys(limits).length === 0) delete next.limits;
  else next.limits = limits;
}

// The worker type and OpenCode config file a `worker set` leaves behind. A Pi
// worker has no config file, so one is refused for it, and switching an OpenCode
// worker to Pi drops the file.
function resolveWorkerKind(existing, options) {
  const requested = options.type;
  if (requested !== undefined && !WORKER_TYPES.includes(requested)) {
    throw tinyError('INVALID_ARGUMENT', `--type must be ${WORKER_TYPES.join(' or ')}`);
  }
  const type = requested ?? existing?.type ?? 'pi';
  const given = options.opencodeConfig;
  if (given !== undefined && (typeof given !== 'string' || !isAbsolute(given))) {
    throw tinyError('INVALID_ARGUMENT', '--opencode-config must be an absolute path to an OpenCode config file');
  }
  if (type === 'pi') {
    if (given !== undefined) throw tinyError('INVALID_ARGUMENT', '--opencode-config is only valid for an OpenCode worker; pass --type opencode');
    return { type, opencodeConfig: undefined, dropped: existing?.opencodeConfig !== undefined };
  }
  const opencodeConfig = given ?? existing?.opencodeConfig;
  if (opencodeConfig === undefined) {
    throw tinyError('INVALID_ARGUMENT', 'an OpenCode worker needs --opencode-config, an absolute path to the OpenCode config file that defines the provider');
  }
  return { type, opencodeConfig, dropped: false };
}

// Create a worker or change its provider, model or profile. A new model gets
// the profile measured on its exact route; with none, the old profile is dropped
// and the result says so, because TinySDD never keeps or invents settings for a
// route nobody measured.
export async function setWorker(projectRoot, options = {}) {
  const name = validateTaskId(options.worker);
  const provided = ['provider', 'model', 'profile', 'type', 'opencodeConfig', 'timeoutMs', 'idleMs', 'maxToolCalls'].filter((key) => options[key] !== undefined);
  return withWorkerConfig(projectRoot, async ({ root, document, local, state }) => {
    refuseLocalOverride(local, name, 'worker');
    const existing = Object.hasOwn(document.workers, name) ? document.workers[name] : undefined;
    if (existing === undefined && (options.provider === undefined || options.model === undefined)) {
      throw tinyError('INVALID_ARGUMENT', `worker ${name} does not exist; worker set needs --provider and --model to create it`);
    }
    if (existing !== undefined && provided.length === 0) throw tinyError('INVALID_ARGUMENT', 'worker set needs at least one of --provider, --model, --profile, --type, --opencode-config, --timeout-ms, --idle-ms or --max-tool-calls');
    const provider = requireText(options.provider ?? existing.provider, 'provider');
    const model = requireText(options.model ?? existing.model, 'model');
    const modelChanged = existing === undefined || model !== existing.model;
    const previous = existing === undefined ? undefined : publicWorkerEntry(existing);
    await refuseRunningLaunch(root, name, 'set it again');
    let selection;
    if (options.profile !== undefined || modelChanged) selection = await selectInitProfile(root, model, options.profile, 'worker set');
    const warnings = [];
    const kind = resolveWorkerKind(existing, options);
    const next = { ...(existing ?? {}), type: kind.type, provider, model };
    if (kind.opencodeConfig === undefined) delete next.opencodeConfig;
    else next.opencodeConfig = kind.opencodeConfig;
    applyLimitOptions(next, options);
    let profile;
    if (selection === undefined) {
      profile = existing?.profile === undefined ? workerProfileInfo('none') : workerProfileInfo('config', await loadProfile(root, existing.profile));
    } else if (selection.reference === undefined) {
      delete next.profile;
      profile = workerProfileInfo('none', undefined, existing?.profile);
      if (existing?.profile !== undefined) warnings.push(`profile ${existing.profile} was measured on another model and is removed from worker ${name}`);
      warnings.push(`no profile matches model ${model}; the worker runs without model settings. Create one with tinysdd profiles new, then select it with tinysdd worker set --worker ${name} --profile ID`);
    } else {
      next.profile = selection.reference;
      profile = workerProfileInfo(selection.selectedBy, await loadProfile(root, selection.reference), existing?.profile !== undefined && existing.profile !== selection.reference ? existing.profile : undefined);
    }
    if (kind.dropped) warnings.push(`worker ${name} is now a Pi worker; its opencodeConfig is removed`);
    if (existing !== undefined && existing.type !== kind.type) warnings.push(`worker ${name} changes from ${existing.type} to ${kind.type}; provider ${provider} and model ${model} must exist for the new type`);
    if (existing?.modelMetadata !== undefined && modelChanged) warnings.push(`workers.${name}.modelMetadata describes the previous model; review it in .tinysdd/config.json`);
    document.workers[name] = next;
    await checkWorkerProfileLimits(root, name, document);
    const created = existing === undefined;
    if (created && document.defaultWorker === undefined) document.defaultWorker = name;
    const open = Object.values(state.tasks).filter((task) => task.worker === name && task.approval !== undefined && task.closure === undefined).map((task) => task.id).sort();
    if (!created && open.length > 0) warnings.push(`tasks that name worker ${name} and have an approval keep it; their next worker start uses the new settings: ${open.join(', ')}`);
    return {
      worker: name,
      created,
      changed: created || stableStringify(publicWorkerEntry(next)) !== stableStringify(previous),
      previous: previous ?? null,
      current: publicWorkerEntry(next),
      profile,
      defaultWorker: document.defaultWorker ?? null,
      warnings,
    };
  });
}

export async function removeWorker(projectRoot, options = {}) {
  const name = validateTaskId(options.worker);
  return withWorkerConfig(projectRoot, async ({ root, document, local, state }) => {
    if (!Object.hasOwn(document.workers, name)) {
      const where = local.workers !== undefined && Object.hasOwn(local.workers, name) ? ' (it is defined only in .tinysdd/config.local.json, which this command does not edit)' : '';
      throw tinyError('WORKER_NOT_FOUND', `unknown worker: ${name}${where}`);
    }
    refuseLocalOverride(local, name, 'worker');
    await refuseRunningLaunch(root, name, 'remove it');
    if (document.defaultWorker === name) {
      const others = Object.keys(document.workers).filter((other) => other !== name);
      throw tinyError('WORKER_IS_DEFAULT', others.length === 0
        ? `worker ${name} is the default and the only worker; add another with tinysdd worker set, make it the default with tinysdd worker default, then remove ${name}`
        : `worker ${name} is the default worker; choose another first with tinysdd worker default --worker ${others[0]}`, { others });
    }
    const references = [...workerReferences(document, name, 'config'), ...workerReferences(local, name, 'config.local')];
    if (local.defaultWorker === name) references.push('config.local.defaultWorker');
    if (references.length > 0) {
      throw tinyError('WORKER_REFERENCED', `worker ${name} is named by ${references.join(', ')}; remove those references from the config first`, { references });
    }
    const named = [];
    for (const task of Object.values(state.tasks)) {
      if (task.worker !== name) continue;
      if (!SETTLED_STATUSES.includes((await inspectTask(root, state, task)).status)) named.push(task.id);
    }
    if (named.length > 0) {
      throw tinyError('WORKER_IN_USE', `open tasks name worker ${name}: ${named.sort().join(', ')}; move each to another worker with tinysdd task update --worker (it needs a new approval), or close it, then remove ${name}`, { tasks: named.sort() });
    }
    const previous = publicWorkerEntry(document.workers[name]);
    delete document.workers[name];
    return { worker: name, removed: true, previous, defaultWorker: document.defaultWorker ?? null, warnings: [] };
  });
}

export async function setDefaultWorker(projectRoot, options = {}) {
  const name = validateTaskId(options.worker);
  return withWorkerConfig(projectRoot, async ({ document, local }) => {
    if (!Object.hasOwn(document.workers, name)) {
      const where = local.workers !== undefined && Object.hasOwn(local.workers, name) ? ' (it is defined only in .tinysdd/config.local.json; defaultWorker in config.json needs a worker of config.json)' : '';
      throw tinyError('WORKER_NOT_FOUND', `unknown worker: ${name}${where}`);
    }
    refuseLocalOverride(local, name, 'default');
    const previous = document.defaultWorker ?? null;
    document.defaultWorker = name;
    return {
      worker: name,
      previous,
      changed: previous !== name,
      defaultWorker: name,
      warnings: previous === name ? [] : ['tasks without a worker of their own use the new default at their next worker start; approvals do not change'],
    };
  });
}

export async function addTask(projectRoot, options = {}) {
  const id = validateTaskId(options.id);
  const feature = options.feature === undefined ? undefined : validateFeature(options.feature);
  const { brief, context, checks, dependsOn, allow, protect, preparation: requestedPreparation, worker, workerReason } = normalizeTaskShape(options);
  assertNoNewReviewAllow(allow);
  const root = await canonicalProjectRoot(projectRoot);
  const validated = await validateTaskInputs(root, { brief, context, checks, allow, protect, preparation: requestedPreparation });
  const { compiled, preparation, checks: parsedChecks } = validated;
  return mutateState(root, async (state) => {
    if (Object.hasOwn(state.tasks, id)) throw tinyError('TASK_EXISTS', `task already exists: ${id}`);
    assertDependenciesExist(state, id, dependsOn);
    const timestamp = nowIso();
    state.tasks[id] = {
      id,
      ...(feature === undefined ? {} : { feature }),
      brief,
      ...(context === undefined ? {} : { context }),
      ...(checks === undefined ? {} : { checks }),
      dependsOn,
      allow,
      ...(protect ? { protect } : {}),
      ...(preparation.length > 0 ? { preparation } : {}),
      ...(worker === undefined ? {} : { worker }),
      ...(workerReason === undefined ? {} : { workerReason }),
      createdAt: timestamp,
      approval: undefined,
      review: undefined,
    };
    const sizing = taskSizing(allow, compiled, parsedChecks);
    sizing.warnings.push(...await citedFileWarnings(root, state, state.tasks[id]));
    return { task: { id, ...(feature === undefined ? {} : { feature }), brief, ...(context === undefined ? {} : { context }), ...(checks === undefined ? {} : { checks }), dependsOn, allow, ...(protect ? { protect } : {}), ...(preparation.length > 0 ? { preparation } : {}), ...(worker === undefined ? {} : { worker }), ...(workerReason === undefined ? {} : { workerReason }) }, sizing };
  });
}

export async function updateTask(projectRoot, options = {}) {
  const id = validateTaskId(options.id);
  const by = requireText(options.by, 'update by');
  const reason = requireText(options.reason, 'update reason');
  const root = await canonicalProjectRoot(projectRoot);
  return mutateState(root, async (state) => {
    if (!Object.hasOwn(state.tasks, id)) throw tinyError('TASK_NOT_FOUND', `unknown task: ${id}`);
    const task = state.tasks[id];
    assertOpen(task);
    if (task.review?.verdict === 'accepted') throw tinyError('TASK_ACCEPTED', `task ${id} has been accepted; use task supersede`);
    const fields = TASK_SHAPE_FIELDS.filter((field) => options[field] !== undefined);
    if (fields.length === 0) throw tinyError('INVALID_ARGUMENT', 'task update requires at least one shape field');
    const previous = taskShape(task);
    const updated = { ...previous, ...Object.fromEntries(fields.map((field) => [field, options[field]])) };
    for (const field of ['context', 'checks', 'worker', 'workerReason']) {
      if (updated[field] === '') delete updated[field];
    }
    if (updated.worker === undefined) delete updated.workerReason;
    const shape = normalizeTaskShape(updated);
    assertNoNewReviewAllow(shape.allow, previous.allow);
    assertDependenciesExist(state, id, shape.dependsOn);
    const validated = await validateTaskInputs(root, shape, { refreshPreparation: true });
    const compiled = validated.compiled;
    const parsedChecks = validated.checks;
    if (validated.preparation.length > 0) shape.preparation = validated.preparation;
    else delete shape.preparation;
    if (stableStringify(previous) === stableStringify(shape)) throw tinyError('TASK_UNCHANGED', `task ${id} shape is unchanged`);
    const revision = { revisedAt: nowIso(), by, reason, previous };
    if (task.applied) {
      revision.previous.applied = structuredClone(task.applied);
      delete task.applied;
    }
    for (const field of TASK_SHAPE_FIELDS) {
      if (shape[field] === undefined) delete task[field];
      else task[field] = shape[field];
    }
    task.revisions = [...(task.revisions ?? []), revision];
    return { task: publicTask(task, await inspectTask(root, state, task)), revision: structuredClone(revision), sizing: taskSizing(task.allow, compiled, parsedChecks) };
  });
}

// ---- Re-cut of a registered slice plan (#304). The diff below only reads. The
// update runs under the state lock: it checks everything first, writes the
// registered copies, then saves the state. An error after the copies were
// written restores them (mutateState runs the undo steps), so a failed action
// leaves the files as they were.

const PLAN_FIELDS = ['brief', 'context', 'checks', 'allow', 'protect', 'preparation', 'dependsOn', 'worker'];
const COPY_FIELDS = ['brief', 'context', 'checks'];
const BLOCKING_PLAN_STATUSES = ['closed', 'active'];

const sortedList = (values) => [...(values ?? [])].sort();
const sameList = (left, right) => stableStringify(sortedList(left)) === stableStringify(sortedList(right));

// The bytes of a registered copy, or null when it does not exist yet.
async function registeredCopy(root, path) {
  const absolute = await assertInternalPath(root, path.split('/'), { allowMissing: true });
  try {
    return await readFile(absolute);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

// The checks of a registered copy against the planned ones, per check id: the ids that
// are new or gone, and for a changed check each field with its old and new value. Null
// when either text is not a checks manifest; the copy digest then says only that it differs.
function checkManifestDetail(storedText, plannedText) {
  const manifest = (text) => {
    try {
      const value = JSON.parse(text);
      return Array.isArray(value?.checks) ? value : null;
    } catch {
      return null;
    }
  };
  const stored = storedText === null ? { checks: [] } : manifest(storedText);
  const planned = manifest(plannedText);
  if (stored === null || planned === null) return null;
  const byId = (value) => new Map(value.checks.map((check) => [check.id, check]));
  const before = byId(stored);
  const after = byId(planned);
  const changed = [];
  for (const id of [...after.keys()].filter((key) => before.has(key)).sort()) {
    const fields = [...new Set([...Object.keys(before.get(id)), ...Object.keys(after.get(id))])].filter((key) => key !== 'id').sort()
      .filter((key) => stableStringify(before.get(id)[key] ?? null) !== stableStringify(after.get(id)[key] ?? null))
      .map((key) => ({ field: key, from: before.get(id)[key] ?? null, to: after.get(id)[key] ?? null }));
    if (fields.length > 0) changed.push({ id, fields });
  }
  const mounts = stableStringify(stored.dependencyMounts ?? null) === stableStringify(planned.dependencyMounts ?? null)
    ? null
    : { from: stored.dependencyMounts ?? null, to: planned.dependencyMounts ?? null };
  return {
    added: [...after.keys()].filter((key) => !before.has(key)).sort(),
    removed: [...before.keys()].filter((key) => !after.has(key)).sort(),
    changed,
    ...(mounts === null ? {} : { dependencyMounts: mounts }),
  };
}

// The fields of one task that differ from its slice. An accepted task is compared on
// its own brief, context, checks, allowed paths, own protect entries, dependsOn and
// worker only: the preparation list of the whole change is not a reason to name it.
async function taskPlanChanges(root, task, item, source, accepted, preparationPaths) {
  const changes = {};
  for (const key of COPY_FIELDS) {
    const storedPath = task[key];
    const stored = storedPath === undefined ? null : await registeredCopy(root, storedPath);
    const from = stored === null ? null : sha256(stored);
    const to = sha256(source[key].text);
    if (storedPath === item[key] && from === to) continue;
    const detail = key === 'checks' ? checkManifestDetail(stored === null ? null : stored.toString('utf8'), source.checks.text) : undefined;
    changes[key] = { path: item[key], ...(storedPath === item[key] ? {} : { registered: storedPath ?? null }), source: source[key].path, from, to, ...(detail === undefined ? {} : { detail }) };
  }
  if (!sameList(task.allow, item.allow)) changes.allow = { from: sortedList(task.allow), to: sortedList(item.allow) };
  const storedProtect = task.protect ?? [];
  const plannedProtect = item.protect ?? [];
  if (accepted) {
    // A slice's own protect entries are also preparation paths, so they are told apart by what is missing or dropped.
    const missingOwn = source.protect.filter((path) => !storedProtect.includes(path));
    const dropped = storedProtect.filter((path) => !plannedProtect.includes(path) && !preparationPaths.has(path));
    if (missingOwn.length > 0 || dropped.length > 0) changes.protect = { from: sortedList(storedProtect), to: sortedList(plannedProtect) };
  } else {
    if (!sameList(storedProtect, plannedProtect)) changes.protect = { from: sortedList(storedProtect), to: sortedList(plannedProtect) };
    // An open task binds the preparation list of the change. A file added or removed is listed, so a new
    // file never stays unseen. Changed bytes of a file are not listed: the approval goes stale and
    // task approve binds the new bytes, as it always did.
    const stored = (task.preparation ?? []).map((entry) => entry.path);
    const planned = (item.preparation ?? []).map((entry) => entry.path);
    const added = planned.filter((path) => !stored.includes(path)).sort();
    const removed = stored.filter((path) => !planned.includes(path)).sort();
    if (added.length > 0 || removed.length > 0) changes.preparation = { added, removed };
  }
  if (!sameList(task.dependsOn, item.dependsOn)) changes.dependsOn = { from: sortedList(task.dependsOn), to: sortedList(item.dependsOn) };
  if (item.worker !== undefined && (task.worker !== item.worker || (task.workerReason ?? null) !== (item.workerReason ?? null))) {
    changes.worker = {
      from: { worker: task.worker ?? null, workerReason: task.workerReason ?? null },
      to: { worker: item.worker, workerReason: item.workerReason ?? null },
    };
  }
  return changes;
}

// The shape a planned slice gives its task. A worker the slice does not name stays as the operator chose it.
function planShape(item, existing) {
  return normalizeTaskShape({
    brief: item.brief,
    context: item.context,
    checks: item.checks,
    dependsOn: item.dependsOn,
    allow: item.allow,
    protect: item.protect,
    preparation: item.preparation,
    worker: item.worker ?? existing?.worker,
    workerReason: item.worker !== undefined ? item.workerReason : existing?.workerReason,
  });
}

const openDependents = (state, id) => Object.values(state.tasks).filter((other) => !other.closure && other.dependsOn.includes(id)).map((other) => other.id).sort();

// `task supersede` is named only when it would be accepted: it refuses a current
// acceptance and a task that open tasks still wait for.
async function replaceAccepted(root, state, task, prefix) {
  if ((await inspectTask(root, state, task)).status === 'accepted') return { message: `${prefix}; further work for it needs a slice with a new id`, command: null };
  const waiting = openDependents(state, task.id);
  if (waiting.length > 0) return { message: `${prefix}; it cannot be superseded while ${waiting.join(', ')} wait for it`, command: null };
  // NEW_ID must be a registered task of the plan: supersede is refused before that.
  return { message: `${prefix}; to replace it, supersede it once its successor NEW_ID is registered`, command: `tinysdd task supersede --id ${task.id} --with NEW_ID --by OPERATOR --reason TEXT` };
}

// Read-only. `plan` is the registration plan of the change; `sources` maps each
// slice id to its brief, context and checks text and its own protect entries.
// Returns the open tasks to renew, the tasks named but not renewed, the planned
// slices that are not registered yet, and the digest of that list.
export async function planRegistrationDiff(projectRoot, state, { feature, plan, sources }) {
  const root = await canonicalProjectRoot(projectRoot);
  const planned = new Set(plan.map((item) => item.id));
  const preparationPaths = new Set(plan.flatMap((item) => item.preparation.map((entry) => entry.path)));
  const updates = [];
  const named = [];
  const news = [];
  const alreadyRegistered = [];
  for (const item of plan) {
    const task = state.tasks[item.id];
    if (!task) {
      news.push(item.id);
      continue;
    }
    if ((task.feature ?? null) !== feature) throw tinyError('CHANGE_TASK_CONFLICT', `task ${item.id} already exists and belongs to ${task.feature === undefined ? 'no feature' : `feature ${task.feature}`}, not ${feature}; nothing was written`, { taskId: item.id, feature: task.feature ?? null });
    alreadyRegistered.push(item.id);
    if (task.closure) {
      named.push({ id: item.id, status: 'closed', message: `planned slice ${item.id} is ${closureLabel(task)}; a closed task keeps its id, so the slice needs a new id`, command: null });
      continue;
    }
    const accepted = task.review?.verdict === 'accepted';
    const changes = await taskPlanChanges(root, task, item, sources.get(item.id), accepted, preparationPaths);
    if (Object.keys(changes).length === 0) continue;
    const fields = PLAN_FIELDS.filter((field) => changes[field] !== undefined);
    if (accepted) {
      named.push({ id: item.id, status: 'accepted', fields, changes, ...await replaceAccepted(root, state, task, 'accepted: it keeps its acceptance and is not renewed') });
      continue;
    }
    // The applied files of a run that is not accepted stay in the project when the task is renewed.
    updates.push({ id: item.id, status: 'open', fields, changes, ...(task.applied ? { applied: { runId: task.applied.runId, files: task.applied.files.length } } : {}) });
    for (const launch of await runningLaunches(root, undefined, { taskId: item.id })) {
      named.push({ id: item.id, status: 'active', launch: launch.id, message: `a worker launch ${launch.id} of task ${item.id} is still running; it is refused until it stops`, command: `tinysdd worker stop --id ${launch.id}` });
    }
  }
  for (const task of Object.values(state.tasks)) {
    if (task.feature !== feature || task.closure || planned.has(task.id)) continue;
    const accepted = task.review?.verdict === 'accepted';
    const gone = `no longer in the plan of ${feature}`;
    const waiting = openDependents(state, task.id);
    // The printed command is one the CLI accepts at that moment, or the text says what comes first.
    // --update changes only planned tasks: a removed task that waits has to be closed by hand first.
    const removedWaiting = waiting.filter((other) => !planned.has(other));
    const firstSteps = [removedWaiting.length < waiting.length ? '--update' : null, removedWaiting.length > 0 ? `closing ${removedWaiting.join(', ')}` : null].filter(Boolean);
    const after = waiting.length > 0 ? `after ${firstSteps.join(' and ')}, ` : '';
    const blocked = waiting.length > 0 ? ` (${waiting.join(', ')} wait for it until then)` : '';
    let outcome;
    if (accepted && (await inspectTask(root, state, task)).status === 'accepted') {
      outcome = { message: `${gone}; it is accepted, and an accepted task cannot be closed or superseded while its acceptance is current`, command: null };
    } else if (accepted) {
      outcome = { message: `${gone}; ${after}supersede it with a task of the plan${blocked}: tinysdd task supersede --id ${task.id} --with SUCCESSOR --by OPERATOR --reason TEXT`, command: null };
    } else if (waiting.length > 0) {
      outcome = { message: `${gone}; ${after}close it: tinysdd task close --id ${task.id} --by OPERATOR --reason TEXT${blocked}`, command: null };
    } else {
      outcome = { message: gone, command: `tinysdd task close --id ${task.id} --by OPERATOR --reason TEXT` };
    }
    named.push({ id: task.id, status: 'removed', accepted, ...outcome });
  }
  const list = {
    feature,
    updates: updates.map(({ id, fields, changes }) => ({ id, fields, changes })),
    named: named.map(({ id, status, fields, changes, launch }) => ({ id, status, fields: fields ?? [], changes: changes ?? null, launch: launch ?? null })),
    news: news.slice().sort(),
  };
  const empty = updates.length === 0 && named.length === 0 && news.length === 0;
  return { updates, named, news, alreadyRegistered, digest: empty ? null : digestJson(list) };
}

// The ids in an order where every dependency inside the set comes before the task that waits for it.
function dependenciesFirst(ids, dependsOnOf) {
  const wanted = new Set(ids);
  const visited = new Set();
  const order = [];
  const visit = (id) => {
    if (visited.has(id)) return;
    visited.add(id);
    for (const dependency of dependsOnOf(id) ?? []) if (wanted.has(dependency)) visit(dependency);
    order.push(id);
  };
  for (const id of ids) visit(id);
  return order;
}

export function assertPlanGraph(graph, touched) {
  for (const id of touched) {
    for (const dependency of graph.get(id).dependsOn) {
      if (dependency === id) throw tinyError('DEPENDENCY_CYCLE', `task ${id} cannot depend on itself`);
      const target = graph.get(dependency);
      if (!target) throw tinyError('DEPENDENCY_NOT_FOUND', `task ${id} depends on ${dependency}, which is not registered`, { taskId: id, dependency });
      if (target.closed) throw tinyError('DEPENDENCY_CLOSED', `task ${id} depends on ${dependency}, which is ${target.label}`, { taskId: id, dependency });
    }
  }
  // Depth-first search over the whole final graph, so a cycle through untouched tasks is found too.
  const done = new Set();
  const visit = (id, path) => {
    if (done.has(id)) return;
    if (path.includes(id)) throw tinyError('DEPENDENCY_CYCLE', `dependency cycle in the plan: ${[...path.slice(path.indexOf(id)), id].join(' -> ')}`, { cycle: [...path.slice(path.indexOf(id)), id] });
    for (const dependency of graph.get(id)?.dependsOn ?? []) visit(dependency, [...path, id]);
    done.add(id);
  };
  for (const id of touched) visit(id, []);
}

// Renew the open tasks the plan changed and register its new slices, in one
// action. Nothing is written unless the digest equals the list the operator saw
// and every check passes; the registered copies go first, the state last.
export async function applyPlanUpdate(projectRoot, options = {}) {
  const { feature, plan, sources, by, reason } = options;
  const digest = options.digest ?? null;
  const root = await canonicalProjectRoot(projectRoot);
  const items = new Map(plan.map((item) => [item.id, item]));
  return mutateState(root, async (state, _info, onUndo) => {
    const diff = await planRegistrationDiff(root, state, { feature, plan, sources });
    const blocking = diff.named.filter((item) => BLOCKING_PLAN_STATUSES.includes(item.status));
    const closed = blocking.find((item) => item.status === 'closed');
    if (closed) throw tinyError('CHANGE_TASK_CLOSED', `${closed.message}; nothing was written`, { taskId: closed.id, blocking: blocking.map(({ id, status }) => ({ id, status })) });
    const running = blocking.find((item) => item.status === 'active');
    if (running) throw tinyError('WORKER_LAUNCH_RUNNING', `${running.message}; nothing was written. Stop it with tinysdd worker stop --id ${running.launch}, then run the update again`, { taskId: running.id, launches: blocking.filter((item) => item.status === 'active').map((item) => item.launch) });
    if (digest !== diff.digest) {
      throw tinyError('CHANGE_REGISTER_DIGEST_MISMATCH', `the plan differences of ${feature} are now digest ${diff.digest ?? 'none'}, not ${digest ?? 'none'}; review them with change register and pass that digest`, { expected: digest, actual: diff.digest });
    }
    const touched = [...diff.updates.map((item) => item.id), ...diff.news];
    const shapes = new Map(touched.map((id) => [id, planShape(items.get(id), state.tasks[id])]));
    const graph = new Map(Object.entries(state.tasks).map(([id, task]) => [id, { dependsOn: task.dependsOn, closed: Boolean(task.closure), label: task.closure ? closureLabel(task) : '' }]));
    for (const id of touched) graph.set(id, { dependsOn: shapes.get(id).dependsOn, closed: false, label: '' });
    assertPlanGraph(graph, touched);
    for (const update of diff.updates) assertNoNewReviewAllow(shapes.get(update.id).allow, state.tasks[update.id].allow);
    for (const id of diff.news) assertNoNewReviewAllow(shapes.get(id).allow);
    await assertInternalPath(root, ['.tinysdd', 'tasks'], { allowMissing: true });
    const writes = [
      ...diff.updates.flatMap((update) => COPY_FIELDS.filter((key) => update.changes[key]).map((key) => ({ path: items.get(update.id)[key], text: sources.get(update.id)[key].text }))),
      ...diff.news.flatMap((id) => COPY_FIELDS.map((key) => ({ path: items.get(id)[key], text: sources.get(id)[key].text }))),
    ];
    for (const write of writes) {
      const absolute = join(root, ...write.path.split('/'));
      const previous = await readFile(absolute).catch((error) => {
        if (error?.code === 'ENOENT') return null;
        throw tinyError('WRITE_FAILED', `could not read ${write.path} before replacing it (${error?.code ?? 'error'}); nothing after it was written`, { path: write.path });
      });
      if (previous !== null && sha256(previous) === sha256(write.text)) continue;
      onUndo(async () => {
        if (previous === null) await rm(absolute, { force: true });
        else await atomicWriteFile(absolute, previous);
      });
      await atomicWriteFile(absolute, write.text);
    }
    const timestamp = nowIso();
    const warnings = [];
    for (const update of diff.updates) {
      const task = state.tasks[update.id];
      const shape = shapes.get(update.id);
      if (task.applied) warnings.push({ taskId: update.id, message: `task ${update.id}: its applied files of run ${task.applied.runId} (${task.applied.files.length} file(s)) are still in the project; the renewal does not revert them` });
      const validated = await validateTaskInputs(root, shape);
      if (validated.preparation.length > 0) shape.preparation = validated.preparation;
      else delete shape.preparation;
      const previous = taskShape(task);
      const revision = { revisedAt: timestamp, by, reason, previous };
      if (task.applied) {
        revision.previous.applied = structuredClone(task.applied);
        delete task.applied;
      }
      for (const field of TASK_SHAPE_FIELDS) {
        if (shape[field] === undefined) delete task[field];
        else task[field] = shape[field];
      }
      task.revisions = [...(task.revisions ?? []), revision];
      // The approval bound the previous shape and bytes; the operator approves the renewed task again.
      delete task.approval;
      const sizing = taskSizing(shape.allow, validated.compiled, validated.checks);
      sizing.warnings.push(...await citedFileWarnings(root, state, task));
      for (const message of sizing.warnings) warnings.push({ taskId: update.id, message });
    }
    for (const id of diff.news) {
      const shape = shapes.get(id);
      const validated = await validateTaskInputs(root, shape);
      if (validated.preparation.length > 0) shape.preparation = validated.preparation;
      else delete shape.preparation;
      state.tasks[id] = { id, feature, ...shape, createdAt: timestamp, approval: undefined, review: undefined };
      const sizing = taskSizing(shape.allow, validated.compiled, validated.checks);
      sizing.warnings.push(...await citedFileWarnings(root, state, state.tasks[id]));
      for (const message of sizing.warnings) warnings.push({ taskId: id, message });
    }
    // Every planned task that still needs an approval, also one an earlier run without --update registered.
    // A task needs an approval when it has none or the one it has is stale (a blocked task can be stale too).
    const pending = [];
    for (const item of plan) {
      const task = state.tasks[item.id];
      if (task.closure || task.review?.verdict === 'accepted') continue;
      if (!task.approval || !(await inspectTask(root, state, task)).approvalFresh) pending.push(item.id);
    }
    const approvalOrder = dependenciesFirst(pending, (id) => state.tasks[id].dependsOn);
    return {
      updated: diff.updates.map((item) => item.id),
      registered: diff.news,
      alreadyRegistered: diff.alreadyRegistered,
      approvalOrder,
      stillDiffering: diff.named.filter((item) => item.status === 'accepted'),
      digest,
      warnings,
    };
  });
}

export async function approveTask(projectRoot, options = {}) {
  const id = validateTaskId(options.id);
  const by = requireText(options.by, 'approval by');
  const reason = requireText(options.reason, 'approval reason');
  const root = await canonicalProjectRoot(projectRoot);
  return mutateState(root, async (state) => {
    if (!Object.hasOwn(state.tasks, id)) throw tinyError('TASK_NOT_FOUND', `unknown task: ${id}`);
    const task = state.tasks[id];
    assertOpen(task);
    const status = await inspectTask(root, state, task);
    if (status.blockedBy.length > 0) throw tinyError('PREREQUISITES_NOT_ACCEPTED', `task ${id} is blocked by: ${status.blockedBy.join(', ')}`);
    const briefDigest = await digestProjectFile(root, task.brief, taskBriefOptions()).catch(() => { throw tinyError('BRIEF_MISSING', `brief is missing: ${task.brief}`); });
    const compiled = task.context
      ? await compileApprovedContext(root, task).catch((error) => {
        if (error?.code === 'ENOENT' || error?.code === 'PATH_NOT_FOUND') throw tinyError('CONTEXT_MISSING', `context manifest is missing: ${task.context}`);
        throw error;
      })
      : null;
    const contextDigest = compiled ? compiled.sha256 : null;
    let checksDigest = null;
    let parsedChecks = null;
    if (task.checks) {
      let checksText;
      try {
        checksText = await readProjectFile(root, task.checks, taskBriefOptions());
      } catch {
        throw tinyError('CHECKS_MISSING', `checks manifest is missing: ${task.checks}`);
      }
      parsedChecks = parseChecksManifest(checksText);
      checksDigest = sha256(checksText);
    }
    const dependencyAcceptances = {};
    for (const dependency of task.dependsOn) {
      const dependencyState = await inspectTask(root, state, state.tasks[dependency]);
      if (!dependencyState.acceptanceDigest) throw tinyError('PREREQUISITES_NOT_ACCEPTED', `dependency is not accepted: ${dependency}`);
      dependencyAcceptances[dependency] = dependencyState.acceptanceDigest;
    }
    if (task.preparation) {
      const refreshed = await validateTaskInputs(root, {
        brief: task.brief,
        context: task.context,
        checks: task.checks,
        allow: task.allow,
        protect: task.protect,
        preparation: task.preparation,
      }, { refreshPreparation: true });
      task.preparation = refreshed.preparation;
    }
    const protectDigest = await protectedFilesDigest(root, task.protect);
    const approvedAt = nowIso();
    const preparationDigest = await preparationFilesDigest(root, task.preparation);
    const approvalBase = { taskId: id, briefDigest, context: task.context ?? null, contextDigest, checks: task.checks ?? null, checksDigest, protect: task.protect ?? null, protectDigest, preparation: task.preparation ?? null, preparationDigest, dependsOn: [...task.dependsOn], allow: [...task.allow], ...(task.worker === undefined ? {} : { worker: task.worker }), dependencyAcceptances, by, reason, approvedAt };
    task.approval = { ...approvalBase, approvalDigest: digestJson(approvalBase) };
    const sizing = taskSizing(task.allow, compiled, parsedChecks);
    // The previous approval matched moved excerpts; this one binds the recorded lines.
    for (const shift of status.contextShifts ?? []) {
      sizing.warnings.push(`cited range ${shift.path}:${shift.from.join('-')} now sits at ${shift.to.join('-')}; this approval binds the recorded lines ${shift.from.join('-')}, so update the context manifest if they are no longer the intended excerpt`);
    }
    return { task: publicTask(task, await inspectTask(root, state, task)), sizing };
  });
}

// close and supersede share one transition: a terminal status that needs no
// approval, is refused while open tasks depend on it, and discards no acceptance.
async function retireTask(projectRoot, options, kind) {
  const id = validateTaskId(options.id);
  const by = requireText(options.by, 'closure by');
  const reason = requireText(options.reason, 'closure reason');
  const successors = kind === 'superseded' ? parseIds(options.with, 'with') : [];
  if (kind === 'superseded' && successors.length === 0) throw tinyError('INVALID_ARGUMENT', 'supersede requires at least one successor task (--with)');
  const root = await canonicalProjectRoot(projectRoot);
  return mutateState(root, async (state) => {
    if (!Object.hasOwn(state.tasks, id)) throw tinyError('TASK_NOT_FOUND', `unknown task: ${id}`);
    const task = state.tasks[id];
    assertOpen(task);
    for (const successor of successors) {
      if (successor === id) throw tinyError('INVALID_ARGUMENT', `task ${id} cannot supersede itself`);
      if (!Object.hasOwn(state.tasks, successor)) throw tinyError('TASK_NOT_FOUND', `unknown successor task: ${successor}`);
      assertOpen(state.tasks[successor]);
    }
    if ((await inspectTask(root, state, task)).status === 'accepted') {
      throw tinyError('TASK_ACCEPTED', `task ${id} is accepted; closing it would discard a current acceptance`);
    }
    const dependents = Object.values(state.tasks).filter((other) => !other.closure && other.dependsOn.includes(id)).map((other) => other.id).sort();
    if (dependents.length > 0) throw tinyError('TASK_HAS_DEPENDENTS', `task ${id} is still required by open tasks: ${dependents.join(', ')}`, { dependents });
    task.closure = { kind, by, reason, closedAt: nowIso(), ...(kind === 'superseded' ? { supersededBy: successors } : {}) };
    return { task: publicTask(task, await inspectTask(root, state, task)) };
  });
}

export function closeTask(projectRoot, options = {}) {
  return retireTask(projectRoot, options, 'closed');
}

export function supersedeTask(projectRoot, options = {}) {
  return retireTask(projectRoot, options, 'superseded');
}

// A run's artifacts are controller evidence; anything unsafe or unreadable in
// them reads as a missing or malformed run, never as something to follow.
async function runArtifactPath(root, runId, segments, { allowMissing = false, requireDirectory = false, code = 'RUN_NOT_FOUND' } = {}) {
  try {
    return await assertInternalPath(root, ['.tinysdd', 'runs', runId, ...segments], { allowMissing, requireDirectory });
  } catch (error) {
    if (['PATH_NOT_FOUND', 'SYMLINK_PATH', 'INVALID_PATH'].includes(error?.code)) {
      throw tinyError(code, `run ${runId} is missing or not a plain directory tree: ${segments.join('/') || runId}`, { runId });
    }
    throw error;
  }
}

async function loadRunResult(root, runId) {
  const file = await runArtifactPath(root, runId, ['result.json']);
  const read = await readJsonFile(file, { code: 'RUN_MALFORMED' });
  if (!read) throw tinyError('RUN_NOT_FOUND', `run ${runId} has no result.json`, { runId });
  return assertPlainObject(read.value, 'RUN_MALFORMED', `run ${runId} result`);
}

async function assertFinalRunApproval(root, task, finalRun) {
  const file = await runArtifactPath(root, finalRun.id, ['packet.json'], { code: 'RUN_MALFORMED' });
  const read = await readJsonFile(file, { code: 'RUN_MALFORMED' });
  if (!read) throw tinyError('RUN_MALFORMED', `run ${finalRun.id} has no packet.json`, { runId: finalRun.id });
  const packet = assertPlainObject(read.value, 'RUN_MALFORMED', `run ${finalRun.id} packet`);
  const runApproval = packet.approval;
  const runApprovalDigest = runApproval && typeof runApproval === 'object' && !Array.isArray(runApproval)
    ? runApproval.approvalDigest
    : undefined;
  const currentApprovalDigest = task.approval?.approvalDigest;
  const isDigest = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
  if (!isDigest(runApprovalDigest) || !isDigest(currentApprovalDigest) || runApprovalDigest !== currentApprovalDigest) {
    throw tinyError(
      'RUN_APPROVAL_MISMATCH',
      `run ${finalRun.id} approval digest ${runApprovalDigest ?? '(missing)'} does not match current task ${task.id} approval digest ${currentApprovalDigest ?? '(missing)'}; dispatch a fresh run before applying`,
      {
        runId: finalRun.id,
        runApprovalDigest: runApprovalDigest ?? null,
        currentApprovalDigest: currentApprovalDigest ?? null,
      },
    );
  }
  if (task.checks) {
    const checksText = await readProjectFile(root, task.checks, taskBriefOptions());
    const packetDigest = packet.checks?.sha256;
    if (packetDigest !== sha256(checksText) || packetDigest !== task.approval.checksDigest) {
      throw tinyError('RUN_APPROVAL_MISMATCH', `run ${finalRun.id} checks content does not match the approved task checks`, { runId: finalRun.id });
    }
  }
}

// Follows result.baseRun.id parents the way the worker does when it builds a
// revision. Returns the runs earliest first: the root's workspace-before is the
// project state the lineage started from, the last run's workspace-after is the
// candidate.
async function loadApplyLineage(root, task, runId) {
  const newestFirst = [];
  const seen = new Set();
  const dependencyMounts = await taskDependencyMounts(root, task);
  const filesystemAliases = await detectFilesystemAliases(root);
  const { caseInsensitive, unicodeInsensitive } = filesystemAliases;
  let currentId = runId;
  while (currentId !== undefined) {
    if (seen.has(currentId)) throw tinyError('RUN_MALFORMED', 'base run lineage contains a cycle', { runId: currentId });
    seen.add(currentId);
    if (seen.size > MAX_APPLY_LINEAGE) throw tinyError('RUN_MALFORMED', 'base run lineage exceeds the supported depth', { runId });
    const result = await loadRunResult(root, currentId);
    if (result.taskId !== task.id) throw tinyError('RUN_TASK_MISMATCH', `run ${currentId} belongs to task ${result.taskId ?? '(none)'}, not ${task.id}`, { runId: currentId, taskId: result.taskId });
    if (result.baselineRun !== undefined) throw tinyError('RUN_IS_REPLAY', `run ${currentId} is a benchmark replay and is never applied`, { runId: currentId });
    if (newestFirst.length === 0 && result.outcome !== 'completed') {
      throw tinyError('RUN_INCOMPLETE', `run ${currentId} ended with outcome ${result.outcome}; only a completed run is applied`, { runId: currentId, outcome: result.outcome });
    }
    if (!Array.isArray(result.scopeViolations) || !Array.isArray(result.changedPaths)) throw tinyError('RUN_MALFORMED', `run ${currentId} result lacks changedPaths or scopeViolations`, { runId: currentId });
    if (result.scopeViolations.length > 0) {
      throw tinyError('RUN_SCOPE_VIOLATION', `run ${currentId} contains a retained boundary violation`, { runId: currentId, paths: result.scopeViolations.map((violation) => violation?.path) });
    }
    const before = await snapshotRunWorkspace(root, currentId, 'workspace-before');
    const after = await snapshotRunWorkspace(root, currentId, 'workspace-after');
    const recordedBefore = await readRunSnapshot(root, currentId, 'before-snapshot.json');
    const recordedAfter = await readRunSnapshot(root, currentId, 'after-snapshot.json');
    if (stableStringify(recordedBefore) !== stableStringify(before) || stableStringify(recordedAfter) !== stableStringify(after)) {
      throw tinyError('RUN_MALFORMED', `run ${currentId} retained snapshots do not match workspace evidence`, { runId: currentId });
    }
    const actual = runSnapshotChanges(before, after);
    const claimedEntries = result.changedPaths.map((change) => {
      if (!change || typeof change.path !== 'string' || typeof change.change !== 'string') throw tinyError('RUN_MALFORMED', `run ${currentId} has an invalid changed path`, { runId: currentId });
      return change;
    });
    const actualShape = actual.map(({ path, change }) => ({ path, change }));
    const claimed = claimedEntries.map(({ path, change }) => ({ path, change }));
    claimed.sort((left, right) => left.path.localeCompare(right.path));
    actualShape.sort((left, right) => left.path.localeCompare(right.path));
    const claimedIdentity = [...claimedEntries].sort((left, right) => left.path.localeCompare(right.path));
    const actualIdentity = [...actual].sort((left, right) => left.path.localeCompare(right.path));
    if (stableStringify(claimedIdentity) !== stableStringify(actualIdentity)) {
      throw tinyError('RUN_MALFORMED', `run ${currentId} changedPaths identities do not match retained workspace evidence`, { runId: currentId, claimed: claimedIdentity, actual: actualIdentity });
    }
    if (stableStringify(claimed) !== stableStringify(actualShape)) {
      throw tinyError('RUN_MALFORMED', `run ${currentId} changedPaths does not match retained workspace evidence`, { runId: currentId, claimed, actual: actualShape });
    }
    if (!result.fileScope || result.fileScope.mode !== 'ordinary-create-modify' || result.fileScope.ordinaryCreateModify !== true || result.fileScope.deletions !== false || !Array.isArray(result.fileScope.actualPaths)) {
      throw tinyError('RUN_MALFORMED', `run ${currentId} lacks complete file-scope evidence`, { runId: currentId });
    }
    if (result.fileScope.actualPaths.some((path) => typeof path !== 'string' || observedPathError(path)) || new Set(result.fileScope.actualPaths).size !== result.fileScope.actualPaths.length) {
      throw tinyError('RUN_MALFORMED', `run ${currentId} fileScope actualPaths are not a unique canonical inventory`, { runId: currentId });
    }
    if (stableStringify([...new Set(result.fileScope.actualPaths)].sort()) !== stableStringify(actualShape.map(({ path }) => path).sort())) {
      throw tinyError('RUN_MALFORMED', `run ${currentId} fileScope actualPaths does not match retained workspace evidence`, { runId: currentId });
    }
    const preparation = task.preparation ?? [];
    const violations = actual.map((change) => classifyFileScopeChange(change, {
      protectedPaths: task.protect ?? [],
      preparationPaths: preparationPaths(preparation),
      dependencyMounts,
      caseInsensitive,
      unicodeInsensitive,
      filesystemAliases,
    })).filter(Boolean);
    if (violations.length > 0) {
      throw tinyError('RUN_SCOPE_VIOLATION', `run ${currentId} contains ineligible candidate changes`, { runId: currentId, paths: violations.map((violation) => violation.path), violations });
    }
    newestFirst.push({ id: currentId, result });
    const parentId = result.baseRun?.id;
    if (parentId === undefined || parentId === null) break;
    if (typeof parentId !== 'string' || !RUN_ID_PATTERN.test(parentId)) throw tinyError('RUN_MALFORMED', `run ${currentId} has an invalid base run id`, { runId: currentId });
    currentId = parentId;
  }
  return newestFirst.reverse();
}

async function readBoundedRegularBytes(absolute, maxBytes, { expectedInfo = null } = {}) {
  let handle;
  try {
    handle = await open(absolute, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | (fsConstants.O_NOFOLLOW ?? 0));
    const opened = await handle.stat();
    if (!opened.isFile() || (expectedInfo && (opened.ino !== expectedInfo.ino || opened.dev !== expectedInfo.dev))) {
      throw tinyError('RUN_MALFORMED', `regular file changed while being read: ${absolute}`);
    }
    const chunks = [];
    const buffer = Buffer.alloc(64 * 1024);
    let bytes = 0;
    while (true) {
      const read = await handle.read(buffer, 0, buffer.length, null);
      if (read.bytesRead === 0) break;
      bytes += read.bytesRead;
      if (bytes > maxBytes) throw tinyError('RUN_MALFORMED', `regular file exceeds the bounded read limit: ${absolute}`);
      chunks.push(Buffer.from(buffer.subarray(0, read.bytesRead)));
    }
    return { bytes: Buffer.concat(chunks, bytes) };
  } catch (error) {
    if (error?.code === 'ELOOP') throw tinyError('SYMLINK_PATH', `symlinked paths are not allowed: ${absolute}`);
    throw error;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function readRegularFile(absolute) {
  let info;
  try {
    info = await lstat(absolute);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
  if (info.isSymbolicLink()) throw tinyError('SYMLINK_PATH', `symlinked paths are not allowed: ${absolute}`);
  if (!info.isFile()) throw tinyError('INVALID_FILE', `not a regular file: ${absolute}`);
  const read = await readBoundedRegularBytes(absolute, MAX_RUN_SNAPSHOT_BYTES, { expectedInfo: info });
  return { bytes: read.bytes, mode: info.mode & 0o777 };
}

async function readRunFile(root, runId, workspace, path) {
  const absolute = await runArtifactPath(root, runId, [workspace, ...path.split('/')], { allowMissing: true, code: 'RUN_MALFORMED' });
  try {
    return await readRegularFile(absolute);
  } catch (error) {
    if (['SYMLINK_PATH', 'INVALID_FILE'].includes(error?.code)) throw tinyError('RUN_MALFORMED', `run ${runId} ${workspace}/${path} is not a regular file`, { runId, path });
    throw error;
  }
}

async function hashRunWorkspaceFile(absolute, runId, path, expectedInfo, maxBytes) {
  let handle;
  try {
    handle = await open(absolute, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | (fsConstants.O_NOFOLLOW ?? 0));
    const opened = await handle.stat();
    if (!opened.isFile() || opened.ino !== expectedInfo.ino || opened.dev !== expectedInfo.dev) {
      throw tinyError('RUN_MALFORMED', `run ${runId} workspace/${path} changed while being read`, { runId, path });
    }
    const hash = createHash('sha256');
    const buffer = Buffer.alloc(64 * 1024);
    let bytes = 0;
    while (true) {
      const read = await handle.read(buffer, 0, buffer.length, null);
      if (read.bytesRead === 0) break;
      bytes += read.bytesRead;
      if (bytes > maxBytes) throw tinyError('RUN_MALFORMED', `run ${runId} workspace snapshot exceeds the byte limit`, { runId });
      hash.update(buffer.subarray(0, read.bytesRead));
    }
    return { sha256: hash.digest('hex'), size: bytes };
  } catch (error) {
    if (error?.code === 'ELOOP') throw tinyError('RUN_MALFORMED', `run ${runId} workspace/${path} is not a regular file`, { runId, path });
    throw error;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function snapshotRunWorkspace(root, runId, workspace) {
  const directory = await runArtifactPath(root, runId, [workspace], { requireDirectory: true, code: 'RUN_MALFORMED' });
  const snapshot = Object.create(null);
  let entriesSeen = 0;
  let bytesSeen = 0;
  async function visit(current, prefix = '') {
    const entries = await readdir(current, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (++entriesSeen > MAX_RUN_SNAPSHOT_ENTRIES) throw tinyError('RUN_MALFORMED', `run ${runId} workspace snapshot exceeds the entry limit`, { runId });
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = join(current, entry.name);
      const info = await lstat(absolute);
      if (info.isSymbolicLink()) snapshot[path] = { kind: 'symlink', sha256: null, size: null, target: await readlink(absolute) };
      else if (info.isDirectory()) {
        snapshot[path] = { kind: 'directory', sha256: null, size: null };
        await visit(absolute, path);
      } else if (info.isFile()) {
        if (info.size > MAX_RUN_SNAPSHOT_BYTES || bytesSeen > MAX_RUN_SNAPSHOT_BYTES - info.size) {
          throw tinyError('RUN_MALFORMED', `run ${runId} workspace snapshot exceeds the byte limit`, { runId });
        }
        const hashed = await hashRunWorkspaceFile(absolute, runId, path, info, MAX_RUN_SNAPSHOT_BYTES - bytesSeen);
        bytesSeen += hashed.size;
        if (bytesSeen > MAX_RUN_SNAPSHOT_BYTES) throw tinyError('RUN_MALFORMED', `run ${runId} workspace snapshot exceeds the byte limit`, { runId });
        snapshot[path] = { kind: 'file', sha256: hashed.sha256, size: hashed.size };
      } else snapshot[path] = { kind: 'other', sha256: null, size: null };
    }
  }
  await visit(directory);
  return snapshot;
}

async function readRunSnapshot(root, runId, name) {
  const path = await runArtifactPath(root, runId, [name], { code: 'RUN_MALFORMED' });
  const info = await lstat(path);
  if (info.size > MAX_RUN_SNAPSHOT_BYTES) throw tinyError('RUN_MALFORMED', `run ${runId} ${name} exceeds the retained snapshot limit`, { runId });
  let value;
  try {
    const read = await readBoundedRegularBytes(path, MAX_RUN_SNAPSHOT_BYTES, { expectedInfo: info });
    value = JSON.parse(read.bytes.toString('utf8'));
  } catch {
    throw tinyError('RUN_MALFORMED', `run ${runId} ${name} is malformed`, { runId });
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > MAX_RUN_SNAPSHOT_ENTRIES) {
    throw tinyError('RUN_MALFORMED', `run ${runId} ${name} is not a bounded snapshot object`, { runId });
  }
  return value;
}

function runSnapshotChanges(before, after) {
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const beforeDescendants = new Set();
  const afterDescendants = new Set();
  for (const path of Object.keys(before)) {
    const parts = path.split('/');
    for (let index = 1; index < parts.length; index += 1) beforeDescendants.add(parts.slice(0, index).join('/'));
  }
  for (const path of Object.keys(after)) {
    const parts = path.split('/');
    for (let index = 1; index < parts.length; index += 1) afterDescendants.add(parts.slice(0, index).join('/'));
  }
  return paths.flatMap((path) => {
    const oldValue = before[path];
    const newValue = after[path];
    if (stableStringify(oldValue) === stableStringify(newValue)) return [];
    if (!oldValue && newValue?.kind === 'directory' && afterDescendants.has(path)) return [];
    if (!newValue && oldValue?.kind === 'directory' && beforeDescendants.has(path)) return [];
    const change = !oldValue ? 'created' : !newValue ? 'deleted' : oldValue.kind !== newValue.kind ? 'type_changed' : 'modified';
    return [{ path, change, before: oldValue ?? null, after: newValue ?? null }];
  });
}

async function taskDependencyMounts(root, task) {
  if (!task.checks) return [];
  let text;
  try {
    text = await readProjectFile(root, task.checks, taskBriefOptions());
  } catch {
    throw tinyError('STALE_CHECKS', `checks manifest is no longer readable: ${task.checks}`);
  }
  try {
    return parseChecksManifest(text).dependencyMounts;
  } catch (error) {
    throw tinyError('RUN_MALFORMED', `approved checks manifest is invalid: ${task.checks}`, { cause: error?.message });
  }
}

function sameContent(left, right) {
  if (left === null || right === null) return left === right;
  return left.bytes.equals(right.bytes);
}

// Restores what apply wrote when the apply is not recorded. Raises
// APPLY_ROLLBACK_FAILED, naming the paths, if the project could not be restored.
function applyRollback(written, createdDirectories) {
  return async (cause) => {
    const failed = [];
    for (const item of [...written].reverse()) {
      try {
        if (item.previous === null) await unlink(item.absolute);
        else {
          await atomicWriteFile(item.absolute, item.previous.bytes, { mode: item.previous.mode });
          await chmod(item.absolute, item.previous.mode);
        }
      } catch (error) {
        if (!(item.previous === null && error?.code === 'ENOENT')) failed.push(item.path);
      }
    }
    for (const directory of [...createdDirectories].sort((left, right) => right.length - left.length)) {
      await rmdir(directory).catch(() => {});
    }
    if (failed.length > 0) {
      throw tinyError('APPLY_ROLLBACK_FAILED', `task apply failed (${cause?.code ?? 'error'}) and could not restore: ${failed.join(', ')}`, { paths: failed, cause: cause?.code });
    }
  };
}

async function missingDirectories(root, absolute) {
  const missing = [];
  for (let directory = dirname(absolute); directory.startsWith(`${root}/`); directory = dirname(directory)) {
    if (await lstat(directory).then(() => true, (error) => (error?.code === 'ENOENT' ? false : Promise.reject(error)))) break;
    missing.push(directory);
  }
  return missing;
}

function shellWord(value) {
  return /^[\w./@:,-]+$/u.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

// A new allow entry may not name review evidence, because task apply would
// refuse the plan (#301). An entry the task already holds stays valid.
function assertNoNewReviewAllow(allow, previous = []) {
  const refused = allow.filter((path) => isReviewEvidencePath(path) && !previous.includes(path));
  if (refused.length > 0) {
    throw tinyError('REVIEW_PATH_NOT_ALLOWED', `allowed paths may not name review evidence under docs/reviews/, which task apply never writes: ${refused.join(', ')}`, { paths: refused });
  }
}

async function applyTaskWithinState(root, state, task, { id, by, runId, exclude = [], onAbort = () => {} }) {
  if (!RUN_ID_PATTERN.test(runId)) throw tinyError('INVALID_RUN_ID', 'run id must be a TinySDD worker run id such as worker-2026-01-01T00-00-00-000Z-0a1b2c3d');
  const lineage = await loadApplyLineage(root, task, runId);
  const rootRun = lineage[0];
  const finalRun = lineage[lineage.length - 1];
  await assertFinalRunApproval(root, task, finalRun);
  await runArtifactPath(root, rootRun.id, ['workspace-before'], { requireDirectory: true });
  await runArtifactPath(root, finalRun.id, ['workspace-after'], { requireDirectory: true });

  // Plan every validated actual change, and refuse on drift, before the first
  // write. A revision's workspaces carry the project held at its dispatch;
  // only the retained lineage union is applicable.
  const recorded = new Set(lineage.flatMap((run) => run.result.changedPaths.map((change) => change.path)));
  // A review-evidence directory leaves out the extra paths under it, so a file
  // name that --exclude cannot spell can still be left out (#301).
  // docs/reviews may itself be a symlink; its target holds the same evidence.
  const target = await realpath(join(root, 'docs', 'reviews')).catch(() => undefined);
  const linked = target?.startsWith(`${root}${sep}`) ? target.slice(root.length + 1).split(sep).join('/') : undefined;
  const isEvidence = (path) => isReviewEvidencePath(path) || (linked !== undefined && (path === linked || path.startsWith(`${linked}/`)));
  const covered = (entry) => [...recorded].filter((path) => path === entry
    || (isEvidence(entry) && !task.allow.includes(path) && path.startsWith(`${entry}/`)));
  const skipped = new Set(exclude.flatMap(covered));
  const unknown = exclude.filter((entry) => covered(entry).length === 0);
  if (unknown.length > 0) {
    throw tinyError('APPLY_EXCLUDE_UNKNOWN', `--exclude names paths run ${finalRun.id} did not change: ${unknown.join(', ')}; nothing was written`, { paths: unknown, runId: finalRun.id });
  }
  const excludedAllowed = exclude.filter((path) => task.allow.includes(path));
  if (excludedAllowed.length > 0) {
    throw tinyError('APPLY_EXCLUDE_ALLOWED', `--exclude applies only to extra paths, not allowed paths of task ${id}: ${excludedAllowed.join(', ')}; nothing was written`, { paths: excludedAllowed, runId: finalRun.id });
  }
  // Review evidence and controller state are never written by apply (#301). A
  // run that changes such a path is refused unless --exclude leaves it out. An
  // allowed path cannot be excluded, so a changed one is a plan error instead.
  // A path that no run changed does not block apply, even when the plan allows it.
  const reviewPaths = [...recorded].filter((path) => isEvidence(path) && !skipped.has(path)).sort();
  const reviewAllowed = reviewPaths.filter((path) => task.allow.includes(path));
  if (reviewAllowed.length > 0) {
    const others = task.allow.filter((path) => !isEvidence(path));
    const fix = `tinysdd task update --id ${id} --allow ${others.length > 0 ? shellWord(others.join(',')) : '<another path>'} --by OPERATOR --reason "..."`;
    throw tinyError('APPLY_REVIEW_PATH', `run ${finalRun.id} changes ${reviewAllowed.join(', ')}, an allowed path of task ${id} that task apply never writes; nothing was written. Remove it from the plan with ${fix}, then dispatch a new run`, { paths: reviewAllowed, runId: finalRun.id, allowed: true });
  }
  if (reviewPaths.length > 0) {
    const spellable = (path) => path === path.trim() && !/[,*?\[\]{}\\]/u.test(path);
    const leave = [...new Set([...exclude, ...reviewPaths.map((path) => spellable(path) ? path : isReviewEvidencePath(path) ? path.split('/').slice(0, 2).join('/') : linked)])].sort();
    const command = `tinysdd task apply --id ${id} --run ${finalRun.id} --by ${shellWord(by)} --exclude ${shellWord(leave.join(','))}`;
    throw tinyError('APPLY_REVIEW_PATH', `run ${finalRun.id} changes ${reviewPaths.join(', ')}; task apply never writes review evidence or .tinysdd, so nothing was written. To apply the rest, leave these out: ${command}`, { paths: reviewPaths, runId: finalRun.id });
  }
  const applicable = [...recorded].filter((path) => !skipped.has(path)).sort();
  const after = new Map();
  for (const path of applicable) after.set(path, await readRunFile(root, finalRun.id, 'workspace-after', path));
  const current = new Map();
  for (const path of applicable) {
    const absolute = (await resolveProjectPath(root, path, { allowMissing: true })).absolutePath;
    current.set(path, { absolute, content: await readRegularFile(absolute) });
  }
  // The project normally holds the root's starting state. After an applied run
  // was revised it holds that run's candidate, which is the workspace-before of
  // the revision dispatched from it, so the earliest run whose start the project
  // matches on every path is the state this apply updates (#217).
  const planFrom = async (startRun) => {
    const plan = [];
    const conflicts = [];
    for (const path of applicable) {
      const before = await readRunFile(root, startRun.id, 'workspace-before', path);
      const candidate = after.get(path);
      const { absolute, content } = current.get(path);
      if (sameContent(before, candidate)) {
        // A later run inherits files from its predecessors without changing them.
        // The project must already hold those, or this apply would leave them out.
        if (startRun !== rootRun && !sameContent(content, candidate)) conflicts.push(path);
        continue;
      }
      let applyStatus = 'written';
      if (!sameContent(content, before)) {
        if (sameContent(content, candidate)) applyStatus = 'already-applied';
        else conflicts.push(path);
      }
      plan.push({ path, absolute, change: candidate === null ? 'deleted' : before === null ? 'created' : 'modified', after: candidate, previous: content, digest: candidate === null ? null : sha256(candidate.bytes), status: applyStatus });
    }
    return { plan, conflicts };
  };
  const { plan: rootPlan, conflicts } = await planFrom(rootRun);
  let startRun = rootRun;
  let plan = rootPlan;
  for (const run of conflicts.length > 0 ? lineage.slice(1) : []) {
    const candidate = await planFrom(run);
    if (candidate.conflicts.length === 0) {
      startRun = run;
      plan = candidate.plan;
      break;
    }
  }
  if (startRun === rootRun && conflicts.length > 0) {
    throw tinyError('APPLY_CONFLICT', `project files no longer match the state run ${rootRun.id} or any of its revisions started from: ${conflicts.join(', ')}`, { paths: conflicts, runId: finalRun.id, rootRunId: rootRun.id });
  }

  // A run that rewrites its own brief, context manifest or checks would leave the approval it was dispatched under stale.
  const inputs = [task.brief, task.context, task.checks, ...preparationPaths(task.preparation ?? [])].filter(Boolean);
  const filesystemAliases = await detectFilesystemAliases(root);
  const { caseInsensitive, unicodeInsensitive } = filesystemAliases;
  const rewritten = plan.filter((item) => item.status === 'written' && inputs.some((input) => pathsOverlap(item.path, input, { caseInsensitive, unicodeInsensitive, filesystemAliases }))).map((item) => item.path);
  if (rewritten.length > 0) {
    throw tinyError('APPLY_CHANGES_TASK_INPUT', `run ${finalRun.id} would rewrite the approval inputs of task ${id}: ${rewritten.join(', ')}; nothing was written`, { paths: rewritten, runId: finalRun.id });
  }
  const deletions = plan.filter((item) => item.change === 'deleted').map((item) => item.path);
  if (deletions.length > 0) {
    throw tinyError('APPLY_DELETION_UNAUTHORIZED', `run ${finalRun.id} contains file deletions, which task apply does not authorize: ${deletions.join(', ')}`, { paths: deletions, runId: finalRun.id });
  }
  // Compile the context as inspectTask will read it once this apply is recorded,
  // and refuse now if that would leave the approval stale.
  if (task.context) {
    const compiled = await compilePinnedContext(root, task, startRun.id, pinnedPaths(plan), task.approval.contextDigest).catch(() => undefined);
    if (!contextDigestMatches(task.approval.contextDigest ?? null, compiled)) {
      throw tinyError('APPLY_WOULD_STALE', `applying run ${finalRun.id} would leave task ${id} with a stale approval; nothing was written`, { runId: finalRun.id, rootRunId: rootRun.id });
    }
  }
  // The digest below reads every allowed file; refuse an unreadable or
  // symlinked one now rather than after the writes.
  await snapshotProjectFiles(root, [...new Set([...task.allow, ...(task.protect ?? []), ...applicable])]);
  const actualPaths = [...new Set([...task.allow, ...plan.map((item) => item.path)])].sort();
  const applied = {
    runId: finalRun.id,
    rootRunId: rootRun.id,
    ...(startRun === rootRun ? {} : { startRunId: startRun.id }),
    appliedAt: nowIso(),
    by,
    allowedDigest: '0'.repeat(64),
    actualPaths,
    actualDigest: '0'.repeat(64),
    files: plan.map((item) => ({ path: item.path, change: item.change, sha256: item.digest, status: item.status })),
    ...(exclude.length > 0 ? { excluded: [...exclude] } : {}),
  };
  // Accepted tasks whose candidate files this apply rewrites. A prerequisite
  // keeps its acceptance and records that this dependent extended those files;
  // any other accepted task goes stale, and the result says so.
  const writtenPaths = plan.filter((item) => item.status === 'written').map((item) => item.path);
  const prerequisites = transitiveDependencies(state, id);
  const touched = [];
  for (const other of Object.values(state.tasks)) {
    if (other.id === id || other.closure || other.review?.verdict !== 'accepted') continue;
    const candidatePaths = candidatePathsForTask(other);
    const paths = writtenPaths.filter((path) => candidatePaths.some((candidate) => pathsOverlap(path, candidate, { caseInsensitive, unicodeInsensitive, filesystemAliases })));
    if (paths.length === 0 || (await inspectTask(root, state, other)).status !== 'accepted') continue;
    touched.push({ task: other, paths, prerequisite: prerequisites.has(other.id) });
  }
  const extension = (paths, candidateDigest) => ({ taskId: id, runId: finalRun.id, extendedAt: applied.appliedAt, paths, candidateDigest });
  // Refuse a record the state would reject before the first write.
  const probe = structuredClone(state);
  probe.tasks[id].applied = applied;
  for (const item of touched.filter((entry) => entry.prerequisite)) {
    const review = probe.tasks[item.task.id].review;
    review.extendedBy = [...(review.extendedBy ?? []), extension(item.paths, '0'.repeat(64))];
  }
  validateState(probe);
  const toWrite = plan.filter((item) => item.status === 'written');
  const createdDirectories = new Set();
  for (const item of toWrite) {
    if (item.previous === null) for (const directory of await missingDirectories(root, item.absolute)) createdDirectories.add(directory);
  }
  const written = [];
  onAbort(applyRollback(written, createdDirectories));
  for (const item of toWrite) {
    written.push(item);
    await atomicWriteFile(item.absolute, item.after.bytes, { mode: item.after.mode });
  }
  applied.allowedDigest = await allowedFilesDigest(root, task.allow);
  applied.actualDigest = await allowedFilesDigest(root, actualPaths);
  task.applied = applied;
  const extended = [];
  const staled = [];
  for (const item of touched) {
    if (item.prerequisite) {
      const entry = extension(item.paths, await allowedFilesDigest(root, candidatePathsForTask(item.task)));
      item.task.review.extendedBy = [...(item.task.review.extendedBy ?? []), entry];
      extended.push({ taskId: item.task.id, paths: [...item.paths] });
    } else {
      staled.push({ taskId: item.task.id, paths: [...item.paths] });
    }
  }
  const warnings = staled.map((item) => `applying run ${finalRun.id} made the acceptance of task ${item.taskId} stale: it rewrote ${item.paths.join(', ')}, and ${item.taskId} is not a prerequisite of ${id}; re-check and accept ${item.taskId} again, then re-approve the tasks that depend on it`);
  return {
    task: publicTask(task, await inspectTask(root, state, task)),
    applied: structuredClone(task.applied),
    ...(extended.length > 0 ? { extended } : {}),
    ...(staled.length > 0 ? { staled, warnings } : {}),
  };
}

export async function applyTask(projectRoot, options = {}) {
  const id = validateTaskId(options.id);
  const by = requireText(options.by, 'apply by');
  const runId = requireText(options.run, 'run id');
  const exclude = options.exclude === undefined ? [] : normalizeTaskPaths(options.exclude, 'exclude');
  const root = await canonicalProjectRoot(projectRoot);
  return mutateState(root, async (state, _info, onAbort) => {
    if (!Object.hasOwn(state.tasks, id)) throw tinyError('TASK_NOT_FOUND', `unknown task: ${id}`);
    const task = state.tasks[id];
    assertOpen(task);
    const status = await inspectTask(root, state, task);
    if (status.status !== 'ready') throw tinyError('TASK_NOT_READY', `task ${id} is ${status.status}`, { status: status.status, blockedBy: status.blockedBy });
    return withSliceTestApplyGate(root, { id, run: runId }, () => applyTaskWithinState(root, state, task, { id, by, runId, exclude, onAbort }));
  });
}

async function verifyTempRoot() {
  const chosen = process.env.TINYSDD_TMPDIR ?? process.env.TMPDIR ?? '/tmp';
  try {
    const canonical = await realpath(chosen);
    if (!(await lstat(canonical)).isDirectory()) throw new Error('not a directory');
    return canonical;
  } catch {
    throw tinyError('VERIFY_TEMP_UNAVAILABLE', `the temporary directory is not usable: ${chosen}; set TINYSDD_TMPDIR to an existing directory`);
  }
}

// The retained candidate of a run: its workspace-after tree, which must still be
// the bytes the worker recorded in after-snapshot.json.
async function retainedCandidateIdentity(root, runId) {
  try {
    const snapshot = await snapshotRunWorkspace(root, runId, 'workspace-after');
    const recorded = await readRunSnapshot(root, runId, 'after-snapshot.json');
    if (stableStringify(snapshot) !== stableStringify(recorded)) {
      throw tinyError('VERIFY_CANDIDATE_MISMATCH', `the retained candidate of run ${runId} no longer matches its recorded snapshot; do not rely on it, and start a new worker run`, { runId });
    }
    return { snapshot, sha256: digestJson(snapshot) };
  } catch (error) {
    if (error?.code === 'RUN_MALFORMED' || error?.code === 'ENOENT') {
      throw tinyError('VERIFY_CANDIDATE_MISMATCH', `the retained candidate of run ${runId} is missing or unreadable (${error.message}); start a new worker run`, { runId });
    }
    throw error;
  }
}

async function readApprovedChecks(root, task) {
  let text;
  try {
    text = await readProjectFile(root, task.checks, taskBriefOptions());
  } catch {
    throw tinyError('STALE_CHECKS', `checks manifest is no longer readable: ${task.checks}; restore it or update the task and approve it again`);
  }
  return { text, sha256: sha256(text), manifest: parseChecksManifest(text) };
}

/**
 * Run the approved checks of a task against the retained candidate of one run in
 * the host check runner, and record the result next to the run. It never
 * applies, reviews or accepts, and it does not change controller state.
 */
export async function verifyTask(projectRoot, options = {}) {
  const id = validateTaskId(options.id);
  const runId = requireText(options.run, 'run id');
  if (!RUN_ID_PATTERN.test(runId)) throw tinyError('INVALID_RUN_ID', 'run id must be a TinySDD worker run id such as worker-2026-01-01T00-00-00-000Z-0a1b2c3d');
  const runner = options.runner ?? runCheck;
  if (runner !== runCheck && process.env[VERIFY_TEST_ENV] !== '1') {
    throw tinyError('VERIFY_RUNNER_INVALID', 'task verify always uses the host check runner; a test runner needs the test environment');
  }
  const root = await canonicalProjectRoot(projectRoot);
  const info = await layout(root, { create: false });
  const state = await readState(info);
  if (!Object.hasOwn(state.tasks, id)) throw tinyError('TASK_NOT_FOUND', `unknown task: ${id}; run tinysdd status to list tasks`);
  const task = state.tasks[id];
  assertOpen(task);
  const result = await loadRunResult(root, runId);
  if (result.taskId !== id) throw tinyError('RUN_TASK_MISMATCH', `run ${runId} belongs to task ${result.taskId ?? '(none)'}, not ${id}; pass a run of task ${id}`, { runId, taskId: result.taskId });
  if (result.baselineRun !== undefined) throw tinyError('RUN_IS_REPLAY', `run ${runId} is a benchmark replay and is never verified`, { runId });
  if (result.outcome !== 'completed') throw tinyError('RUN_INCOMPLETE', `run ${runId} ended with outcome ${result.outcome}; only a completed run is verified, so start a new worker run`, { runId, outcome: result.outcome });
  if (!Array.isArray(result.scopeViolations) || result.scopeViolations.length > 0) {
    throw tinyError('RUN_SCOPE_VIOLATION', `run ${runId} contains a retained boundary violation and is never verified; start a new worker run`, { runId });
  }
  const status = await inspectTask(root, state, task);
  if (!task.approval || !status.approvalFresh) {
    throw tinyError('VERIFY_APPROVAL_NOT_CURRENT', `the approval of task ${id} is not current (${status.status}); approve the task again with tinysdd task approve, then verify a run dispatched under that approval`, { status: status.status });
  }
  if (!task.checks) throw tinyError('VERIFY_NO_CHECKS', `task ${id} has no checks manifest; add one with tinysdd task update --checks PATH and approve it again before verifying`);
  await assertFinalRunApproval(root, task, { id: runId });
  const checks = await readApprovedChecks(root, task);
  if (checks.sha256 !== task.approval.checksDigest) {
    throw tinyError('STALE_CHECKS', `checks manifest has changed since the approval of task ${id}; approve the task again`);
  }
  const candidate = await retainedCandidateIdentity(root, runId);
  if (runner === runCheck) {
    const availability = checkRunnerAvailable();
    if (!availability.available) {
      throw tinyError('CHECK_RUNNER_UNAVAILABLE', `the host check runner is unavailable on this machine (${availability.reason}); run task verify on a Linux host with bubblewrap or on macOS`, { reason: availability.reason });
    }
  }
  let dependencies;
  try {
    dependencies = await identifyDependencyMounts({ manifest: checks.manifest, sourceRoot: root, allowedPaths: task.allow });
  } catch (error) {
    throw tinyError('VERIFY_DEPENDENCIES_UNAVAILABLE', `the dependency mounts of the checks cannot be used (${error.message}); install the dependencies in the project or fix dependencyMounts in ${task.checks}`, { cause: error.message });
  }
  const tempRoot = await verifyTempRoot();
  const abort = new AbortController();
  const startedAt = nowIso();
  const scratch = await mkdtemp(join(tempRoot, 'tinysdd-verify-'));
  const executed = [];
  let frozen;
  try {
    const deadline = Date.now() + checks.manifest.checks.reduce((total, check) => total + check.timeoutMs, 0) + 600000;
    frozen = await freezeCandidate(join(root, '.tinysdd', 'runs', runId, 'workspace-after'), scratch, checks.manifest.dependencyMounts, task.allow, abort.signal, deadline);
    for (const [path, entry] of Object.entries(frozen.candidateEntries)) {
      if (entry.kind === 'file' && candidate.snapshot[path]?.sha256 !== entry.sha256) {
        throw tinyError('VERIFY_CANDIDATE_MISMATCH', `the retained candidate of run ${runId} changed while it was being copied: ${path}; start a new worker run`, { runId, path });
      }
    }
    for (const declaration of checks.manifest.checks) {
      const raw = await runner({
        candidateDir: scratch,
        check: { id: declaration.id, argv: declaration.argv, timeoutMs: declaration.timeoutMs },
        dependencyMounts: dependencies.mounts,
        nodeRoot: dirname(dirname(process.execPath)),
        tempRoot,
        signal: abort.signal,
        // Like run_checks (#215) and feature checks (#212): a check that needs localhost passes or fails the same way here.
        loopback: true,
      });
      executed.push({ declaration, raw });
    }
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }

  // Everything the verdict is bound to must be what it was before the checks ran.
  const afterState = await readState(info);
  const afterTask = afterState.tasks[id];
  const afterStatus = afterTask ? await inspectTask(root, afterState, afterTask) : undefined;
  const afterChecks = afterTask?.checks ? await readApprovedChecks(root, afterTask).catch(() => undefined) : undefined;
  const afterCandidate = await retainedCandidateIdentity(root, runId).catch(() => undefined);
  if (!afterStatus?.approvalFresh || afterTask.closure || afterTask.approval.approvalDigest !== task.approval.approvalDigest
    || afterChecks?.sha256 !== checks.sha256 || afterCandidate?.sha256 !== candidate.sha256) {
    throw tinyError('VERIFY_CHANGED_DURING_RUN', `the task approval, its checks or the candidate of run ${runId} changed, or the task was closed, while the checks were running; nothing was recorded, run task verify again`, { runId });
  }

  const verificationId = `verify-${startedAt.replace(/[:.]/gu, '-')}-${randomBytes(4).toString('hex')}`;
  const directoryRelative = ['.tinysdd', 'runs', runId, VERIFICATION_DIRECTORY, verificationId];
  const directory = await assertInternalPath(root, directoryRelative, { allowMissing: true });
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const recorded = [];
  for (const [index, { declaration, raw }] of executed.entries()) {
    const outputName = `check-${String(index + 1).padStart(2, '0')}-${declaration.id}.txt`;
    await writeFile(join(directory, outputName), raw.output.text, { mode: 0o600, flag: 'wx' });
    recorded.push({
      id: declaration.id,
      argv: declaration.argv,
      argvSha256: digestJson(declaration.argv),
      timeoutMs: declaration.timeoutMs,
      outcome: checkOutcome(raw),
      exitCode: raw.exitCode,
      signal: raw.signal,
      timedOut: raw.timedOut,
      durationMs: raw.durationMs,
      outputPath: [...directoryRelative, outputName].join('/'),
      outputSha256: sha256(raw.output.text),
      outputBytes: raw.output.totalBytes,
      truncated: raw.output.truncated === true || raw.output.tailTruncated === true,
      tail: raw.output.tail,
    });
  }
  const record = {
    schemaVersion: TASK_VERIFICATION_SCHEMA_VERSION,
    verificationId,
    taskId: id,
    runId,
    source: TASK_VERIFICATION_SOURCE,
    producedBy: 'cli',
    acceptanceEvidence: true,
    workerObserved: false,
    startedAt,
    finishedAt: nowIso(),
    status: recorded.every((check) => check.outcome === 'passed') ? 'passed' : 'failed',
    binding: {
      approvalDigest: task.approval.approvalDigest,
      checks: { path: task.checks, sha256: checks.sha256 },
      candidate: {
        snapshotSha256: candidate.sha256,
        identitySha256: frozen.candidateIdentity.sha256,
        identityAlgorithm: frozen.candidateIdentity.algorithm,
        allowedFileDigests: frozen.allowedDigests,
      },
      dependencies: {
        sha256: dependencies.dependencyIdentity.sha256,
        provenance: dependencies.dependencyIdentity.provenance,
        mounts: dependencies.dependencyIdentity.mounts.map(({ target, sha256: mountSha256, entries, bytes }) => ({ target, sha256: mountSha256, entries, bytes })),
      },
    },
    checks: recorded,
    runner: {
      limits: executed[0]?.raw.limits ?? null,
      sandbox: executed[0]?.raw.sandbox ? { runner: executed[0].raw.sandbox.runner, network: executed[0].raw.sandbox.network } : null,
    },
  };
  parseVerificationRecord(record);
  await atomicWriteJson(join(directory, VERIFICATION_FILE), record);
  return {
    task: id,
    runId,
    verification: { ...record, current: true, path: [...directoryRelative, VERIFICATION_FILE].join('/') },
  };
}

// The newest readable verification of every run that has one, for a task. A
// record this version cannot read is skipped: it never counts as a pass.
async function latestVerifications(root, task, taskStatus) {
  if (task.closure) return [];
  const runsDirectory = join(root, '.tinysdd', 'runs');
  const names = await readdir(runsDirectory).catch(() => []);
  const now = {
    approvalDigest: taskStatus.approvalFresh ? task.approval.approvalDigest : null,
    checksSha256: taskStatus.checksDigest ?? null,
  };
  const found = [];
  for (const name of names.filter((entry) => RUN_ID_PATTERN.test(entry)).sort()) {
    const directory = join(runsDirectory, name, VERIFICATION_DIRECTORY);
    const entries = await readdir(directory).catch(() => null);
    if (entries === null) continue;
    for (const entry of entries.filter((item) => item.startsWith('verify-')).sort().reverse()) {
      let record;
      try {
        const file = await readJsonFile(join(directory, entry, VERIFICATION_FILE), { code: 'VERIFICATION_MALFORMED' });
        if (!file) continue;
        record = parseVerificationRecord(file.value);
      } catch {
        continue;
      }
      if (record.taskId !== task.id || record.runId !== name) continue;
      const reasons = verificationStaleness(record, now);
      // Hashing the candidate is the expensive part, so it only runs when the record could still be current.
      if (reasons.length === 0) {
        const candidate = await retainedCandidateIdentity(root, name).catch(() => undefined);
        reasons.push(...candidateStaleness(record, candidate?.sha256 ?? null));
      }
      found.push(publicVerification(record, reasons));
      break;
    }
  }
  return found;
}

export async function resolveTaskPacket(projectRoot, taskId, { reviewRunId } = {}) {
  const id = validateTaskId(taskId);
  const root = await canonicalProjectRoot(projectRoot);
  const info = await layout(root, { create: false });
  const state = await readState(info);
  if (!Object.hasOwn(state.tasks, id)) throw tinyError('TASK_NOT_FOUND', `unknown task: ${id}`);
  const task = state.tasks[id];
  assertOpen(task);
  const status = await inspectTask(root, state, task);
  const appliedReview = reviewRunId !== undefined && reviewRunId === task.applied?.runId && status.status === 'accepted';
  if (status.status === 'accepted' && !appliedReview) throw tinyError('TASK_ALREADY_ACCEPTED', `task ${id} is already accepted`);
  if (status.status !== 'ready' && !appliedReview) {
    throw tinyError('TASK_NOT_READY', `task ${id} is ${status.status}`, { status: status.status, blockedBy: status.blockedBy });
  }
  // Context excerpts of an allowed file would no longer match the applied project the worker copies.
  if (task.applied && reviewRunId !== task.applied.runId) {
    throw tinyError('TASK_APPLIED', `task ${id} has an applied run (${task.applied.runId}); review it, accepted or revision, before dispatching again`, { runId: task.applied.runId });
  }
  const text = await readProjectFile(root, task.brief, taskBriefOptions());
  let context;
  if (task.context) {
    let compiled;
    try {
      compiled = await compileApprovedContext(root, task, task.approval?.contextDigest);
    } catch {
      throw tinyError('STALE_CONTEXT', `context manifest or selected source is no longer readable: ${task.context}`);
    }
    if (compiled.sha256 !== status.contextDigest) throw tinyError('STALE_CONTEXT', `context manifest or selected source has changed: ${task.context}`);
    const contextText = await readProjectFile(root, task.context, taskBriefOptions());
    context = { path: task.context, text: contextText, sha256: sha256(contextText), compiledSha256: compiled.sha256 };
  }
  let checks;
  if (task.checks) {
    let checksText;
    try {
      checksText = await readProjectFile(root, task.checks, taskBriefOptions());
    } catch {
      throw tinyError('STALE_CHECKS', `checks manifest is no longer readable: ${task.checks}`);
    }
    const checksSha256 = sha256(checksText);
    if (checksSha256 !== status.checksDigest) throw tinyError('STALE_CHECKS', `checks manifest has changed: ${task.checks}`);
    checks = { path: task.checks, text: checksText, sha256: checksSha256 };
  }
  let revisionReview;
  if (task.review?.verdict === 'revision') {
    let evidenceText;
    try {
      evidenceText = await readProjectFile(root, task.review.evidence, reviewEvidenceOptions());
    } catch {
      throw tinyError('STALE_REVIEW_EVIDENCE', `revision evidence is no longer readable: ${task.review.evidence}`);
    }
    const evidenceDigest = sha256(evidenceText);
    if (evidenceDigest !== task.review.evidenceDigest) {
      throw tinyError('STALE_REVIEW_EVIDENCE', `revision evidence has changed: ${task.review.evidence}`);
    }
    revisionReview = {
      verdict: 'revision',
      by: task.review.by,
      evidence: { path: task.review.evidence, text: evidenceText, sha256: evidenceDigest },
    };
  }
  return {
    schemaVersion: 1,
    taskId: id,
    brief: { path: task.brief, text, sha256: sha256(text) },
    runtimeScope: { ...DEFAULT_RUNTIME_SCOPE },
    allowedPaths: [...task.allow],
    ...(task.protect ? { protectedPaths: [...task.protect] } : {}),
    ...(task.preparation ? { preparation: structuredClone(task.preparation) } : {}),
    dependencies: task.dependsOn.map((dependency) => ({ id: dependency, acceptanceDigest: status.dependencyAcceptances[dependency] })),
    approval: { ...task.approval },
    ...(context === undefined ? {} : { context }),
    ...(checks === undefined ? {} : { checks }),
    ...(revisionReview === undefined ? {} : { review: revisionReview }),
  };
}

/**
 * Reconstruct the approved packet for an isolated historical replay. A replay
 * is not a task-state transition: later work may make the live task or its
 * dependencies stale, but the original approval remains the benchmark packet.
 * The worker verifies its context digest against --baseline-run's snapshot.
 */
export async function resolveBenchmarkPacket(projectRoot, taskId) {
  const id = validateTaskId(taskId);
  const root = await canonicalProjectRoot(projectRoot);
  const info = await layout(root, { create: false });
  const state = await readState(info);
  if (!Object.hasOwn(state.tasks, id)) throw tinyError('TASK_NOT_FOUND', `unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task.approval) throw tinyError('BENCHMARK_NOT_APPROVED', `task ${id} has no recorded approval to replay`);
  if (!approvalBindsTaskShape(task.approval, task)) {
    throw tinyError('STALE_BENCHMARK_SHAPE', `task ${id} shape has changed since the recorded approval`, { taskId: id });
  }
  const text = await readProjectFile(root, task.brief, taskBriefOptions());
  if (sha256(text) !== task.approval.briefDigest) {
    throw tinyError('STALE_BENCHMARK_BRIEF', `brief has changed since the recorded approval: ${task.brief}`);
  }
  let context;
  if (task.context) {
    const contextText = await readProjectFile(root, task.context, taskBriefOptions());
    context = {
      path: task.context,
      text: contextText,
      sha256: sha256(contextText),
      compiledSha256: task.approval.contextDigest,
    };
  }
  let checks;
  if (task.checks) {
    const checksText = await readProjectFile(root, task.checks, taskBriefOptions());
    const checksSha256 = sha256(checksText);
    if (checksSha256 !== task.approval.checksDigest) {
      throw tinyError('STALE_BENCHMARK_CHECKS', `checks manifest has changed since the recorded approval: ${task.checks}`);
    }
    checks = { path: task.checks, text: checksText, sha256: checksSha256 };
  }
  return {
    schemaVersion: 1,
    taskId: id,
    brief: { path: task.brief, text, sha256: sha256(text) },
    runtimeScope: { ...DEFAULT_RUNTIME_SCOPE },
    allowedPaths: [...task.allow],
    ...(task.protect ? { protectedPaths: [...task.protect] } : {}),
    ...(task.preparation ? { preparation: structuredClone(task.preparation) } : {}),
    dependencies: task.dependsOn.map((dependency) => ({ id: dependency, acceptanceDigest: task.approval.dependencyAcceptances?.[dependency] })),
    approval: { ...task.approval },
    ...(context === undefined ? {} : { context }),
    ...(checks === undefined ? {} : { checks }),
  };
}

export const resolvePacket = resolveTaskPacket;

// The semantic gate judges, the controller decides. It runs outside
// mutateState so the Jev HTTP call never holds the controller lock, and it
// only constrains an accepted verdict: enforce can block it, shadow never
// does, and a judge failure falls back to exactly the mode-off behavior.
async function semanticGateDecision(root, { taskId, verdict, evidenceContent, judge }) {
  if (verdict !== 'accepted') return null;
  let resolved;
  try {
    resolved = await resolveConfig(root);
  } catch {
    return null;
  }
  const gate = resolved.config.semanticGate;
  if (!gate || gate.mode === 'off') return null;
  let task;
  try {
    const info = await layout(root, { create: false });
    const state = await readState(info);
    task = Object.hasOwn(state.tasks, taskId) ? state.tasks[taskId] : undefined;
  } catch {
    return null;
  }
  // A retired task is refused by reviewTask; don't spend a judge call on it.
  if (!task || !task.approval || task.closure) return null;
  let briefText;
  try {
    briefText = await readProjectFile(root, task.brief, taskBriefOptions());
  } catch {
    return null;
  }
  const artifactDigests = { briefDigest: sha256(briefText), evidenceDigest: sha256(evidenceContent) };
  const criteria = extractAcceptanceCriteria(briefText);
  const checks = extractEvidenceChecks(evidenceContent);
  const timestamp = nowIso();
  const baseRecord = { taskId, mode: gate.mode, model: gate.model, artifactDigests };
  const shortCircuit = criteria.length === 0 ? 'brief has no C-prefixed acceptance criteria' : !checks.present ? 'evidence has no ## Checks section' : null;
  if (shortCircuit !== null) {
    // Warn-only boundary: confirm, never block, no judge call.
    await appendDecisionRecords(root, taskId, [buildDecisionRecord({
      timestamp,
      ...baseRecord,
      band: 'confirm',
      policyAction: gate.mode === 'shadow' ? 'ignored-shadow' : 'confirm',
      reason: shortCircuit,
    })]);
    if (gate.mode !== 'enforce') return { mode: gate.mode, action: 'confirm' };
    return { mode: gate.mode, action: 'confirm', reviewField: { mode: gate.mode, action: 'confirm', evaluatedAt: timestamp, warnings: [shortCircuit] } };
  }
  let judged;
  try {
    judged = await judgeEvidenceSufficiency({ taskId, criteria, checks: checks.checks, endpoint: gate.endpoint, model: gate.model, judge });
  } catch (error) {
    if (!(error instanceof TinySDDError) || error.code !== 'JEV_UNAVAILABLE') throw error;
    // Judge down: behave exactly as mode off plus an unavailable record.
    await appendDecisionRecords(root, taskId, [buildDecisionRecord({
      timestamp,
      ...baseRecord,
      policyAction: JUDGE_UNAVAILABLE_ACTION,
      reason: error.details?.reason ?? error.code,
    })]);
    return null;
  }
  const evaluated = criteria.map((criterion) => {
    const noul = judged.answers[criterion.id];
    return { id: criterion.id, text: criterion.text, noul, band: computeBand(noul, gate.thresholds) };
  });
  const { action } = aggregateGateOutcome({ evaluated, mode: gate.mode });
  await appendDecisionRecords(root, taskId, evaluated.map((item) => buildDecisionRecord({
    timestamp,
    ...baseRecord,
    modelVersion: judged.modelVersion,
    questionId: item.id,
    criterionDigest: sha256(item.text),
    noul: item.noul,
    band: item.band,
    // Per-criterion action in enforce; shadow collapses every line to ignored-shadow.
    policyAction: gate.mode === 'shadow' ? SHADOW_POLICY_ACTION : item.band,
  })));
  if (action === 'block') return { mode: gate.mode, action, evaluated, thresholds: gate.thresholds };
  if (gate.mode === 'enforce' && action === 'confirm') {
    return {
      mode: gate.mode,
      action,
      reviewField: {
        mode: gate.mode,
        action,
        evaluatedAt: timestamp,
        warnings: evaluated.filter((item) => item.band !== 'allow').map((item) => `criterion ${item.id} noul ${item.noul} is below the accept threshold ${gate.thresholds.accept}`),
      },
    };
  }
  return { mode: gate.mode, action };
}

// The digest an acceptance binds: the allowed files' content right now.
async function allowedFilesDigest(root, allow) {
  return digestJson(await snapshotProjectFiles(root, allow));
}

// identical is false when an allowed file was edited after `task apply`, which
// review allows but records. A record from before applied.allowedDigest existed
// can only be checked against the files it wrote.
async function appliedIdentical(root, applied, allowedDigest) {
  if (applied.actualDigest !== undefined) return applied.actualDigest === allowedDigest;
  if (applied.allowedDigest !== undefined) return applied.allowedDigest === allowedDigest;
  const snapshot = await snapshotProjectFiles(root, applied.files.map((file) => file.path));
  return applied.files.every((file, index) => (file.change === 'deleted' ? !snapshot[index].exists : snapshot[index].sha256 === file.sha256));
}

export async function reviewTask(projectRoot, options = {}) {
  const id = validateTaskId(options.id);
  const verdict = options.verdict;
  if (!['accepted', 'revision', 'blocked'].includes(verdict)) throw tinyError('INVALID_VERDICT', 'verdict must be accepted, revision, or blocked');
  const by = requireText(options.by, 'review by');
  const evidence = normalizeReviewEvidence(requireText(options.evidence, 'evidence'), 'evidence');
  const root = await canonicalProjectRoot(projectRoot);
  const gateEvidence = await readProjectFile(root, evidence, reviewEvidenceOptions());
  const gate = await semanticGateDecision(root, { taskId: id, verdict, evidenceContent: gateEvidence, judge: options.judge });
  if (gate !== null && gate.mode === 'enforce' && gate.action === 'block') {
    const blocked = gate.evaluated.filter((item) => item.band === 'block');
    throw tinyError('SEMANTIC_GATE_REJECTED', `semantic gate rejected the accepted verdict: ${blocked.map((item) => `${item.id} noul ${item.noul} < reject threshold ${gate.thresholds.reject}`).join(', ')}`, {
      mode: gate.mode,
      thresholds: gate.thresholds,
      criteria: blocked.map((item) => ({ id: item.id, noul: item.noul, band: item.band })),
    });
  }
  let revisionRun;
  const result = await mutateState(root, async (state) => {
    if (!Object.hasOwn(state.tasks, id)) throw tinyError('TASK_NOT_FOUND', `unknown task: ${id}`);
    const task = state.tasks[id];
    assertOpen(task);
    const status = await inspectTask(root, state, task);
    if (status.blockedBy.length > 0) throw tinyError('PREREQUISITES_NOT_ACCEPTED', `task ${id} is blocked by: ${status.blockedBy.join(', ')}`);
    if (!task.approval || !status.approvalFresh) throw tinyError('APPROVAL_STALE', `task ${id} does not have a current approval`);
    const evidenceContent = await readProjectFile(root, evidence, reviewEvidenceOptions());
    if (evidenceContent.trim().length === 0) throw tinyError('INVALID_EVIDENCE', 'evidence must be nonempty');
    // A revised applied run's candidate stays in the project; accepting now
    // would bind content the reviewer rejected, not the revision (#217).
    const revisedApplied = task.review?.verdict === 'revision' ? task.review.appliedFromRun?.runId : undefined;
    if (verdict === 'accepted' && !task.applied && revisedApplied) {
      throw tinyError('APPLY_REQUIRED', `task ${id} still holds the files of revised run ${revisedApplied}; apply the run you accept with task apply first`, { revisedRunId: revisedApplied });
    }
    let sliceTestReview;
    if (verdict === 'accepted') {
      sliceTestReview = await assertSliceTestAcceptance(root, { id, run: task.applied?.runId });
    }
    const requestedCandidatePaths = options.candidatePaths === undefined
      ? []
      : normalizeTaskPaths(options.candidatePaths, 'candidate');
    const candidatePaths = [...new Set([
      ...task.allow,
      ...(task.applied?.actualPaths ?? []),
      ...(task.review?.candidatePaths ?? []),
      ...requestedCandidatePaths,
    ])].sort();
    const allowedDigest = await allowedFilesDigest(root, candidatePaths);
    const reviewedAt = nowIso();
    const previousRevisionRun = verdict === 'revision' ? task.review?.appliedFromRun?.runId : undefined;
    const review = {
      verdict,
      by,
      reviewedAt,
      evidence,
      evidenceDigest: sha256(evidenceContent),
      briefDigest: status.briefDigest,
      approvalDigest: task.approval.approvalDigest,
      allowedDigest,
      candidatePaths,
      candidateDigest: allowedDigest,
    };
    if (sliceTestReview) review.sliceTestReview = sliceTestReview;
    if (gate !== null && gate.reviewField !== undefined) review.semanticGate = gate.reviewField;
    if ((verdict === 'accepted' || verdict === 'revision') && task.applied) review.appliedFromRun = { runId: task.applied.runId, identical: await appliedIdentical(root, task.applied, allowedDigest) };
    else if (verdict === 'revision' && previousRevisionRun) review.appliedFromRun = { ...task.review.appliedFromRun };
    if (verdict === 'accepted') review.acceptanceDigest = digestJson({ ...review, taskId: id });
    task.review = review;
    // The next attempt builds on the applied project, so the record is spent;
    // an accepted or blocked review leaves it, since the files are still applied.
    if (verdict === 'revision') {
      revisionRun = task.applied?.runId ?? previousRevisionRun;
      if (revisionRun) await prepareSliceTestOperatorRevision(root, { id, run: revisionRun });
      delete task.applied;
    }
    return { task: publicTask(task, await inspectTask(root, state, task)) };
  });
  if (verdict === 'revision' && revisionRun) await publishSliceTestOperatorRevision(root, { id, run: revisionRun });
  return result;
}

async function inspectFeature(root, state, feature) {
  const tasks = Object.values(state.tasks)
    .filter((task) => task.feature === feature)
    .sort((left, right) => left.id.localeCompare(right.id));
  const membership = [];
  const activeAcceptanceDigests = {};
  const statuses = {};
  const reportTasks = [];
  const activeTasks = tasks.filter((task) => !task.closure);
  const allRetired = activeTasks.length === 0;
  const acceptedProtectionSets = [];
  const retiredProtection = new Set();
  for (const task of tasks) {
    const retired = Boolean(task.closure);
    const stateInfo = await inspectTask(root, state, task);
    membership.push({ id: task.id, retired });
    statuses[task.id] = stateInfo.status;
    reportTasks.push({ id: task.id, feature, retired });
    const taskProtection = new Set([
      ...(task.protect ?? []),
      ...preparationPaths(task.preparation ?? []),
    ]);
    if (retired) {
      for (const path of taskProtection) retiredProtection.add(path);
    } else if (stateInfo.status === 'accepted' && stateInfo.acceptanceDigest) {
      acceptedProtectionSets.push(taskProtection);
    }
    if (!retired && stateInfo.status === 'accepted' && stateInfo.acceptanceDigest) {
      activeAcceptanceDigests[task.id] = stateInfo.acceptanceDigest;
    }
  }
  // Every active accepted scope must protect the declared integration bytes;
  // retired scopes remain usable only when the feature has no active tasks.
  const protectedPaths = allRetired
    ? retiredProtection
    : acceptedProtectionSets.length === 0
      ? new Set()
      : new Set([...acceptedProtectionSets[0]].filter((path) => acceptedProtectionSets.every((paths) => paths.has(path))));
  return { tasks, membership, activeAcceptanceDigests, statuses, reportTasks, protectedPaths: [...protectedPaths].sort() };
}

function featureIntegrationProtectedPaths(current, config) {
  const paths = current.protectedPaths;
  if (process.env[FEATURE_INTEGRATION_TEST_ENV] !== '1') return paths;
  return [...new Set([...paths, ...(config?.testPaths ?? [])])].sort();
}

function assertFeatureAcceptanceReady(feature, snapshot) {
  if (snapshot.membership.length === 0) throw tinyError('FEATURE_NOT_FOUND', `feature has no labelled tasks: ${feature}`);
  const rejected = snapshot.membership
    .filter((item) => !item.retired && (snapshot.statuses[item.id] !== 'accepted' || !snapshot.activeAcceptanceDigests[item.id]))
    .map((item) => ({ id: item.id, status: snapshot.statuses[item.id] }));
  if (rejected.length > 0) {
    throw tinyError('FEATURE_NOT_ACCEPTED', `feature has non-retired tasks that are not accepted: ${rejected.map((item) => `${item.id} (${item.status})`).join(', ')}`, { tasks: rejected });
  }
}

function featureCurrentEligible(snapshot) {
  return snapshot.membership.length > 0
    && snapshot.membership.every((item) => item.retired || (
      snapshot.statuses[item.id] === 'accepted'
      && Boolean(snapshot.activeAcceptanceDigests[item.id])
    ));
}

function currentFeatureMetadata(snapshot) {
  return {
    membership: structuredClone(snapshot.membership),
    activeAcceptanceDigests: structuredClone(snapshot.activeAcceptanceDigests),
    statuses: structuredClone(snapshot.statuses),
  };
}

function featureStaleness(event, current) {
  const reasons = [];
  if (stableStringify(event.membership) !== stableStringify(current.membership)) reasons.push('labelled task membership changed');
  if (stableStringify(event.activeAcceptanceDigests) !== stableStringify(current.activeAcceptanceDigests)) reasons.push('active task acceptance digests changed');
  for (const item of current.membership) {
    if (!item.retired && current.statuses[item.id] !== 'accepted') reasons.push(`task ${item.id} is currently ${current.statuses[item.id]}`);
  }
  return { stale: reasons.length > 0, reasons };
}

async function liveFeatureReport(root, feature, snapshot, usageRecords) {
  return buildUsageReport({ projectRoot: root, feature, tasks: snapshot.reportTasks, usageRecords });
}

function latestFeatureEvent(events, feature) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index].feature === feature) return events[index];
  }
  return undefined;
}

async function featureIntegrationState(root, feature, current, event, resolved) {
  const config = featureIntegrationConfigFor(resolved?.config?.featureIntegration, feature);
  const protectedPaths = featureIntegrationProtectedPaths(current, config);
  return featureIntegrationFreshness(root, {
    feature,
    eventIntegration: event?.integration,
    membership: current.membership,
    activeAcceptanceDigests: current.activeAcceptanceDigests,
    config,
    protectedPaths,
  });
}

export async function reportFeature(projectRoot, options = {}) {
  return withFeatureReport(projectRoot, options, (report) => report);
}

// Keep final consumers under the same lock as the acceptance snapshot.
export async function withFeatureReport(projectRoot, options, callback) {
  const feature = validateFeature(options.feature);
  const root = await canonicalProjectRoot(projectRoot);
  const info = await layout(root, { create: true });
  return withExclusiveLock(info.lock, async () => {
    const state = await readState(info);
    const current = await inspectFeature(root, state, feature);
    const event = latestFeatureEvent(await readFeatureEvents(root), feature);
    const resolved = await resolveConfig(root);
    const integration = await featureIntegrationState(root, feature, current, event, resolved);
    if (!event) {
      return callback({
        feature,
        accepted: false,
        stale: integration.fresh === false,
        ...(integration.fresh === false ? { staleReasons: integration.reasons } : {}),
        eligible: integration.fresh && featureCurrentEligible(current),
        integration,
        current: currentFeatureMetadata(current),
        report: await withUsageLedgerLock(root, (usageRecords) => liveFeatureReport(root, feature, current, usageRecords)),
      });
    }
    const stale = featureStaleness(event, current);
    const staleReasons = [...stale.reasons, ...integration.reasons];
    return callback({
      feature,
      accepted: true,
      stale: staleReasons.length > 0,
      staleReasons,
      eligible: !stale.stale && integration.fresh && featureCurrentEligible(current),
      integration,
      current: currentFeatureMetadata(current),
      acceptance: event,
      report: event.report,
    });
  });
}

export async function acceptFeature(projectRoot, options = {}) {
  const feature = validateFeature(options.feature);
  const by = requireText(options.by, 'feature acceptance by');
  const reason = requireText(options.reason, 'feature acceptance reason');
  const root = await canonicalProjectRoot(projectRoot);
  const info = await layout(root, { create: true });
  return withExclusiveLock(info.lock, async () => {
    const state = await readState(info);
    let current = await inspectFeature(root, state, feature);
    assertFeatureAcceptanceReady(feature, current);
    const resolved = await resolveConfig(root);
    const integrationConfig = featureIntegrationConfigFor(resolved.config.featureIntegration, feature);
    if (integrationConfig === undefined) {
      throw tinyError('FEATURE_INTEGRATION_CONFIG', `feature acceptance requires a configured integration command for ${feature}`, { feature });
    }
    const testProtectedPaths = process.env[FEATURE_INTEGRATION_TEST_ENV] === '1'
      ? [...new Set([...current.protectedPaths, ...(options.integrationProtectedPaths ?? integrationConfig.testPaths ?? [])])].sort()
      : current.protectedPaths;
    const integration = await runFeatureIntegration(root, {
      feature,
      membership: current.membership,
      activeAcceptanceDigests: current.activeAcceptanceDigests,
      config: integrationConfig,
      protectedPaths: testProtectedPaths,
      ...(options.integrationRunner === undefined ? {} : { runner: options.integrationRunner }),
    });
    const afterState = await readState(info);
    const after = await inspectFeature(root, afterState, feature);
    if (stableStringify(after.membership) !== stableStringify(current.membership)
      || stableStringify(after.activeAcceptanceDigests) !== stableStringify(current.activeAcceptanceDigests)) {
      throw tinyError('FEATURE_INTEGRATION_STALE', 'feature membership or task acceptance changed while the integration check was running');
    }
    const afterConfig = featureIntegrationConfigFor((await resolveConfig(root)).config.featureIntegration, feature);
    if (afterConfig === undefined) throw tinyError('FEATURE_INTEGRATION_STALE', 'feature integration configuration was removed while the check was running');
    const afterIntegration = await featureIntegrationFreshness(root, {
      feature,
      eventIntegration: integration.reference,
      membership: after.membership,
      activeAcceptanceDigests: after.activeAcceptanceDigests,
      config: afterConfig,
      protectedPaths: featureIntegrationProtectedPaths(after, afterConfig),
    });
    if (!afterIntegration.fresh) {
      throw tinyError('FEATURE_INTEGRATION_STALE', 'feature integration evidence became stale before acceptance', { reasons: afterIntegration.reasons });
    }
    current = after;
    // Keep the same freshness check immediately before the ledger append. A
    // state/config/source change after the first post-run read must not turn
    // an old retained proof into a new acceptance event.
    return withUsageLedgerLock(root, async (usageRecords) => {
      const finalState = await readState(info);
      const final = await inspectFeature(root, finalState, feature);
      const finalConfig = featureIntegrationConfigFor((await resolveConfig(root)).config.featureIntegration, feature);
      if (finalConfig === undefined) throw tinyError('FEATURE_INTEGRATION_STALE', 'feature integration configuration was removed before acceptance');
      const finalIntegration = await featureIntegrationFreshness(root, {
        feature,
        eventIntegration: integration.reference,
        membership: final.membership,
        activeAcceptanceDigests: final.activeAcceptanceDigests,
        config: finalConfig,
        protectedPaths: featureIntegrationProtectedPaths(final, finalConfig),
      });
      if (!finalIntegration.fresh) {
        throw tinyError('FEATURE_INTEGRATION_STALE', 'feature integration evidence became stale before acceptance', { reasons: finalIntegration.reasons });
      }
      if (stableStringify(final.membership) !== stableStringify(current.membership)
        || stableStringify(final.activeAcceptanceDigests) !== stableStringify(current.activeAcceptanceDigests)) {
        throw tinyError('FEATURE_INTEGRATION_STALE', 'feature membership or task acceptance changed before acceptance');
      }
      const report = await liveFeatureReport(root, feature, final, usageRecords);
      const event = createFeatureAcceptanceEvent({
        feature,
        by,
        reason,
        membership: final.membership,
        activeAcceptanceDigests: final.activeAcceptanceDigests,
        integration: integration.reference,
        report,
      });
      const appended = await appendFeatureEvent(root, event);
      return {
        feature,
        accepted: true,
        stale: false,
        current: currentFeatureMetadata(final),
        integration: integration.reference,
        acceptance: appended,
        report: appended.report,
      };
    });
  });
}

async function phaseQualification(root, gate) {
  const qualification = gate?.qualification;
  if (!qualification || qualification.required === false) return undefined;
  const resolved = await resolveConfig(root, { worker: qualification.worker });
  const configured = resolved.config.qualification ?? {};
  const enforced = {
    ...resolved,
    config: {
      ...resolved.config,
      qualification: { ...configured, mode: 'enforce' },
    },
  };
  const assessment = await assessQualification({
    projectRoot: root,
    resolved: enforced,
    workerName: qualification.worker,
    role: qualification.role,
  });
  if (assessment.status !== 'qualified' || typeof assessment.path !== 'string' || typeof assessment.recordDigest !== 'string') {
    throw tinyError('PHASE_QUALIFICATION_REQUIRED', `worker ${qualification.worker} is not currently qualified for ${qualification.role}`, { qualification: assessment });
  }
  const retained = await readQualificationRecord(root, assessment.path);
  return {
    worker: qualification.worker,
    role: qualification.role,
    recordDigest: assessment.recordDigest,
    recordPath: retained.path,
    recordSha256: retained.sha256,
    identityDigest: digestJson(assessment.identity),
  };
}

function phaseCallbacks(root, policy) {
  const resolver = async (producer) => phaseQualification(root, {
    qualification: { worker: producer.worker, role: producer.role, required: true },
  });
  return {
    policy,
    qualificationResolver: resolver,
  };
}

async function resolvedPhasePolicy(root, options = {}) {
  const resolved = await resolveConfig(root, { worker: options.worker });
  return { resolved, policy: resolved.config.phaseGates };
}

export async function recordResearch(projectRoot, options = {}) {
  const root = await canonicalProjectRoot(projectRoot);
  const { policy } = await resolvedPhasePolicy(root, options);
  return recordResearchDecision(root, { ...options, ...phaseCallbacks(root, policy) });
}

export async function recordPhase(projectRoot, options = {}) {
  if (options.phase !== undefined && options.phase !== 'research') {
    throw tinyError('PHASE_UNSUPPORTED', `phase ${options.phase} cannot be recorded yet`, { phase: options.phase });
  }
  return recordResearch(projectRoot, options);
}

export async function phaseStatus(projectRoot, options = {}) {
  const root = await canonicalProjectRoot(projectRoot);
  const { policy } = await resolvedPhasePolicy(root, options);
  return phaseStatusGate(root, { ...options, ...phaseCallbacks(root, policy) });
}

export async function advancePhase(projectRoot, options = {}) {
  const root = await canonicalProjectRoot(projectRoot);
  const { policy } = await resolvedPhasePolicy(root, options);
  return advancePhaseGate(root, { ...options, ...phaseCallbacks(root, policy) });
}

// `state` is the controller state the caller has just read; without it the state is read here.
export async function controllerStatus(projectRoot, { feature, state: given } = {}) {
  const selectedFeature = feature === undefined ? undefined : validateFeature(feature);
  const root = await canonicalProjectRoot(projectRoot);
  const info = await layout(root, { create: false });
  const state = given ?? await readState(info);
  const tasks = [];
  const cache = new Map();
  for (const task of Object.values(state.tasks)) {
    const inspected = await inspectTask(root, state, task, new Set(), cache);
    const verifications = await latestVerifications(root, task, inspected);
    tasks.push({ ...publicTask(task, inspected), ...(verifications.length > 0 ? { verifications } : {}) });
  }
  const order = topologicalOrder(state.tasks);
  const orderById = new Map(order.map((id, index) => [id, index + 1]));
  const dependentsById = new Map(order.map((id) => [id, []]));
  for (const task of Object.values(state.tasks)) {
    if (task.closure) continue;
    for (const dependency of task.dependsOn) {
      if (dependentsById.has(dependency)) dependentsById.get(dependency).push(task.id);
    }
  }
  const enriched = tasks.map((task) => ({
    ...task,
    order: orderById.get(task.id),
    dependents: [...dependentsById.get(task.id)].sort(),
  }));
  return {
    schemaVersion: 1,
    ...(selectedFeature === undefined ? {} : { feature: selectedFeature }),
    tasks: selectedFeature === undefined ? enriched : enriched.filter((task) => task.feature === selectedFeature),
  };
}

export async function controllerNext(projectRoot) {
  const result = await controllerStatus(projectRoot);
  const candidate = result.tasks.find((task) => !SETTLED_STATUSES.includes(task.status));
  if (!candidate) return { ...result, next: null };
  const action = candidate.status === 'ready' ? 'ready' : candidate.status;
  return { ...result, next: { action, taskId: candidate.id } };
}

export async function configShow(projectRoot, options = {}) {
  return resolveConfig(projectRoot, options);
}

export async function configValidate(projectRoot, options = {}) {
  const resolved = await resolveConfig(projectRoot, options);
  return { valid: true, ...resolved };
}

// Order: an explicit --worker, then the worker the task was approved with, then defaultWorker.
export async function selectTaskWorker(projectRoot, taskId, explicitWorker) {
  if (explicitWorker !== undefined) return { workerName: explicitWorker, source: 'option' };
  const root = await canonicalProjectRoot(projectRoot);
  const state = await readState(await layout(root, { create: false }));
  const task = typeof taskId === 'string' && Object.hasOwn(state.tasks, taskId) ? state.tasks[taskId] : undefined;
  if (task?.worker !== undefined) return { workerName: task.worker, source: 'task', ...(task.workerReason ? { reason: task.workerReason } : {}) };
  return { workerName: undefined, source: 'default' };
}

// Escalation is only ever a suggestion: the controller never starts another worker itself.
export function suggestEscalation(workerTiers, workerName, taskId, runId) {
  const index = Array.isArray(workerTiers) ? workerTiers.indexOf(workerName) : -1;
  if (index < 0 || index === workerTiers.length - 1) return undefined;
  const next = workerTiers[index + 1];
  return { suggestedWorker: next, command: `tinysdd worker run --task ${taskId} --worker ${next} --escalated-from ${runId}` };
}

// The continue command for a finished run, as the CLI and the launcher print it (#299).
export async function finishedRunContinuation(projectRoot, { outcome, failureCause, runId, taskId, worker, profile, project, scopeViolations, changedPaths, baseRun }) {
  try {
    const testReviewBlocked = await testReviewBlocksWorker(projectRoot, taskId);
    return continuationFor({ outcome, failureCause, runId, taskId, worker, profile, project, scopeViolations: scopeViolations ?? [], changedPaths: changedPaths ?? [], baseRun, testReviewBlocked });
  } catch (error) {
    // A config or policy problem must not hide a finished run: the result stays, and only the command is unknown (#299).
    return { continueWith: null, continueError: { code: error?.code ?? 'INTERNAL_ERROR', message: error?.message ?? String(error) } };
  }
}

export async function dispatchWorker(projectRoot, options = {}) {
  const root = await canonicalProjectRoot(projectRoot);
  const selection = await selectTaskWorker(root, options.taskId, options.worker);
  const resolved = await resolveConfig(root, { workerName: selection.workerName, profile: options.profile });
  if (!resolved.worker || !resolved.workerName) throw tinyError('WORKER_NOT_SELECTED', 'no worker selected; configure defaultWorker or pass --worker');
  const workerSelection = { ...selection, workerName: resolved.workerName };
  const packet = options.baselineRunId
    ? await resolveBenchmarkPacket(root, options.taskId)
    : await resolveTaskPacket(root, options.taskId);
  const qualification = await assessQualification({
    projectRoot: root,
    resolved,
    workerName: resolved.workerName,
    role: 'implement-slice',
    checksDeclared: packet.checks !== undefined && packet.checks !== null,
    runtime: options.runtime,
  });
  let adapter;
  try {
    adapter = await import(new URL('./worker.mjs', import.meta.url));
  } catch (error) {
    if (error?.code === 'ERR_MODULE_NOT_FOUND') throw tinyError('WORKER_UNAVAILABLE', 'worker adapter is not available yet (src/worker.mjs)');
    throw error;
  }
  if (typeof adapter.runWorker !== 'function') throw tinyError('WORKER_UNAVAILABLE', 'src/worker.mjs does not export runWorker');
  const result = await withSliceTestWorkerGate(root, options, (reviewFeedback) => adapter.runWorker({
    projectRoot: root,
    packet: reviewFeedback === undefined ? packet : { ...packet, review: reviewFeedback },
    worker: resolved.worker,
    profile: resolved.profile,
    limitProvenance: resolved.limitProvenance,
    runtime: options.runtime,
    qualification,
    baseRunId: options.baseRunId,
    baselineRunId: options.baselineRunId,
    signal: options.signal,
    selection: workerSelection,
    escalatedFrom: options.escalatedFrom,
  }));
  const escalation = result && typeof result === 'object' && result.outcome !== undefined && result.outcome !== 'completed'
    ? suggestEscalation(resolved.config.workerTiers, resolved.workerName, options.taskId, result.runId)
    : undefined;
  // A run that stopped at a limit names the command that continues from its candidate (#299).
  const continuation = result && typeof result === 'object' && result.outcome !== undefined
    ? await finishedRunContinuation(root, { ...result, taskId: options.taskId, worker: resolved.workerName, profile: options.profile, project: options.project })
    : null;
  const extra = { ...(escalation === undefined ? {} : { escalation }), ...(continuation ?? {}) };
  return Object.keys(extra).length === 0 ? result : { ...result, ...extra };
}

export function createController(projectRoot) {
  return {
    init: (options) => initProject(projectRoot, options),
    addTask: (options) => addTask(projectRoot, options),
    updateTask: (options) => updateTask(projectRoot, options),
    approveTask: (options) => approveTask(projectRoot, options),
    applyTask: (options) => applyTask(projectRoot, options),
    verifyTask: (options) => verifyTask(projectRoot, options),
    closeTask: (options) => closeTask(projectRoot, options),
    supersedeTask: (options) => supersedeTask(projectRoot, options),
    reviewTask: (options) => reviewTask(projectRoot, options),
    acceptFeature: (options) => acceptFeature(projectRoot, options),
    reportFeature: (options) => reportFeature(projectRoot, options),
    recordResearch: (options) => recordResearch(projectRoot, options),
    recordPhase: (options) => recordPhase(projectRoot, options),
    phaseStatus: (options) => phaseStatus(projectRoot, options),
    advancePhase: (options) => advancePhase(projectRoot, options),
    status: (options) => controllerStatus(projectRoot, options),
    next: () => controllerNext(projectRoot),
    packet: (taskId) => resolveTaskPacket(projectRoot, taskId),
    config: (options) => resolveConfig(projectRoot, options),
    worker: (options) => dispatchWorker(projectRoot, options),
  };
}

export { publicError, TinySDDError };
