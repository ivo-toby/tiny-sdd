import type { DocName, DocumentView } from '../../src/api/feature-contract.js';
import type { InterviewAnswerBody } from '../../src/api/interview-contract.js';
import { rememberedOperator, rememberOperator } from './actions.js';
import type { Failure, Reply } from './api.js';
import { coalesced } from './coalesce.js';
import { lost } from './controller.js';
import * as featuresApi from './features-api.js';
import type { FeatureTarget } from './features-api.js';
import { documentKey, emptyOpen, features, isBehind, type FeatureNotice } from './features-store.js';
import { getProjectSettings } from './settings-api.js';
import { shellProjectId, type Route } from './routes.js';
import { notify, state } from './store.js';

export const UNSUPPORTED = 'TINYSDD_CHANGE_UNSUPPORTED';
const DIGEST_MISMATCH = 'CHANGE_DIGEST_MISMATCH';

function changed(): void {
  features.version += 1;
  notify();
}

/** What the CLI said, with its code; for a failure of the daemon, its own message and code. */
export function describe(error: Failure): FeatureNotice {
  return error.cli === undefined ? { tone: 'bad', text: error.message, code: error.code } : { tone: 'bad', text: error.cli.message, code: error.cli.code };
}

function isListOpen(projectId: string): boolean {
  return features.list.projectId === projectId;
}

async function loadList(): Promise<void> {
  const { projectId } = features.list;
  if (projectId === null) {
    return;
  }
  const reply = await featuresApi.getFeatures(projectId);
  if (!isListOpen(projectId)) {
    return;
  }
  if (reply.ok) {
    features.list.data = reply.data;
    features.list.error = null;
  } else if (!lost(reply.error)) {
    features.list.error = reply.error;
  }
  changed();
}

const refreshList = coalesced(loadList);

async function loadOperator(projectId: string): Promise<void> {
  const reply = await getProjectSettings(projectId);
  if (features.list.projectId === projectId || features.open.projectId === projectId) {
    features.operator = reply.ok ? (reply.data.effective.review.operator ?? '') : '';
    changed();
  }
}

/** Nothing was on screen to read yet (no file): the first text that appears is the one the reader sees, not a change. */
function firstSight(shown: DocumentView | null, view: DocumentView): DocumentView {
  return (shown?.digest ?? null) === null ? view : (shown ?? view);
}

async function loadDocument(): Promise<void> {
  const { projectId, feature, doc, key } = features.open;
  if (projectId === null || feature === null || doc === null || key === null) {
    return;
  }
  const reply = await featuresApi.getDocument(projectId, feature, doc);
  if (features.open.key !== key) {
    return;
  }
  const { open } = features;
  if (reply.ok) {
    open.view = reply.data;
    open.shown = firstSight(open.shown, reply.data);
    open.error = null;
  } else if (!lost(reply.error)) {
    open.error = reply.error;
  }
  changed();
}

const refreshDocument = coalesced(loadDocument);

function onList(route: Route): boolean {
  return route.name === 'project' && route.view === 'features';
}

/** The Features view or a document: the only places that read the list. */
function onFeatureViews(route: Route): boolean {
  return onList(route) || route.name === 'feature-doc';
}

/** The project's event stream named parts: the list and the open document are read again when the document loop changed. */
export function refreshFeatures(parts?: readonly string[]): void {
  if (parts !== undefined && !parts.includes('features')) {
    return;
  }
  if (features.list.projectId !== null && onFeatureViews(state.route)) {
    refreshList();
  }
  if (features.open.key !== null) {
    refreshDocument();
  }
}

function leaveDocument(): void {
  features.open = emptyOpen(null);
}

/** Brings the data of the Features view and the document view in line with a route. */
export function syncFeatures(route: Route): void {
  const projectId = shellProjectId(route);
    if (features.list.projectId !== projectId) {
    features.list = { projectId, data: null, error: null };
    features.operator = null;
    features.notice = null;
  }
  if (route.name === 'feature-doc') {
    const key = documentKey(route.projectId, route.feature, route.doc);
    if (features.open.key !== key) {
      features.open = emptyOpen({ projectId: route.projectId, feature: route.feature, doc: route.doc });
      features.notice = null;
      void loadDocument();
    }
  } else {
    leaveDocument();
  }
  if (projectId !== null && onFeatureViews(route)) {
    if (features.operator === null) {
      void loadOperator(projectId);
    }
    if (onList(route)) {
      refreshList();
    }
  }
}

