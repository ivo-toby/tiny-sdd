import type { Allowed, DocName, FeatureFinding, FeatureSettingsView, FeatureSummary, FeatureWaits, OpenQuestions, ThreadView, ProposalView, DocumentActions } from '../api/feature-contract.js';
import type { ChangeDocument, ChangeListEntry, ChangeStatus } from '../tinysdd/change-types.js';
import { DOC_NAMES } from '../tinysdd/change-types.js';
import { findingCounts, findingView, isActive, judgedFindings, judgedRound, lastRound, perDoc, reasonView, usedRounds } from './model.js';
import { featureUse, usageOf } from './usage-views.js';
import type { StoredDocLoop, StoredFeature, StoredProposal, StoredThread } from './store.js';

const NOT_POSSIBLE = 'FEATURE_NOT_POSSIBLE';

export function refuse(code: string, message: string): Allowed {
  return { ok: false, code, message };
}

const OK: Allowed = { ok: true };

function settled(state: string): boolean {
  return state === 'approved' || state === 'skipped';
}

/** Comment threads that still wait for an answer or a decision. */
const OPEN_THREAD_STATES: readonly string[] = ['open', 'answering', 'proposed', 'failed'];

export function openThreads(feature: StoredFeature | undefined): StoredThread[] {
  return (feature?.threads ?? []).filter((thread) => OPEN_THREAD_STATES.includes(thread.state));
}

export function openQuestions(feature: StoredFeature | undefined, decisions: number): OpenQuestions {
  const threads = openThreads(feature).length;
  return { threads, decisions, total: threads + decisions };
}

/** The first document that is neither approved nor skipped: the stage the feature is in. */
export function currentDoc(entry: ChangeListEntry): DocName | null {
  const { documents } = entry;
  return documents === null ? null : (DOC_NAMES.find((doc) => !settled(documents[doc].state)) ?? null);
}

function loopWaits(doc: DocName, loop: StoredDocLoop): FeatureWaits {
  const round = String(lastRound(loop).n - loop.runStart);
  switch (loop.state) {
    case 'writing':
      return { who: 'writer', step: 'writing', doc, text: `The writer is on the ${doc}, round ${round} of ${String(loop.maxRounds)}.` };
    case 'reviewing':
      return { who: 'reviewer', step: 'reviewing', doc, text: `The reviewer is on the ${doc}, round ${round} of ${String(loop.maxRounds)}.` };
    case 'clean':
      return { who: 'operator', step: 'approve', doc, text: `The ${doc} is reviewed with nothing at or above ${loop.threshold}. It waits for your approval.` };
    case 'limit':
      return { who: 'operator', step: 'limit', doc, text: `The ${doc} reached its round limit with findings left. It waits for your decision.` };
    case 'failed':
      return { who: 'operator', step: 'failed', doc, text: `The ${doc} loop failed: ${loop.reason?.message ?? 'no reason recorded'}` };
    case 'stopped':
      return { who: 'operator', step: 'stopped', doc, text: `The ${doc} loop was stopped. It waits for you.` };
  }
}

function settledWaits(entry: ChangeListEntry): FeatureWaits {
  if (entry.accepted) {
    return { who: 'nobody', step: 'accepted', doc: null, text: 'Accepted.' };
  }
  if (entry.stage === 'build') {
    return { who: 'nobody', step: 'run_tasks', doc: null, text: 'Registered. The tasks are in the task views.' };
  }
  return { who: 'operator', step: 'register', doc: 'slices', text: 'All documents are approved. Register the tasks.' };
}

function idleWaits(doc: DocName, state: string): FeatureWaits {
  const text = state === 'missing' ? `Start the writer for the ${doc}.` : `The ${doc} is a draft nobody reviewed here. Start a review, or approve it.`;
  return { who: 'operator', step: 'start', doc, text };
}

/** Which step waits for whom, from the CLI's list entry and the daemon's own loops. */
export function waitsOf(entry: ChangeListEntry, feature: StoredFeature | undefined): FeatureWaits {
  if (!entry.valid) {
    return { who: 'operator', step: 'invalid', doc: null, text: `The change cannot be read: ${entry.error?.message ?? 'unknown reason'}` };
  }
  const doc = currentDoc(entry);
  if (doc === null) {
    return settledWaits(entry);
  }
  const loop = feature?.docs[doc];
  return loop === undefined ? idleWaits(doc, entry.documents?.[doc].state ?? 'missing') : loopWaits(doc, loop);
}

