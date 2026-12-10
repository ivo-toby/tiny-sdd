import type { DocName } from '../../src/api/feature-contract.js';
import { rememberedOperator, rememberOperator } from './actions.js';
import type { Failure, Reply } from './api.js';
import { coalesced } from './coalesce.js';
import { lost, navigate, refreshProject } from './controller.js';
import { currentStepOf, DOC_OF_STEP, isReached } from './feature-steps.js';
import { hasDetail, loadDetail, readDetailOnce, refreshDetail } from './features-detail.js';
import * as featuresApi from './features-api.js';
import type { FeatureTarget } from './features-api.js';
import { documentKey, emptyDetail, emptyOpen, features, isBehind, shownAfter, type FeatureNotice } from './features-store.js';
import { getProjectSettings } from './settings-api.js';
import { featurePath, shellProjectId, type Route } from './routes.js';
import { notify, state } from './store.js';

export { answerInterview, createFromFile, interviewBusy, interviewStep, startInterview } from './features-interviews.js';
export { addThread, decideFinding, rejectProposal, replyThread, resolveThread, takeProposal } from './features-threads.js';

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
  syncPage(state.route);
  readDetailOnce();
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
    const previous = open.view;
    open.view = reply.data;
    open.shown = shownAfter(previous, open.shown, reply.data);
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

/** The pages that read the list: the Features board and a feature. Nothing else asks for it, so a daemon without the loop sees no request. */
function onFeatureViews(route: Route): boolean {
  return onList(route) || route.name === 'feature';
}

/** The project's event stream named parts: the list, the open feature and the open document are read again when the document loop changed. */
export function refreshFeatures(parts?: readonly string[]): void {
  if (parts !== undefined && !parts.includes('features')) {
    return;
  }
  if (features.list.projectId !== null && onFeatureViews(state.route)) {
    refreshList();
  }
  if (hasDetail()) {
    refreshDetail();
  }
  if (features.open.key !== null) {
    refreshDocument();
  }
}

function leaveDocument(): void {
  features.open = emptyOpen(null);
}

/** The step a feature page shows: the one in the address, else the step the feature is at; null while that is not known. */
export function shownStep(route: Extract<Route, { readonly name: 'feature' }>): ReturnType<typeof currentStepOf> {
  if (route.step !== null) {
    return route.step;
  }
  const summary = features.list.data?.features.find((item) => item.id === route.feature);
  return summary === undefined ? null : currentStepOf(summary);
}

/**
 * Keeps the open document and the address of a feature page in line with what the list says: a document step opens its document, and a step
 * that the feature has not reached is not opened (the address becomes the current step).
 */
function syncPage(route: Route): void {
  if (route.name !== 'feature') {
    leaveDocument();
    return;
  }
  const summary = features.list.data?.features.find((item) => item.id === route.feature);
  if (summary === undefined) {
    leaveUnlisted(route);
    return;
  }
  const current = currentStepOf(summary);
  if (route.step !== null && current !== null && !isReached(route.step, current)) {
    navigate(featurePath(route.projectId, route.feature), true);
    return;
  }
  openDocumentOf(route, route.step ?? current);
}

/** Not in the list: unknown yet, or a name that only tasks know, which has no document to open (its address goes to the page itself). */
function leaveUnlisted(route: Extract<Route, { readonly name: 'feature' }>): void {
  leaveDocument();
  if (route.step !== null && features.list.data !== null && DOC_OF_STEP[route.step] !== undefined) {
    navigate(featurePath(route.projectId, route.feature), true);
  }
}

function openDocumentOf(route: Extract<Route, { readonly name: 'feature' }>, step: ReturnType<typeof currentStepOf>): void {
  const doc = step === null ? undefined : DOC_OF_STEP[step];
  if (doc === undefined) {
    leaveDocument();
    return;
  }
  if (features.open.key !== documentKey(route.projectId, route.feature, doc)) {
    features.open = emptyOpen({ projectId: route.projectId, feature: route.feature, doc });
    features.notice = null;
    void loadDocument();
  }
}

/** Brings the data of the Features board, the feature page and its document in line with a route. */
export function syncFeatures(route: Route): void {
  const projectId = shellProjectId(route);
  if (features.list.projectId !== projectId) {
    features.list = { projectId, data: null, error: null };
    features.operator = null;
    features.notice = null;
  }
  if (route.name === 'feature') {
    if (features.detail.projectId !== route.projectId || features.detail.feature !== route.feature) {
      features.detail = emptyDetail({ projectId: route.projectId, feature: route.feature });
      readDetailOnce();
    }
  } else if (features.detail.feature !== null) {
    features.detail = emptyDetail(null);
  }
  syncPage(route);
  if (projectId !== null && onFeatureViews(route)) {
    if (features.operator === null) {
      void loadOperator(projectId);
    }
    refreshList();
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
  refreshProject();
  await Promise.all([features.list.projectId === null ? undefined : loadList(), features.open.key === null ? undefined : loadDocument(), hasDetail() ? loadDetail() : undefined]);
}

export interface Act {
  readonly success?: string;
  /** The operator did it themselves, so the document they now see is theirs: the version on screen follows. */
  readonly follow?: boolean;
}

/** One state-changing call: the button is busy meanwhile, a refusal is shown with the CLI's own code, and the data is read again after. */
export async function act(label: string, call: () => Promise<Reply<unknown>>, options: Act = {}): Promise<boolean> {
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
export function onDocument(label: string, path: string, body: object, options: Act = {}): Promise<boolean> {
  const at = target();
  return at === null ? Promise.resolve(false) : act(label, () => featuresApi.postFeature(at, path, body), options);
}

/** A call on a feature of the open project, not on one document. */
function onFeature(feature: string, label: string, request: { readonly path: string; readonly body: object }, options: Act = {}): Promise<boolean> {
  const projectId = features.list.projectId ?? features.open.projectId;
  return projectId === null ? Promise.resolve(false) : act(label, () => featuresApi.postFeature({ projectId, feature, doc: null }, request.path, request.body), options);
}

export function refuse(text: string): false {
  features.notice = { tone: 'bad', text, code: null };
  changed();
  return false;
}

export function startDocument(instruction: string, options: { readonly reviewOnly?: boolean } = {}): Promise<boolean> {
  const text = instruction.trim();
  return onDocument(options.reviewOnly === true ? 'review-only' : 'start', 'start', { ...(text === '' ? {} : { instruction: text }), ...(options.reviewOnly === true ? { reviewOnly: true } : {}) });
}

export function anotherRound(note: string): Promise<boolean> {
  const text = note.trim();
  return onDocument('round', 'rounds', text === '' ? {} : { note: text });
}

/** A fresh check of the whole text as it is, with no writer turn before it. */
export function checkWhole(): Promise<boolean> {
  return onDocument('review-only', 'rounds', { reviewOnly: true });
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

/** The views redraw: a toggle or a disclosure changed. */
export function redraw(): void {
  changed();
}
