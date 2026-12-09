import { randomBytes } from 'node:crypto';
import { cliReason } from '../review/ports.js';
import type { LoopProject } from '../review/ports.js';
import { ReviewRun } from '../review/reviewer.js';
import { fail, ok, type Failure, type Result } from '../result.js';
import type { ChangeDocument } from '../tinysdd/change-types.js';
import { parseProposalAnswer } from './answers.js';
import { checkEdit } from './docs.js';
import type { FeatureDeps } from './ports.js';
import { buildFeedbackMessage } from './prompts.js';
import { modelName, resolveFeatureSettings, writerAgent, type WriterAgent } from './settings.js';
import { recordTurn, usageId } from './usage.js';
import { featureSessionFile, type Reason, type StoredFeature, type StoredThread, type ThreadMessage } from './store.js';

/** Read and search only: a comment is answered with a proposal, never with an edit. */
export const FEEDBACK_TOOLS = 'read,grep,find,ls';
const ID_BYTES = 6;
const MAX_ATTEMPTS = 2;

export interface ThreadHost {
  readonly deps: FeatureDeps;
  get(key: string): StoredFeature | undefined;
  update(key: string, change: (feature: StoredFeature) => StoredFeature): StoredFeature | undefined;
  setThreadRun(threadKey: string, run: ReviewRun | undefined): void;
}

export function newThreadId(): string {
  return `t-${randomBytes(ID_BYTES).toString('hex')}`;
}

export function newProposalId(): string {
  return `p-${randomBytes(ID_BYTES).toString('hex')}`;
}

function threadKey(key: string, threadId: string): string {
  return `${key}\u0000thread\u0000${threadId}`;
}

function change(host: ThreadHost, key: string, threadId: string, patch: (thread: StoredThread) => StoredThread): StoredThread | undefined {
  const now = host.deps.now().toISOString();
  host.update(key, (feature) => ({ ...feature, threads: feature.threads.map((thread) => (thread.id === threadId ? { ...patch(thread), updatedAt: now } : thread)) }));
  return host.get(key)?.threads.find((thread) => thread.id === threadId);
}

function failThread(host: ThreadHost, key: string, threadId: string, reason: Reason): void {
  change(host, key, threadId, (thread) => ({ ...thread, state: 'failed', failure: reason }));
}

function reasonOf(error: Failure): Reason {
  return cliReason(error);
}

export function writerMessage(role: ThreadMessage['role'], text: string, at: string): ThreadMessage {
  return { role, text, at };
}

/** What one comment thread's answer works on. */
export interface ThreadRef {
  readonly host: ThreadHost;
  readonly project: LoopProject;
  readonly key: string;
  readonly featureId: string;
  readonly threadId: string;
}

interface Ready {
  readonly writer: WriterAgent;
  readonly thread: StoredThread;
  readonly doc: ChangeDocument;
}

function stopped(attempts: number): Reason | undefined {
  return attempts >= MAX_ATTEMPTS ? { code: 'REVIEW_RUN_FAILED', message: `The writer was started ${String(MAX_ATTEMPTS)} times for this question and the daemon stopped each time before it answered. Reply to ask again.` } : undefined;
}

/** Everything the answer needs, or the reason the thread fails. */
async function readyToAnswer(ref: ThreadRef, thread: StoredThread): Promise<Result<Ready>> {
  const { host, project } = ref;
  const settings = resolveFeatureSettings(host.deps, project);
  if (settings.problem !== null || !settings.controller.ok) {
    return fail(settings.problem?.code ?? 'CONTROLLER_NOT_CONFIGURED', settings.problem?.message ?? 'The writer is not configured.');
  }
  const status = await host.deps.client.changeStatus(project.ref.path, ref.featureId);
  if (!status.ok) {
    return status;
  }
  const doc = status.value.documents[thread.doc];
  if (!doc.files.some((file) => file.path === thread.file)) {
    return fail('FEATURE_FILE_INVALID', `${thread.file} is not a file of the ${thread.doc} any more.`);
  }
  return ok({ writer: writerAgent(settings.controller.value), thread, doc });
}