export interface SummaryInput {
  readonly entry: ChangeListEntry;
  readonly feature: StoredFeature | undefined;
  readonly settings: FeatureSettingsView;
  readonly decisions: number;
  readonly createdAt: string | null;
}

function modelName(model: { readonly provider: string; readonly model: string } | null): string | null {
  return model === null ? null : `${model.provider}/${model.model}`;
}

export function summarize(input: SummaryInput): FeatureSummary {
  const { entry, feature, settings } = input;
  const doc = currentDoc(entry);
  const loop = doc === null ? undefined : feature?.docs[doc];
  const { documents: listed } = entry;
  const documents = listed === null ? null : perDoc((name) => ({ state: listed[name].state, digest: listed[name].digest, loop: feature?.docs[name]?.state ?? null }));
  return {
    id: entry.id,
    title: entry.title,
    valid: entry.valid,
    error: entry.error === null ? null : { code: entry.error.code, message: entry.error.message, paths: null },
    stage: entry.stage,
    next: entry.next,
    accepted: entry.accepted,
    documents,
    waits: waitsOf(entry, feature),
    models: { writer: modelName(settings.writer), reviewer: modelName(settings.reviewer) },
    rounds: doc === null || loop === undefined ? null : { doc, used: usedRounds(loop), max: loop.maxRounds },
    findings: loop === undefined ? null : findingCounts(loop),
    openQuestions: openQuestions(feature, input.decisions),
    createdAt: input.createdAt,
    usage: featureUse(usageOf(feature)),
  };
}

export function proposalView(proposal: StoredProposal, applicable: Allowed | null): ProposalView {
  return { id: proposal.id, file: proposal.file, old: proposal.old, new: proposal.new, explanation: proposal.explanation, digest: proposal.digest, at: proposal.at, state: proposal.state, applicable };
}

export function threadView(thread: StoredThread, applicable: ReadonlyMap<string, Allowed>): ThreadView {
  const proposals = thread.proposals.map((proposal) => proposalView(proposal, proposal.state === 'proposed' ? (applicable.get(proposal.id) ?? null) : null));
  return {
    id: thread.id,
    doc: thread.doc,
    file: thread.file,
    quote: thread.quote,
    digest: thread.digest,
    state: thread.state,
    messages: thread.messages,
    proposals,
    proposal: proposals.find((proposal) => proposal.state === 'proposed') ?? null,
    failure: reasonView(thread.failure),
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
  };
}

/** The newest judged round's findings below the threshold, with the operator's decision on each. */
export function belowFindings(loop: StoredDocLoop | undefined): FeatureFinding[] {
  const round = loop === undefined ? undefined : judgedRound(loop);
  if (loop === undefined || round === undefined) {
    return [];
  }
  return judgedFindings(round).map((finding) => findingView(finding, round, loop.threshold)).filter((finding) => !finding.aboveThreshold);
}

export interface ActionInput {
  readonly status: ChangeStatus;
  readonly doc: DocName;
  readonly loop: StoredDocLoop | undefined;
  readonly problem: Allowed;
  /** The operator asked to write on a document that is approved or skipped, on purpose. */
  readonly reopen?: boolean;
}

function precondition(status: ChangeStatus, doc: DocName): Allowed {
  if (doc === 'design' && status.documents.brief.state !== 'approved') {
    return refuse(NOT_POSSIBLE, 'Approve the brief first. The design is written against an approved brief.');
  }
  if (doc === 'slices' && !settled(status.documents.design.state)) {
    return refuse(NOT_POSSIBLE, 'Approve or skip the design first. The slices are planned against it.');
  }
  return status.documents.brief.state === 'approved' || doc === 'brief' ? OK : refuse(NOT_POSSIBLE, 'Approve the brief first.');
}

