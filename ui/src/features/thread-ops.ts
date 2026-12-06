import type { Allowed, DocName, ThreadView } from '../api/feature-contract.js';
import { fail, ok, type Result } from '../result.js';
import { applyEdit } from './docs.js';
import type { Core, Prepared } from './core.js';
import { isActive } from './model.js';
import { changeThread, newThreadId } from './threads.js';
import { threadView } from './views.js';
import type { StoredProposal, StoredThread } from './store.js';

const MAX_TEXT = 8000;
const MAX_QUOTE = 4000;

export interface CommentRequest {
  readonly projectId: string;
  readonly featureId: string;
  readonly doc: DocName;
  readonly file: string;
  readonly quote: string;
  readonly text: string;
}

function tooLong(name: string, value: string, max: number): Result<never> | undefined {
  return value.length > max ? fail('FEATURE_NOT_POSSIBLE', `${name} is longer than ${String(max)} characters.`) : undefined;
}

function find(core: Core, prepared: Prepared, threadId: string, doc?: DocName): StoredThread | undefined {
  return core.get(prepared.key)?.threads.find((thread) => thread.id === threadId && (doc === undefined || thread.doc === doc));
}

function missing(threadId: string): Result<never> {
  return fail('FEATURE_THREAD_NOT_FOUND', `This document has no comment thread "${threadId}".`);
}

/** A comment names a file of the document and a quote from it; the writer answers it with a proposal, never with an edit. */
export async function addComment(core: Core, request: CommentRequest): Promise<Result<ThreadView>> {
  const prepared = await core.prepare(request.projectId, request.featureId);
  if (!prepared.ok) {
    return prepared;
  }
  const text = request.text.trim();
  const refused = text === '' ? fail('FEATURE_NOT_POSSIBLE', 'A comment needs text.') : (tooLong('The comment', text, MAX_TEXT) ?? tooLong('The quote', request.quote, MAX_QUOTE));
  if (refused !== undefined) {
    return refused;
  }
  const doc = prepared.value.status.documents[request.doc];
  if (!doc.files.some((file) => file.path === request.file)) {
    return fail('FEATURE_FILE_INVALID', `${request.file} is not a file of the ${request.doc}. Its files: ${doc.files.map((file) => file.path).join(', ')}.`);
  }
  const now = core.deps.now().toISOString();
  const thread: StoredThread = { id: newThreadId(), doc: request.doc, file: request.file, quote: request.quote, digest: doc.digest ?? '', state: 'open', messages: [{ role: 'operator', text, at: now }], proposals: [], attempts: 0, failure: null, createdAt: now, updatedAt: now };
  core.observe(prepared.value.key, request.doc, doc.digest, 'observed');
  core.update(prepared.value.key, (feature) => ({ ...feature, threads: [...feature.threads, thread] }));
  prepared.value.project.announce('features');
  core.kick(prepared.value.project, prepared.value.key, request.featureId, thread.id);
  return ok(threadView(thread, new Map()));
}

export interface ThreadTarget {
  readonly projectId: string;
  readonly featureId: string;
  readonly doc: DocName;
  readonly threadId: string;
}

/** The operator answers the writer: the thread opens again and the writer is asked once more. */
export async function replyThread(core: Core, target: ThreadTarget, text: string): Promise<Result<ThreadView>> {
  const prepared = await core.prepare(target.projectId, target.featureId);
  if (!prepared.ok) {
    return prepared;
  }
  const thread = find(core, prepared.value, target.threadId, target.doc);
  if (thread === undefined) {
    return missing(target.threadId);
  }
  const clean = text.trim();
  const refused = clean === '' ? fail('FEATURE_NOT_POSSIBLE', 'A reply needs text.') : tooLong('The reply', clean, MAX_TEXT);
  if (refused !== undefined) {
    return refused;
  }
  if (thread.state === 'answering' || thread.state === 'open') {
    return fail('FEATURE_BUSY', 'The writer has not answered this thread yet.');
  }
  const now = core.deps.now().toISOString();
  const updated = changeThread(core, prepared.value.key, thread.id, (current) => ({ ...current, state: 'open', attempts: 0, failure: null, messages: [...current.messages, { role: 'operator', text: clean, at: now }], proposals: current.proposals.map((p) => (p.state === 'proposed' ? { ...p, state: 'superseded' } : p)) }));
  prepared.value.project.announce('features');
  core.kick(prepared.value.project, prepared.value.key, target.featureId, thread.id);
  return updated === undefined ? missing(target.threadId) : ok(threadView(updated, new Map()));
}

function openProposal(thread: StoredThread): StoredProposal | undefined {
  return thread.proposals.find((proposal) => proposal.state === 'proposed');
}

/** Whether "take it" would be accepted now, without taking it. */
export function applicableNow(prepared: Prepared, thread: StoredThread, proposal: StoredProposal, loop: boolean): Allowed {
  const doc = prepared.status.documents[thread.doc];
  if (loop) {
    return { ok: false, code: 'FEATURE_BUSY', message: `The ${thread.doc} is in a run; the writer is changing it. Take the proposal when the run ended.` };
  }
  if (doc.digest !== proposal.digest) {
    return { ok: false, code: 'FEATURE_PROPOSAL_STALE', message: 'The document changed after the writer proposed this. Reply to ask the writer again.' };
  }
  return { ok: true };
}