function feedbackRun(ref: ThreadRef, ready: Ready, messages: readonly ThreadMessage[]): ReviewRun {
  const { host, project } = ref;
  const { writer, thread, doc } = ready;
  return new ReviewRun({
    factory: host.deps.factory,
    projectPath: project.ref.path,
    sessionFile: featureSessionFile(host.deps.dataDir, project.ref.id, ref.featureId, `thread-${ref.threadId}`),
    reviewer: writer,
    tools: FEEDBACK_TOOLS,
    agent: { name: 'writer', configKey: 'controller' },
    skillPath: writer.skillPath,
    promptFile: host.deps.writerPromptFile,
    message: buildFeedbackMessage({ featureId: ref.featureId, doc: thread.doc, file: thread.file, quote: thread.quote, messages, files: doc.files.map((file) => file.path) }),
    env: host.deps.env,
    now: host.deps.now,
    ...(host.deps.runTimeoutMs === undefined ? {} : { timeoutMs: host.deps.runTimeoutMs }),
  });
}

/**
 * The writer answers one comment: read-only, one process, one answer. The answer is a proposal block; the daemon checks it against the
 * file now (the quoted text must occur exactly once) and stores it. It never edits a file here. Never rejects.
 */
export async function answerThread(ref: ThreadRef): Promise<void> {
  const { host, project, key, threadId } = ref;
  const thread = host.get(key)?.threads.find((item) => item.id === threadId);
  if (thread?.state !== 'open') {
    return;
  }
  const refusal = stopped(thread.attempts);
  if (refusal !== undefined) {
    failThread(host, key, threadId, refusal);
    return;
  }
  const ready = await readyToAnswer(ref, thread);
  if (!ready.ok) {
    failThread(host, key, threadId, reasonOf(ready.error));
    return;
  }
  const marked = change(host, key, threadId, (current) => ({ ...current, state: 'answering', attempts: current.attempts + 1 }));
  if (marked === undefined) {
    return;
  }
  const run = feedbackRun(ref, ready.value, marked.messages);
  host.setThreadRun(threadKey(key, threadId), run);
  project.announce('features');
  const answer = await run.run();
  host.setThreadRun(threadKey(key, threadId), undefined);
  const outcome = run.wasStopped ? 'stopped' : answer.ok ? 'done' : 'failed';
  await recordTurn(host, { key, projectPath: project.ref.path, featureId: ref.featureId }, { id: usageId('thread', threadId), step: 'comment', doc: marked.doc, round: null, model: modelName(ready.value.writer), at: host.deps.now().toISOString(), outcome, usage: run.usage });
  if (!run.wasStopped) {
    if (answer.ok) {
      await settleAnswer(host, project, { key, featureId: ref.featureId, threadId, text: answer.value.text, seen: ready.value.doc.digest ?? '', files: ready.value.doc.files.map((file) => file.path) });
    } else {
      failThread(host, key, threadId, reasonOf(answer.error));
    }
    project.announce('features');
  }
}

interface Answered {
  readonly key: string;
  readonly featureId: string;
  readonly threadId: string;
  readonly text: string;
  /** The document digest the writer saw. */
  readonly seen: string;
  /** The files of the document; a proposal may only name one of them. */
  readonly files: readonly string[];
}

async function settleAnswer(host: ThreadHost, project: LoopProject, answered: Answered): Promise<void> {
  const { key, featureId, threadId } = answered;
  const now = host.deps.now().toISOString();
  const parsed = parseProposalAnswer(answered.text);
  if (!parsed.ok) {
    failThread(host, key, threadId, reasonOf(parsed.error));
    return;
  }
  const { explanation, replacement } = parsed.value;
  if (replacement === null) {
    change(host, key, threadId, (thread) => ({ ...thread, state: 'noted', failure: null, messages: [...thread.messages, writerMessage('writer', explanation, now)] }));
    return;
  }
  const checked = answered.files.includes(replacement.file) ? await checkEdit(project.ref.path, featureId, replacement) : fail('FEATURE_FILE_INVALID', `${replacement.file} is not a file of this document.`);
  if (!checked.ok) {
    change(host, key, threadId, (thread) => ({ ...thread, state: 'failed', failure: reasonOf(checked.error), messages: [...thread.messages, writerMessage('writer', explanation, now)] }));
    return;
  }
  const proposal = { id: newProposalId(), file: replacement.file, old: replacement.old, new: replacement.new, explanation, digest: answered.seen, at: now, state: 'proposed' as const };
  change(host, key, threadId, (thread) => ({
    ...thread,
    state: 'proposed',
    failure: null,
    messages: [...thread.messages, writerMessage('writer', explanation, now)],
    proposals: [...thread.proposals.map((old) => (old.state === 'proposed' ? { ...old, state: 'superseded' as const } : old)), proposal],
  }));
}

export { change as changeThread };