function startAllowed(input: ActionInput, current: ChangeDocument): Allowed {
  const { loop, problem } = input;
  if (loop !== undefined && isActive(loop)) {
    return refuse('FEATURE_BUSY', `The ${input.doc} is in a run (${loop.state}). Stop it first.`);
  }
  if (settled(current.state) && input.reopen !== true) {
    return refuse('FEATURE_DOC_LOCKED', `The ${input.doc} is ${current.state}. Writing changes it and makes an approval stale; send "reopen": true to do that on purpose.`);
  }
  if (loop?.state === 'clean' || loop?.state === 'limit') {
    return refuse('FEATURE_WAITING', `The ${input.doc} waits for you (${loop.state}). Ask for another round, send a finding to the writer, or approve it.`);
  }
  const before = precondition(input.status, input.doc);
  return before.ok ? problem : before;
}

function roundAllowed(input: ActionInput, current: ChangeDocument): Allowed {
  const { loop, problem } = input;
  if (loop === undefined) {
    return refuse('FEATURE_NO_LOOP', `The ${input.doc} has no run yet. Start one.`);
  }
  if (isActive(loop)) {
    return refuse('FEATURE_BUSY', `The ${input.doc} is in a run (${loop.state}).`);
  }
  if (settled(current.state) && input.reopen !== true) {
    return refuse('FEATURE_DOC_LOCKED', `The ${input.doc} is ${current.state}. Another round changes it and makes an approval stale; send "reopen": true to do that on purpose.`);
  }
  return problem;
}

function approveAllowed(input: ActionInput, current: ChangeDocument): Allowed {
  if (isActive(input.loop)) {
    return refuse('FEATURE_BUSY', `The ${input.doc} is in a run. Stop it first, or wait for it.`);
  }
  if (current.state === 'approved' || current.state === 'skipped' || current.state === 'missing' || current.approvable === null) {
    return refuse(NOT_POSSIBLE, current.state === 'approved' ? `The ${input.doc} is approved.` : `The ${input.doc} is ${current.state}; there is nothing to approve.`);
  }
  return current.approvable.ok ? OK : refuse(current.approvable.code, current.approvable.message);
}

function skipAllowed(input: ActionInput, current: ChangeDocument): Allowed {
  if (input.doc !== 'design') {
    return refuse('CHANGE_DOC_NOT_SKIPPABLE', 'Only the design can be skipped.');
  }
  if (isActive(input.loop)) {
    return refuse('FEATURE_BUSY', 'The design is in a run. Stop it first.');
  }
  if (input.status.documents.brief.state !== 'approved') {
    return refuse('CHANGE_PREVIOUS_NOT_APPROVED', 'Approve the brief first.');
  }
  return current.state === 'approved' || current.state === 'skipped' ? refuse(NOT_POSSIBLE, `The design is ${current.state}.`) : OK;
}

function registerAllowed(input: ActionInput): Allowed {
  const { documents, registration } = input.status;
  if (input.doc !== 'slices') {
    return refuse(NOT_POSSIBLE, 'Tasks are registered from the slices.');
  }
  if (registration.complete) {
    return refuse(NOT_POSSIBLE, 'All slices are already registered as tasks.');
  }
  const open = DOC_NAMES.find((name) => !settled(documents[name].state));
  if (open === undefined) {
    return OK;
  }
  const code = documents[open].state === 'stale' ? 'CHANGE_DOC_STALE' : 'CHANGE_DOC_NOT_APPROVED';
  const hint = open === 'design' ? ' (or skip it)' : '';
  return refuse(code, `The ${open} is ${documents[open].state}; approve it${hint} first.`);
}

export function actionsOf(input: ActionInput): DocumentActions {
  const current = input.status.documents[input.doc];
  return {
    start: startAllowed(input, current),
    round: roundAllowed(input, current),
    stop: isActive(input.loop) ? OK : refuse('FEATURE_NOT_RUNNING', `The ${input.doc} has no run that is working.`),
    approve: approveAllowed(input, current),
    skip: skipAllowed(input, current),
    register: registerAllowed(input),
    comment: current.files.length > 0 ? OK : refuse(NOT_POSSIBLE, `The ${input.doc} has no file to comment on yet.`),
  };
}