export function dismissNotice(): void {
  features.notice = null;
  changed();
}

function done(tone: FeatureNotice['tone'], text: string): void {
  features.notice = { tone, text, code: null };
}

/** Takes the version the operator has not read yet onto the screen. */
export function showLatest(): void {
  const { open } = features;
  if (open.view !== null) {
    open.shown = open.view;
    features.notice = null;
    changed();
  }
}

async function reload(): Promise<void> {
  await Promise.all([features.list.projectId === null ? undefined : loadList(), features.open.key === null ? undefined : loadDocument()]);
}

interface Act {
  readonly success?: string;
  /** The operator did it themselves, so the document they now see is theirs: the version on screen follows. */
  readonly follow?: boolean;
}

/** One state-changing call: the button is busy meanwhile, a refusal is shown with the CLI's own code, and the data is read again after. */
async function act(label: string, call: () => Promise<Reply<unknown>>, options: Act = {}): Promise<boolean> {
  features.busy.add(label);
  features.notice = null;
  changed();
  const reply = await call();
  features.busy.delete(label);
  if (reply.ok) {
    if (options.success !== undefined) {
      done('ok', options.success);
    }
    await reload();
    if (options.follow === true && features.open.view !== null) {
      features.open.shown = features.open.view;
    }
  } else if (!lost(reply.error)) {
    features.notice = describe(reply.error);
    if (reply.error.cli?.code === DIGEST_MISMATCH) {
      await reload();
      // The new version replaces the one on screen, so the next click on Approve binds what the reader now sees.
      features.open.shown = features.open.view ?? features.open.shown;
      features.notice = { tone: 'bad', text: 'The document changed after you opened it, so the approval was refused. The new version is shown above; read it, then approve it.', code: DIGEST_MISMATCH };
    }
  }
  changed();
  return reply.ok;
}

function target(): FeatureTarget & { readonly doc: DocName } | null {
  const { projectId, feature, doc } = features.open;
  return projectId === null || feature === null || doc === null ? null : { projectId, feature, doc };
}

/** A call on the open document. */
function onDocument(label: string, path: string, body: object, options: Act = {}): Promise<boolean> {
  const at = target();
  return at === null ? Promise.resolve(false) : act(label, () => featuresApi.postFeature(at, path, body), options);
}

/** A call on a feature of the open project, not on one document. */
function onFeature(feature: string, label: string, request: { readonly path: string; readonly body: object }, options: Act = {}): Promise<boolean> {
  const projectId = features.list.projectId ?? features.open.projectId;
  return projectId === null ? Promise.resolve(false) : act(label, () => featuresApi.postFeature({ projectId, feature, doc: null }, request.path, request.body), options);
}

function refuse(text: string): false {
  features.notice = { tone: 'bad', text, code: null };
  changed();
  return false;
}

export function startDocument(instruction: string, options: { readonly reviewOnly?: boolean } = {}): Promise<boolean> {
  const text = instruction.trim();
  return onDocument(options.reviewOnly === true ? 'review-only' : 'start', 'start', { ...(text === '' ? {} : { instruction: text }), ...(options.reviewOnly === true ? { reviewOnly: true } : {}) });
}

/** The key of every busy label of one interview: its buttons lock together while a call of it is out. */
export function interviewBusy(interviewId: string): string {
  return `iv:${interviewId}`;
}

/** The interview of a sentence: refused before anything is stored when the writer cannot run. True when it started. */
export async function startInterview(sentence: string): Promise<boolean> {
  const { projectId } = features.list;
  if (projectId === null || sentence.trim() === '') {
    return refuse('Write the idea in a sentence first.');
  }
  return act('interview-start', () => featuresApi.startInterview(projectId, sentence.trim()));
}

export function answerInterview(interviewId: string, label: string, body: InterviewAnswerBody): Promise<boolean> {
  const { projectId } = features.list;
  return projectId === null ? Promise.resolve(false) : act(`${interviewBusy(interviewId)}:${label}`, () => featuresApi.answerInterview(projectId, interviewId, body));
}