interface Taking {
  readonly thread: StoredThread;
  readonly proposal: StoredProposal;
}

function proposalProblem(proposal: StoredProposal | undefined): string {
  if (proposal === undefined) {
    return 'This thread has no such proposal.';
  }
  return `This proposal is already ${proposal.state}; it is taken at most once.`;
}

/** The proposal must be the thread's open one, and "take it" must be acceptable now. */
function checkTake(core: Core, prepared: Prepared, target: ThreadTarget & { readonly proposalId: string }): Result<Taking> {
  const thread = find(core, prepared, target.threadId, target.doc);
  if (thread === undefined) {
    return missing(target.threadId);
  }
  const proposal = thread.proposals.find((item) => item.id === target.proposalId);
  if (proposal?.state !== 'proposed' || openProposal(thread)?.id !== proposal.id) {
    return fail('FEATURE_PROPOSAL_MISSING', proposalProblem(proposal));
  }
  const allowed = applicableNow(prepared, thread, proposal, isActive(core.get(prepared.key)?.docs[target.doc]));
  if (allowed.ok) {
    return ok({ thread, proposal });
  }
  const code = allowed.code === 'FEATURE_BUSY' ? 'FEATURE_BUSY' : 'FEATURE_PROPOSAL_STALE';
  return fail(code, allowed.message);
}

function markProposal(core: Core, key: string, taking: Taking, to: { readonly state: 'taken' | 'proposed'; readonly failure: StoredThread['failure'] }): StoredThread | undefined {
  const { state, failure } = to;
  return changeThread(core, key, taking.thread.id, (current) => ({ ...current, state, failure, proposals: current.proposals.map((p) => (p.id === taking.proposal.id ? { ...p, state } : p)) }));
}

/**
 * Takes the open proposal: exactly once (the thread's state decides), only while the document still has the digest the writer saw, and
 * only when the quoted text occurs exactly once. The daemon writes the file inside changes/<id>/; the CLI sees the new digest afterwards.
 */
export async function takeProposal(core: Core, target: ThreadTarget & { readonly proposalId: string }): Promise<Result<ThreadView>> {
  const prepared = await core.prepare(target.projectId, target.featureId);
  if (!prepared.ok) {
    return prepared;
  }
  const { key, project } = prepared.value;
  const taking = checkTake(core, prepared.value, target);
  if (!taking.ok) {
    return taking;
  }
  // Marked first: a second request that arrives while the file is written finds the proposal taken and is refused.
  const claimed = markProposal(core, key, taking.value, { state: 'taken', failure: null });
  const written = await applyEdit(project.ref.path, target.featureId, taking.value.proposal);
  if (!written.ok) {
    markProposal(core, key, taking.value, { state: 'proposed', failure: { code: written.error.code, message: written.error.message } });
    return written;
  }
  const after = await core.deps.client.changeStatus(project.ref.path, target.featureId);
  if (after.ok) {
    core.observe(key, target.doc, after.value.documents[target.doc].digest, 'proposal');
  }
  project.announce('features');
  return claimed === undefined ? missing(target.threadId) : ok(threadView(find(core, prepared.value, taking.value.thread.id) ?? claimed, new Map()));
}

export async function rejectProposal(core: Core, target: ThreadTarget & { readonly proposalId: string }): Promise<Result<ThreadView>> {
  const prepared = await core.prepare(target.projectId, target.featureId);
  if (!prepared.ok) {
    return prepared;
  }
  const thread = find(core, prepared.value, target.threadId, target.doc);
  const proposal = thread?.proposals.find((item) => item.id === target.proposalId);
  if (thread === undefined) {
    return missing(target.threadId);
  }
  if (proposal?.state !== 'proposed') {
    return fail('FEATURE_PROPOSAL_MISSING', 'This thread has no open proposal with that id.');
  }
  const updated = changeThread(core, prepared.value.key, thread.id, (current) => ({ ...current, state: 'rejected', proposals: current.proposals.map((p) => (p.id === proposal.id ? { ...p, state: 'rejected' } : p)) }));
  prepared.value.project.announce('features');
  return updated === undefined ? missing(target.threadId) : ok(threadView(updated, new Map()));
}

/** Ends a thread without a change. */
export async function resolveThread(core: Core, target: ThreadTarget): Promise<Result<ThreadView>> {
  const prepared = await core.prepare(target.projectId, target.featureId);
  if (!prepared.ok) {
    return prepared;
  }
  const thread = find(core, prepared.value, target.threadId, target.doc);
  if (thread === undefined) {
    return missing(target.threadId);
  }
  if (thread.state === 'answering') {
    return fail('FEATURE_BUSY', 'The writer is answering this thread.');
  }
  const updated = changeThread(core, prepared.value.key, thread.id, (current) => ({ ...current, state: 'resolved', failure: null, proposals: current.proposals.map((p) => (p.state === 'proposed' ? { ...p, state: 'superseded' } : p)) }));
  prepared.value.project.announce('features');
  return updated === undefined ? missing(target.threadId) : ok(threadView(updated, new Map()));
}
