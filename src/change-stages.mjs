// Change stages (#256): derived progress and operator approvals for the three
// documents of a change (brief, design, slices). Nothing here is stored as a
// stage; approvals bind the exact bytes of a document and live in controller
// state (`changeApprovals` in .tinysdd/runs/controller.json), never in a
// source document.
import { lstat, mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import {
  addTask,
  applyPlanUpdate,
  confirmationPlanFor,
  inspectTaskStatus,
  mutateControllerState,
  planRegistrationDiff,
  readControllerState,
  retainedCopyIndex,
} from './controller.mjs';
import { parseChangeDocument, readBounded, validateChange } from './change-format.mjs';
import { parseChecksManifest } from './checks-manifest.mjs';
import { dependencyMountMissingMessage, missingDependencyMounts } from './check-channel.mjs';
import { FEATURE_EVENTS_RELATIVE_PATH, readFeatureEvents } from './feature-events.mjs';
import {
  assertInternalPath,
  assertNoSymlinkPath,
  atomicWriteFile,
  canonicalProjectRoot,
  ensureDirectory,
  fileExists,
  sha256,
  stableStringify,
  tinyError,
} from './fs-utils.mjs';

export const CHANGE_STAGE_SCHEMA_VERSION = 1;
export const CHANGE_DOCUMENTS = Object.freeze(['brief', 'design', 'slices']);
export const CHANGE_STAGES = Object.freeze(['idea', 'brief', 'design', 'slices', 'build', 'accepted']);

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
const RESERVED_IDS = new Set(['archive']);
const DIGEST_PATTERN = /^[a-f0-9]{64}$/u;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_DOC_FILES = 1024;
const MAX_DOC_BYTES = 32 * 1024 * 1024;
const MAX_TITLE_CHARS = 200;
const DEFAULT_BUDGET = Object.freeze({ maxImplementationFiles: 2, maxSliceTestFiles: 1, maxCompiledContextBytes: 65536 });

function requireText(value, label) {
  if (typeof value !== 'string' || value.trim().length === 0) throw tinyError('INVALID_ARGUMENT', `${label} must be nonempty`);
  return value;
}

export function validateChangeId(value) {
  if (typeof value !== 'string' || !ID_PATTERN.test(value) || RESERVED_IDS.has(value)) {
    throw tinyError('INVALID_CHANGE_ID', 'change id must use lowercase letters, digits, hyphens or underscores (at most 64 characters, not "archive")', { id: value });
  }
  return value;
}

function validateDoc(value) {
  if (!CHANGE_DOCUMENTS.includes(value)) {
    throw tinyError('CHANGE_DOC_UNKNOWN', `--doc must be one of ${CHANGE_DOCUMENTS.join(', ')}`, { doc: value });
  }
  return value;
}

function paths(id) {
  const dir = `changes/${id}`;
  return {
    dir,
    change: `${dir}/change.json`,
    title: `${dir}/title.txt`,
    proposal: `${dir}/proposal.md`,
    design: `${dir}/design.md`,
    featureChecks: `${dir}/feature-checks.json`,
    slices: `${dir}/slices`,
  };
}

function sortedFiles(files) {
  return [...files].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
}

// The digest covers the exact bytes of every file of the document, in path
// order, so any edit, addition or removal changes it.
export function documentDigest(files) {
  if (files.length === 0) return null;
  return sha256(sortedFiles(files).map((file) => `${file.path}\0${file.sha256}\n`).join(''));
}

// The bound files whose bytes the plan's preparation hashed differently: an
// edit between the digest comparison and validation. A file the plan does not
// list is not bound by it and is not reported.
export function driftedBoundFiles(boundFiles, preparation) {
  const approved = new Map(boundFiles.map((file) => [file.path, file]));
  const drifted = new Set();
  for (const item of preparation) {
    const file = approved.get(item.path);
    if (file && (!item.exists || item.sha256 !== file.sha256)) drifted.add(file);
  }
  return [...drifted];
}

async function readOne(root, projectPath) {
  const absolute = join(root, ...projectPath.split('/'));
  await assertNoSymlinkPath(absolute, { allowMissing: true });
  let info;
  try {
    info = await lstat(absolute);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
  if (!info.isFile()) throw tinyError('INVALID_FILE', `${projectPath} must be a regular file`, { path: projectPath });
  if (info.size > MAX_FILE_BYTES) {
    throw tinyError('ARTIFACT_READ_LIMIT', `${projectPath} exceeds the ${MAX_FILE_BYTES}-byte ordinary-file limit`, { path: projectPath, bytes: info.size, limit: MAX_FILE_BYTES });
  }
  const bytes = await readFile(absolute);
  return { path: projectPath, bytes: bytes.byteLength, sha256: sha256(bytes), data: bytes };
}

async function walk(root, directory, found) {
  const absolute = join(root, ...directory.split('/'));
  let entries;
  try {
    await assertNoSymlinkPath(absolute, { allowMissing: true, requireDirectory: true });
    entries = await readdir(absolute, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries.sort((left, right) => (left.name < right.name ? -1 : 1))) {
    const projectPath = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      await walk(root, projectPath, found);
    } else {
      const file = await readOne(root, projectPath);
      if (file) found.push(file);
      if (found.length > MAX_DOC_FILES) throw tinyError('CHANGE_DOC_TOO_LARGE', `slices contain more than ${MAX_DOC_FILES} files`, { limit: MAX_DOC_FILES });
    }
  }
}

async function collectDocument(root, id, doc) {
  const p = paths(id);
  const files = [];
  if (doc === 'brief') {
    const file = await readOne(root, p.proposal);
    if (file) files.push(file);
  } else if (doc === 'design') {
    for (const projectPath of [p.design, p.featureChecks]) {
      const file = await readOne(root, projectPath);
      if (file) files.push(file);
    }
  } else {
    const sliceFiles = [];
    await walk(root, p.slices, sliceFiles);
    if (sliceFiles.length > 0) {
      const descriptor = await readOne(root, p.change);
      if (descriptor) files.push(descriptor);
      files.push(...sliceFiles);
    }
  }
  if (files.reduce((total, file) => total + file.bytes, 0) > MAX_DOC_BYTES) {
    throw tinyError('CHANGE_DOC_TOO_LARGE', `${doc} exceeds ${MAX_DOC_BYTES} bytes`, { doc, limit: MAX_DOC_BYTES });
  }
  return files;
}

// Lenient on purpose: a change that is only partly filled in must still have a status.
async function readDescriptor(root, id) {
  const p = paths(id);
  const dir = join(root, ...p.dir.split('/'));
  let info;
  try {
    await assertNoSymlinkPath(dir, { allowMissing: true, requireDirectory: true });
    info = await lstat(dir);
  } catch (error) {
    if (error?.code === 'ENOENT') info = null;
    else throw error;
  }
  if (!info?.isDirectory()) throw tinyError('CHANGE_NOT_FOUND', `no change ${id}: ${p.dir}/ does not exist`, { id });
  const file = await readOne(root, p.change);
  if (!file) throw tinyError('CHANGE_INVALID', `${p.change} is missing; create the change with \`change new\``, { id, path: p.change });
  let value;
  try {
    value = JSON.parse(file.data.toString('utf8'));
  } catch (error) {
    throw tinyError('CHANGE_INVALID', `${p.change} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, { id, path: p.change });
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw tinyError('CHANGE_INVALID', `${p.change} must contain a JSON object`, { id, path: p.change });
  }
  if (value.id !== id) {
    throw tinyError('CHANGE_ID_MISMATCH', `${p.change} declares id ${JSON.stringify(value.id)} but its directory is ${id}`, { id, declared: value.id });
  }
  let title = null;
  try {
    const titleFile = await readOne(root, p.title);
    if (titleFile) title = titleFile.data.toString('utf8').trim().split('\n')[0].slice(0, MAX_TITLE_CHARS) || null;
  } catch {
    title = null;
  }
  return { value, title };
}

function summarize(files) {
  return sortedFiles(files).map((file) => ({ path: file.path, bytes: file.bytes, sha256: file.sha256 }));
}

function documentView(doc, files, record) {
  const digest = documentDigest(files);
  let state;
  if (record?.kind === 'skipped') state = 'skipped';
  else if (files.length === 0) state = 'missing';
  else if (record?.kind === 'approved') state = record.digest === digest ? 'approved' : 'stale';
  else state = 'draft';
  return {
    doc,
    state,
    digest,
    files: summarize(files),
    approval: record?.kind === 'approved' ? { by: record.by, at: record.approvedAt, digest: record.digest } : null,
    skip: record?.kind === 'skipped' ? { by: record.by, at: record.skippedAt, reason: record.reason } : null,
  };
}

function settled(view) {
  return view.state === 'approved' || view.state === 'skipped';
}

export function deriveStage({ documents, registered, accepted }) {
  if (documents.brief.state === 'missing') return 'idea';
  for (const doc of CHANGE_DOCUMENTS) {
    if (!settled(documents[doc])) return doc;
  }
  if (!registered) return 'slices';
  return accepted ? 'accepted' : 'build';
}

const NEXT_ACTIONS = {
  idea: 'write-brief',
  brief: 'approve-brief',
  design: 'approve-design',
  slices: 'approve-slices',
};

function nextAction(stage, documents, registered) {
  if (stage === 'build') return 'run-tasks';
  if (stage === 'accepted') return 'none';
  const doc = stage === 'idea' ? 'brief' : stage;
  if (stage === 'slices' && settled(documents.slices) && !registered) return 'register';
  if (documents[doc].state === 'missing') return `write-${doc}`;
  return NEXT_ACTIONS[stage];
}

function sliceIds(descriptor, files) {
  const listed = Array.isArray(descriptor.slices) ? descriptor.slices : [];
  const byPath = new Map(files.map((file) => [file.path, file]));
  const ids = [];
  for (const path of listed) {
    const file = typeof path === 'string' ? byPath.get(path) : undefined;
    if (!file) continue;
    try {
      const value = JSON.parse(file.data.toString('utf8'));
      if (typeof value?.id === 'string') ids.push(value.id);
    } catch {
      // An unreadable slice descriptor is reported by validation, not here.
    }
  }
  return ids;
}

function taskMembership(state, id) {
  return Object.values(state.tasks)
    .filter((task) => task.feature === id)
    .sort((left, right) => (left.id < right.id ? -1 : 1))
    .map((task) => ({ id: task.id, retired: Boolean(task.closure) }));
}

function acceptanceFor(events, state, id) {
  let event;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index].feature === id) {
      event = events[index];
      break;
    }
  }
  if (!event) return null;
  // Cheap membership check only; `feature report` decides full freshness.
  if (stableStringify(event.membership) !== stableStringify(taskMembership(state, id))) return null;
  return { eventId: event.id, by: event.by, at: event.timestamp };
}

async function inspect(root, id, state, events) {
  const { value: descriptor, title } = await readDescriptor(root, id);
  const records = state.changeApprovals?.[id] ?? {};
  const documents = {};
  let sliceFiles = [];
  for (const doc of CHANGE_DOCUMENTS) {
    const files = await collectDocument(root, id, doc);
    if (doc === 'slices') sliceFiles = files;
    documents[doc] = documentView(doc, files, records[doc]);
  }
  const expected = sliceIds(descriptor, sliceFiles);
  const live = new Set(taskMembership(state, id).map((task) => task.id));
  const registered = expected.length > 0 && expected.every((sliceId) => live.has(sliceId));
  const acceptance = registered ? acceptanceFor(events, state, id) : null;
  const stage = deriveStage({ documents, registered, accepted: acceptance !== null });
  return {
    id,
    title,
    stage,
    next: nextAction(stage, documents, registered),
    documents,
    registration: {
      expected: expected.slice().sort(),
      registered: expected.filter((sliceId) => live.has(sliceId)).sort(),
      complete: registered,
    },
    acceptance,
  };
}

// Reading the ledger takes its lock and so creates .tinysdd; skip it when there is none.
async function readEvents(root) {
  if (!await fileExists(join(root, ...FEATURE_EVENTS_RELATIVE_PATH.split('/')))) return [];
  return readFeatureEvents(root);
}

function failure(error) {
  return { code: typeof error?.code === 'string' ? error.code : 'CHANGE_INVALID', message: error instanceof Error ? error.message : String(error) };
}

/** Create `changes/<id>/` with a skeleton descriptor. No document is written. */
export async function createChange(projectRoot, options = {}) {
  const id = validateChangeId(options.id);
  const title = requireText(options.title, 'change title').trim();
  if (title.length > MAX_TITLE_CHARS || /[\r\n]/u.test(title)) {
    throw tinyError('INVALID_ARGUMENT', `change title must be one line of at most ${MAX_TITLE_CHARS} characters`);
  }
  const root = await canonicalProjectRoot(projectRoot);
  const p = paths(id);
  await ensureDirectory(join(root, 'changes'));
  const dir = join(root, ...p.dir.split('/'));
  try {
    await mkdir(dir);
  } catch (error) {
    if (error?.code === 'EEXIST') throw tinyError('CHANGE_EXISTS', `change ${id} already exists: ${p.dir}/`, { id });
    throw error;
  }
  // The skeleton has the exact keys the validator reads; the empty lists mean
  // `change validate` refuses it until slices, deltas and tests are written.
  const descriptor = {
    schemaVersion: 1,
    id,
    proposal: p.proposal,
    design: p.design,
    specDeltas: [],
    slices: [],
    budget: { ...DEFAULT_BUDGET },
    featureTests: [],
    featureChecks: p.featureChecks,
    integration: [],
  };
  await atomicWriteFile(join(dir, 'change.json'), `${JSON.stringify(descriptor, null, 2)}\n`, { mode: 0o644 });
  await atomicWriteFile(join(dir, 'title.txt'), `${title}\n`, { mode: 0o644 });
  return { schemaVersion: CHANGE_STAGE_SCHEMA_VERSION, id, title, path: p.dir, descriptor: p.change, stage: 'idea' };
}

/** Cheap overview: no validation or compilation; one broken change never fails the list. */
export async function listChanges(projectRoot) {
  const root = await canonicalProjectRoot(projectRoot);
  const changesDir = join(root, 'changes');
  let entries = [];
  try {
    await assertNoSymlinkPath(changesDir, { allowMissing: true, requireDirectory: true });
    entries = await readdir(changesDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const state = await readControllerState(root);
  const events = await readEvents(root);
  const changes = [];
  for (const entry of entries.sort((left, right) => (left.name < right.name ? -1 : 1))) {
    if (RESERVED_IDS.has(entry.name) || !(entry.isDirectory() || entry.isSymbolicLink())) continue;
    const id = entry.name;
    try {
      validateChangeId(id);
      const view = await inspect(root, id, state, events);
      changes.push({
        id,
        title: view.title,
        valid: true,
        stage: view.stage,
        next: view.next,
        documents: Object.fromEntries(CHANGE_DOCUMENTS.map((doc) => {
          const { state: docState, digest, approval, skip } = view.documents[doc];
          return [doc, { state: docState, digest, approval, skip }];
        })),
        accepted: view.acceptance !== null,
      });
    } catch (error) {
      changes.push({ id, title: null, valid: false, stage: null, error: failure(error) });
    }
  }
  return { schemaVersion: CHANGE_STAGE_SCHEMA_VERSION, changes };
}

function wrapInvalid(doc, error) {
  const issues = Array.isArray(error?.details?.issues) ? error.details.issues.slice(0, 3).map((issue) => issue.message) : [];
  const message = `${doc} is not valid: ${[error instanceof Error ? error.message : String(error), ...issues].join('; ')}`;
  return tinyError('CHANGE_DOC_INVALID', message, { doc, cause: typeof error?.code === 'string' ? error.code : undefined });
}

// Every file a slice or the change names must sit inside the digested tree, or
// an edit to it would not make the approval stale.
function assertBound(id, descriptor, validated) {
  const p = paths(id);
  const inside = (path, prefix) => path === prefix || path.startsWith(`${prefix}/`);
  const outside = [];
  if (descriptor.proposal !== p.proposal) outside.push(`proposal must be ${p.proposal}`);
  if (descriptor.design !== p.design) outside.push(`design must be ${p.design}`);
  if (descriptor.featureChecks !== p.featureChecks) outside.push(`featureChecks must be ${p.featureChecks}`);
  for (const path of descriptor.slices) {
    if (!inside(path, p.slices)) outside.push(`slice descriptor ${path} must be under ${p.slices}/`);
  }
  for (const slice of validated?.slices ?? []) {
    for (const key of ['brief', 'context', 'checks']) {
      const path = slice.value[key];
      if (!inside(path, p.slices)) outside.push(`slice ${slice.value.id} ${key} ${path} must be under ${p.slices}/`);
    }
  }
  if (outside.length > 0) {
    throw tinyError('CHANGE_DOC_INVALID', `slices is not valid: ${outside.slice(0, 3).join('; ')}`, { doc: 'slices', cause: 'CHANGE_LAYOUT_UNBOUND', problems: outside });
  }
}

async function validateDocument(root, id, doc) {
  const p = paths(id);
  try {
    if (doc === 'brief') {
      const file = await readBounded(root, p.proposal, { label: 'proposal.md' });
      if (file.text.trim().length === 0) throw tinyError('ARTIFACT_FORMAT_INVALID', 'proposal.md is empty');
    } else if (doc === 'design') {
      const design = await readBounded(root, p.design, { label: 'design.md' });
      if (design.text.trim().length === 0) throw tinyError('ARTIFACT_FORMAT_INVALID', 'design.md is empty');
      const checks = await readBounded(root, p.featureChecks, { label: 'feature-checks.json' });
      parseChecksManifest(checks.text);
    } else {
      const descriptor = await readBounded(root, p.change, { label: 'change.json' });
      const parsed = parseChangeDocument(descriptor.text);
      if (parsed.id !== id) throw tinyError('ARTIFACT_FORMAT_INVALID', `change.json declares id ${parsed.id}`);
      const validated = await validateChange({ projectRoot: root, changePath: p.change, requireReady: true });
      assertBound(id, parsed, validated);
      return validated;
    }
  } catch (error) {
    if (error?.code === 'CHANGE_DOC_INVALID') throw error;
    throw wrapInvalid(doc, error);
  }
  return null;
}

// Every earlier document must be settled, not only the one before it: an
// approved slices under a stale brief would be approved against an outdated brief.
function assertPrevious(view, doc, verb) {
  const previous = CHANGE_DOCUMENTS.slice(0, CHANGE_DOCUMENTS.indexOf(doc)).find((item) => !settled(view.documents[item]));
  if (previous === undefined) return;
  const state = view.documents[previous].state;
  throw tinyError('CHANGE_PREVIOUS_NOT_APPROVED', `${previous} must be approved${previous === 'design' ? ' or skipped' : ''} before ${doc} can be ${verb} (it is ${state})`, { doc, previous, previousState: state });
}

// Everything approve checks before it records, so `change status` can show the
// same refusal the command would give.
async function assertApprovable(root, id, view, doc) {
  const current = view.documents[doc];
  if (current.digest === null) throw tinyError('CHANGE_DOC_MISSING', `${doc} does not exist yet: write ${paths(id)[doc === 'brief' ? 'proposal' : doc === 'design' ? 'design' : 'slices']}`, { doc });
  assertPrevious(view, doc, 'approved');
  return validateDocument(root, id, doc);
}

async function approvableReport(root, id, view, doc) {
  try {
    await assertApprovable(root, id, view, doc);
    return { ok: true };
  } catch (error) {
    return { ok: false, ...failure(error) };
  }
}

/** One change with per-document state, digests, approvals and the derived stage. */
export async function changeStatus(projectRoot, options = {}) {
  const id = validateChangeId(options.id);
  const root = await canonicalProjectRoot(projectRoot);
  const state = await readControllerState(root);
  const events = await readEvents(root);
  const view = await inspect(root, id, state, events);
  for (const doc of CHANGE_DOCUMENTS) {
    const current = view.documents[doc];
    current.approvable = current.state === 'draft' || current.state === 'stale'
      ? await approvableReport(root, id, view, doc)
      : null;
  }
  // A re-cut plan that the registered tasks do not follow yet: name the next step, even when every document is approved.
  // A plan that cannot be read is shown as a problem, and the next step is to fix the slices, never to run tasks.
  const differences = await planDifferences(root, id, { state, events });
  if (differences?.problem) {
    view.registration.problem = differences.problem;
    // A cited file can stop matching through ordinary progress; registered tasks keep their own copies and can run.
    if (view.stage !== 'accepted' && !view.registration.complete) view.next = 'fix-slices';
  } else if (differences !== null) {
    const count = differences.updates.length + differences.named.length + differences.news.length;
    // Before the first registration every slice is new; that is no difference from registered tasks.
    const anyRegistered = view.registration.registered.length > 0 || differences.named.length > 0;
    if (anyRegistered && count > 0) {
      view.registration.differences = {
        digest: differences.digest,
        open: differences.updates.map((item) => item.id),
        named: differences.named.map((item) => ({ id: item.id, status: item.status })),
        news: differences.news,
      };
      // A planned slice with a closed id needs a new id in the slices first; register refuses it until then.
      if (differences.named.some((item) => item.status === 'closed')) view.next = 'fix-slices';
      // An accepted difference alone is nothing change register can resolve, so it must not hide the next step.
      else if (differences.updates.length + differences.news.length > 0 || differences.named.some((item) => item.status !== 'accepted' && item.accepted !== true)) view.next = 'register';
    }
  }
  return { schemaVersion: CHANGE_STAGE_SCHEMA_VERSION, ...view, confirmation: await confirmationView(root, state, id) };
}

// The accepted slices that `change confirm` would settle, each changed shared
// document with an older retained copy for a diff when one exists, and the
// accepted slices that it cannot settle.
async function confirmationView(root, state, id) {
  const plan = await confirmationPlanFor(root, state, id);
  const featureTaskIds = new Set(Object.values(state.tasks).filter((task) => task.feature === id).map((task) => task.id));
  const copies = await retainedCopyIndex(root, featureTaskIds);
  const tasks = [];
  for (const item of plan.tasks) {
    const documents = [];
    for (const doc of item.documents) {
      const oldCopy = doc.approved.exists ? await copies.find(item.id, doc.path, doc.approved.sha256) : null;
      documents.push({
        path: doc.path,
        approved: doc.approved.exists ? { bytes: doc.approved.bytes, sha256: doc.approved.sha256 } : null,
        current: doc.current ? { bytes: doc.current.bytes, sha256: doc.current.sha256 } : null,
        oldCopy,
        ...(oldCopy === null ? { note: 'no old copy is retained; use git to see the change' } : {}),
      });
    }
    tasks.push({ id: item.id, documents });
  }
  return { digest: plan.digest, tasks, refused: plan.refused };
}

/** Record approval of exactly the bytes whose digest the operator saw. */
export async function approveChangeDocument(projectRoot, options = {}) {
  const id = validateChangeId(options.id);
  const doc = validateDoc(options.doc);
  const by = requireText(options.by, 'approval by').trim();
  const digest = options.digest;
  if (typeof digest !== 'string' || !DIGEST_PATTERN.test(digest)) {
    throw tinyError('INVALID_DIGEST', '--digest must be the 64-character lowercase SHA-256 digest shown by `change status`', { digest });
  }
  const root = await canonicalProjectRoot(projectRoot);
  return mutateControllerState(root, async (state) => {
    const events = await readEvents(root);
    const view = await inspect(root, id, state, events);
    const current = view.documents[doc];
    if (current.digest === null) await assertApprovable(root, id, view, doc);
    assertPrevious(view, doc, 'approved');
    if (current.digest !== digest) {
      throw tinyError('CHANGE_DIGEST_MISMATCH', `${doc} changed since you looked at it: the files now have digest ${current.digest}, not ${digest}. Review the current ${doc} and approve that digest.`, { doc, expected: digest, actual: current.digest });
    }
    if (current.state === 'approved') {
      return { schemaVersion: CHANGE_STAGE_SCHEMA_VERSION, id, doc, digest, alreadyApproved: true, approval: current.approval, stage: view.stage };
    }
    const validated = await validateDocument(root, id, doc);
    // Re-read after validation: the files must still be the ones that were approved.
    const after = documentDigest(await collectDocument(root, id, doc));
    if (after !== digest) {
      throw tinyError('CHANGE_DIGEST_MISMATCH', `${doc} changed while it was being validated (digest now ${after}); review it again`, { doc, expected: digest, actual: after });
    }
    const approvedAt = new Date().toISOString();
    state.changeApprovals = { ...(state.changeApprovals ?? {}) };
    state.changeApprovals[id] = { ...(state.changeApprovals[id] ?? {}), [doc]: { kind: 'approved', digest, by, approvedAt } };
    const next = await inspect(root, id, state, events);
    const warnings = (validated?.warnings ?? []).map((warning) => ({ code: warning.code, message: warning.message }));
    return { schemaVersion: CHANGE_STAGE_SCHEMA_VERSION, id, doc, digest, alreadyApproved: false, approval: { by, at: approvedAt, digest }, stage: next.stage, ...(warnings.length > 0 ? { warnings } : {}) };
  });
}

/** Mark the design as not needed for a small change. */
export async function skipChangeDocument(projectRoot, options = {}) {
  const id = validateChangeId(options.id);
  const doc = validateDoc(options.doc);
  const by = requireText(options.by, 'skip by').trim();
  const reason = requireText(options.reason, 'skip reason').trim();
  if (doc !== 'design') {
    throw tinyError('CHANGE_DOC_NOT_SKIPPABLE', `only the design can be skipped, not ${doc}`, { doc });
  }
  const root = await canonicalProjectRoot(projectRoot);
  return mutateControllerState(root, async (state) => {
    const events = await readEvents(root);
    const view = await inspect(root, id, state, events);
    assertPrevious(view, doc, 'skipped');
    const skippedAt = new Date().toISOString();
    state.changeApprovals = { ...(state.changeApprovals ?? {}) };
    state.changeApprovals[id] = { ...(state.changeApprovals[id] ?? {}), [doc]: { kind: 'skipped', by, reason, skippedAt } };
    const next = await inspect(root, id, state, events);
    return { schemaVersion: CHANGE_STAGE_SCHEMA_VERSION, id, doc, skip: { by, at: skippedAt, reason }, stage: next.stage };
  });
}

// What the plan diff names, as the operator reads it: one entry per task.
function describeDifference(item) {
  return {
    id: item.id,
    status: item.status,
    fields: item.fields ?? [],
    changes: item.changes ?? null,
    ...(item.message === undefined ? {} : { message: item.message }),
    ...(item.command === undefined || item.command === null ? {} : { command: item.command }),
    ...(item.applied === undefined ? {} : { applied: item.applied }),
  };
}

function plannedSources(validated) {
  return new Map(validated.slices.map((slice) => [slice.value.id, {
    brief: { path: slice.value.brief, text: slice.brief.text },
    context: { path: slice.value.context, text: slice.context.text },
    checks: { path: slice.value.checks, text: slice.checks.text },
    protect: [...(slice.value.protect ?? [])].sort(),
  }]));
}

/** Differences between the registered tasks and the approved slices, or null while a document is not settled. Reads only. */
// `options.state` and `options.events` are what the caller has just read, so the state is not read twice.
export async function planDifferences(projectRoot, id, options = {}) {
  let root = projectRoot;
  try {
    root = await canonicalProjectRoot(projectRoot);
    const state = options.state ?? await readControllerState(root);
    const events = options.events ?? await readEvents(root);
    const view = await inspect(root, id, state, events);
    if (!CHANGE_DOCUMENTS.every((doc) => settled(view.documents[doc]))) return null;
    const validated = await validateDocument(root, id, 'slices');
    return await planRegistrationDiff(root, state, { feature: id, plan: validated.registrationPlan, sources: plannedSources(validated) });
  } catch (error) {
    // A feature without a change folder (tasks added one by one, or an archived change) has no plan to compare.
    if (error?.code === 'CHANGE_NOT_FOUND' || error?.code === 'INVALID_CHANGE_ID') return null;
    // The plan cannot be checked: its code, message and slice are shown, and nothing else changes.
    return { problem: await planProblem(root, id, error) };
  }
}

// The code, the message and the slice of a plan that cannot be checked. The slice is the one
// whose brief, context, checks or cited resource the message names, when there is one.
async function planProblem(root, id, error) {
  const message = error instanceof Error ? error.message : String(error);
  const code = typeof error?.code === 'string' ? error.code : 'CHANGE_PLAN_UNCHECKED';
  return { code, message, slice: await sliceNamedIn(root, id, message) };
}

async function readJsonIfPresent(root, path) {
  try {
    return JSON.parse(await readFile(join(root, ...path.split('/')), 'utf8'));
  } catch {
    return null;
  }
}

async function sliceNamedIn(root, id, message) {
  const descriptor = await readJsonIfPresent(root, paths(id).change);
  for (const path of Array.isArray(descriptor?.slices) ? descriptor.slices : []) {
    const slice = await readJsonIfPresent(root, path);
    if (typeof slice?.id !== 'string') continue;
    const context = typeof slice.context === 'string' ? await readJsonIfPresent(root, slice.context) : null;
    const resources = (Array.isArray(context?.resources) ? context.resources : []).map((resource) => resource?.path);
    const named = [slice.brief, slice.context, slice.checks, ...resources].filter((value) => typeof value === 'string');
    if (named.some((value) => message.includes(value))) return slice.id;
  }
  return null;
}

/**
 * Register every slice of an approved change as a task, dependencies first. Without
 * `update`, only new slices are registered and the differences of registered tasks are
 * listed. With `update` (and the digest of that list), the open tasks the plan changed
 * are renewed in the same action (#304).
 */
export async function registerChange(projectRoot, options = {}) {
  const id = validateChangeId(options.id);
  const update = options.update === true;
  if (!update && ['by', 'reason', 'digest'].some((key) => options[key] !== undefined)) {
    throw tinyError('INVALID_ARGUMENT', '--by, --reason and --digest go with --update');
  }
  const by = update ? requireText(options.by, 'update by').trim() : undefined;
  const reason = update ? requireText(options.reason, 'update reason').trim() : undefined;
  const digest = update && options.digest !== undefined ? options.digest : null;
  if (digest !== null && (typeof digest !== 'string' || !DIGEST_PATTERN.test(digest))) {
    throw tinyError('INVALID_DIGEST', '--digest must be the 64-character lowercase SHA-256 digest shown by `change register`', { digest });
  }
  const root = await canonicalProjectRoot(projectRoot);
  const state = await readControllerState(root);
  const events = await readEvents(root);
  const view = await inspect(root, id, state, events);
  for (const doc of CHANGE_DOCUMENTS) {
    const current = view.documents[doc];
    if (settled(current)) continue;
    if (current.state === 'stale') {
      throw tinyError('CHANGE_DOC_STALE', `${doc} changed after it was approved; review it and approve its current digest ${current.digest} before registering tasks`, { doc, state: current.state, digest: current.digest });
    }
    throw tinyError('CHANGE_DOC_NOT_APPROVED', `${doc} is ${current.state}; approve it${doc === 'design' ? ' (or skip it)' : ''} before registering tasks`, { doc, state: current.state });
  }
  // The per-file hashes come from the same collection as each digest, so they
  // belong to the digest that was approved.
  const approvedDocs = CHANGE_DOCUMENTS.filter((doc) => view.documents[doc].state === 'approved');
  const boundFiles = approvedDocs.flatMap((doc) => view.documents[doc].files.map((file) => ({ ...file, doc })));
  const validated = await validateDocument(root, id, 'slices');
  for (const doc of approvedDocs) {
    const digest = documentDigest(await collectDocument(root, id, doc));
    if (digest !== view.documents[doc].digest) {
      throw tinyError('CHANGE_DOC_STALE', `${doc} changed while the plan was being built (digest now ${digest}); review and approve it again`, { doc, digest });
    }
  }
  const drifted = driftedBoundFiles(boundFiles, validated.registrationPlan.flatMap((item) => item.preparation));
  if (drifted.length > 0) {
    const docs = [...new Set(drifted.map((file) => file.doc))];
    throw tinyError('CHANGE_DOC_STALE', `${drifted.map((file) => file.path).join(', ')} changed while the plan was being built; review and approve it again`, { doc: docs[0], docs, paths: drifted.map((file) => file.path) });
  }
  const plan = validated.registrationPlan;
  for (const item of plan) {
    const existing = state.tasks[item.id];
    if (existing && existing.feature !== id) {
      throw tinyError('CHANGE_TASK_CONFLICT', `task ${item.id} already exists and belongs to ${existing.feature === undefined ? 'no feature' : `feature ${existing.feature}`}, not ${id}; nothing was registered`, { taskId: item.id, feature: existing.feature ?? null });
    }
  }
  await assertInternalPath(root, ['.tinysdd', 'tasks'], { allowMissing: true });
  const sources = plannedSources(validated);
  const warningsOfPlan = validated.warnings.map((warning) => ({ message: warning.message, code: warning.code }));
  if (update) {
    const done = await applyPlanUpdate(root, { feature: id, plan, sources, by, reason, digest });
    const stateAfter = await readControllerState(root);
    const after = await inspect(root, id, stateAfter, events);
    // The accepted slices that wait for change confirm, and the order in which the renewed tasks are approved.
    const waiting = await confirmationView(root, stateAfter, id);
    return {
      schemaVersion: CHANGE_STAGE_SCHEMA_VERSION,
      id,
      registered: done.registered,
      alreadyRegistered: done.alreadyRegistered,
      updated: done.updated,
      approvalOrder: done.approvalOrder,
      stillDiffering: done.stillDiffering.map(describeDifference),
      confirmation: waiting.tasks.length > 0 ? { digest: waiting.digest, tasks: waiting.tasks.map((item) => item.id) } : null,
      differences: [],
      digest: done.digest,
      warnings: [...done.warnings.map((warning) => ({ taskId: warning.taskId, message: warning.message })), ...warningsOfPlan],
      stage: after.stage,
    };
  }
  const registered = [];
  const warnings = [];
  for (const item of plan) {
    if (state.tasks[item.id] !== undefined) continue;
    const slice = validated.slices.find((candidate) => candidate.value.id === item.id);
    try {
      for (const [path, file] of [[item.brief, slice.brief], [item.context, slice.context], [item.checks, slice.checks]]) {
        await atomicWriteFile(join(root, ...path.split('/')), file.text);
      }
      const result = await addTask(root, {
        id: item.id,
        feature: item.feature,
        brief: item.brief,
        context: item.context,
        checks: item.checks,
        allow: item.allow,
        protect: item.protect,
        preparation: item.preparation,
        dependsOn: item.dependsOn,
        ...(item.worker === undefined ? {} : { worker: item.worker }),
        ...(item.workerReason === undefined ? {} : { workerReason: item.workerReason }),
      });
      registered.push(item.id);
      for (const warning of result.sizing?.warnings ?? []) warnings.push({ taskId: item.id, message: warning });
      const missingMounts = await missingDependencyMounts(parseChecksManifest(slice.checks.text), root);
      if (missingMounts.length > 0) warnings.push({ taskId: item.id, code: 'DEPENDENCY_MOUNT_MISSING', message: dependencyMountMissingMessage(missingMounts).replace(/ then start again\.$/u, ' before starting a worker.') });
    } catch (error) {
      throw tinyError(typeof error?.code === 'string' ? error.code : 'CHANGE_REGISTER_FAILED', `registering task ${item.id} failed: ${error instanceof Error ? error.message : String(error)}. Registered before the failure: ${registered.join(', ') || 'none'}; rerun \`change register\` after fixing it`, { taskId: item.id, registered, cause: error?.details });
    }
  }
  // The list is read again after the new slices were registered: its digest is the one `change register --update` checks.
  const stateAfter = await readControllerState(root);
  const after = await inspect(root, id, stateAfter, events);
  const diff = await planRegistrationDiff(root, stateAfter, { feature: id, plan, sources });
  return {
    schemaVersion: CHANGE_STAGE_SCHEMA_VERSION,
    id,
    registered,
    alreadyRegistered: plan.map((item) => item.id).filter((planned) => state.tasks[planned] !== undefined),
    updated: [],
    differences: [...diff.updates, ...diff.named].map(describeDifference),
    digest: diff.digest,
    warnings: [...warnings, ...warningsOfPlan],
    stage: after.stage,
  };
}

/**
 * Confirm the changed shared documents of every accepted slice of a change in one
 * action. The digest is the one `change status` showed; the list is recomputed
 * under the state lock and must match it. Operator decision only: never run by an agent.
 */
export async function confirmChangeAcceptance(projectRoot, options = {}) {
  const id = validateChangeId(options.id);
  const by = requireText(options.by, 'confirmation by').trim();
  const digest = options.digest;
  if (typeof digest !== 'string' || !DIGEST_PATTERN.test(digest)) {
    throw tinyError('INVALID_DIGEST', '--digest must be the 64-character lowercase SHA-256 digest shown by \`change status\`', { digest });
  }
  const root = await canonicalProjectRoot(projectRoot);
  return mutateControllerState(root, async (state) => {
    const events = await readEvents(root);
    const view = await inspect(root, id, state, events);
    for (const doc of CHANGE_DOCUMENTS) {
      const current = view.documents[doc];
      // A skipped document is settled, as it is for register; its changed files are listed like any shared document.
      if (settled(current)) continue;
      if (current.state === 'stale') {
        throw tinyError('CHANGE_DOC_STALE', `${doc} changed after it was approved; approve its current digest ${current.digest} before confirming`, { doc, state: current.state, digest: current.digest });
      }
      throw tinyError('CHANGE_DOC_NOT_APPROVED', `${doc} is ${current.state}; approve it before confirming`, { doc, state: current.state });
    }
    const plan = await confirmationPlanFor(root, state, id);
    if (plan.tasks.length === 0) {
      throw tinyError('CHANGE_NOTHING_TO_CONFIRM', `no accepted slice of ${id} is waiting for a document confirmation`, { id, refused: plan.refused.map((item) => item.id) });
    }
    if (plan.digest !== digest) {
      throw tinyError('CHANGE_CONFIRM_DIGEST_MISMATCH', `the confirmable changes of ${id} are now digest ${plan.digest}, not ${digest}; review them again with change status`, { expected: digest, actual: plan.digest, tasks: plan.tasks.map((item) => item.id) });
    }
    const confirmedAt = new Date().toISOString();
    for (const item of plan.tasks) {
      state.tasks[item.id].review.documentConfirmation = {
        by,
        confirmedAt,
        documents: Object.fromEntries(item.documents.map((doc) => [doc.path, doc.current])),
      };
    }
    const confirmed = [];
    for (const item of plan.tasks) confirmed.push({ id: item.id, status: (await inspectTaskStatus(root, state, item.id)).status });
    return {
      schemaVersion: CHANGE_STAGE_SCHEMA_VERSION,
      id,
      digest,
      by,
      confirmedAt,
      confirmed,
      refused: plan.refused,
    };
  });
}