export function interviewStep(interviewId: string, step: 'enough' | 'retry' | 'discard'): Promise<boolean> {
  const { projectId } = features.list;
  return projectId === null ? Promise.resolve(false) : act(`${interviewBusy(interviewId)}:${step}`, () => featuresApi.interviewStep(projectId, interviewId, step));
}

/** "I have a brief already": a feature from a file of the project. True when it was made. */
export async function createFromFile(title: string, file: string): Promise<boolean> {
  const { projectId } = features.list;
  if (projectId === null || title.trim() === '' || file.trim() === '') {
    return refuse('Give the brief a title and name the file of the project that holds it.');
  }
  return act('from-file', () => featuresApi.createFromFile(projectId, title.trim(), file.trim()), { success: 'The feature is made and the file is its brief. Read it, then send it to review or approve it.' });
}

export function anotherRound(note: string): Promise<boolean> {
  const text = note.trim();
  return onDocument('round', 'rounds', text === '' ? {} : { note: text });
}

export function stopDocument(): Promise<boolean> {
  return onDocument('stop', 'stop', {});
}

/** The operator name for an approval: the review setting, else what was typed, else the name remembered in this browser. */
export function operatorName(typed: string): string {
  const named = features.operator ?? '';
  if (named !== '') {
    return named;
  }
  return typed.trim() === '' ? rememberedOperator() : typed.trim();
}

const DIGEST_CHARS = 6;

/** Approves the digest that is on screen, never a newer one. */
export function approveDocument(typedName: string): Promise<boolean> {
  const digest = features.open.shown?.digest ?? null;
  const by = operatorName(typedName);
  if (digest === null) {
    return Promise.resolve(false);
  }
  if (by === '') {
    return Promise.resolve(refuse('Say who approves: type your name in the field beside the button.'));
  }
  if (isBehind(features.open)) {
    return Promise.resolve(refuse('The document changed after you opened it. Show the new version and read it first.'));
  }
  rememberOperator(by);
  return onDocument('approve', 'approve', { by, digest }, { success: `Approved the ${features.open.doc ?? 'document'} as it is shown (${digest.slice(0, DIGEST_CHARS)}).`, follow: true });
}

export function skipDesign(feature: string, reason: string, typedName: string): Promise<boolean> {
  const by = operatorName(typedName);
  if (by === '') {
    return Promise.resolve(refuse('Say who skips the design: type your name.'));
  }
  if (reason.trim() === '') {
    return Promise.resolve(refuse('Say why the design is skipped.'));
  }
  rememberOperator(by);
  return onFeature(feature, `skip:${feature}`, { path: 'skip-design', body: { by, reason: reason.trim() } }, { success: 'The design is skipped. Write the slices next.', follow: true });
}

export function registerTasks(feature: string): Promise<boolean> {
  return onFeature(feature, `register:${feature}`, { path: 'register', body: {} }, { success: 'The tasks are registered. Approve each one in the Tasks view when you are ready.' });
}

export function decideFinding(findingId: string, decision: 'send' | 'leave'): Promise<boolean> {
  return onDocument(`finding:${findingId}`, `findings/${encodeURIComponent(findingId)}`, { decision });
}

/** A comment on a quote of a file of the open document; the writer answers in the background. */
export function addThread(file: string, quote: string, text: string): Promise<boolean> {
  return onDocument('comment', 'threads', { file, quote, text });
}

function threadPath(threadId: string, rest: string): string {
  return `threads/${encodeURIComponent(threadId)}/${rest}`;
}

export function replyThread(threadId: string, text: string): Promise<boolean> {
  return onDocument(`reply:${threadId}`, threadPath(threadId, 'replies'), { text });
}

export function resolveThread(threadId: string): Promise<boolean> {
  return onDocument(`resolve:${threadId}`, threadPath(threadId, 'resolve'), {});
}

export function takeProposal(threadId: string, proposalId: string): Promise<boolean> {
  return onDocument(`take:${threadId}`, threadPath(threadId, `proposals/${encodeURIComponent(proposalId)}/take`), {}, { success: 'The change is in the document.', follow: true });
}

export function rejectProposal(threadId: string, proposalId: string): Promise<boolean> {
  return onDocument(`reject:${threadId}`, threadPath(threadId, `proposals/${encodeURIComponent(proposalId)}/reject`), {});
}

/** The views redraw: a toggle or a disclosure changed. */
export function redraw(): void {
  changed();
}
