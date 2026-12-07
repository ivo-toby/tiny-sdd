import type { DocumentFile, DocumentView as Document, FeatureLoopState } from '../../../src/api/feature-contract.js';
import { addThread, showLatest, UNSUPPORTED } from '../features-controller.js';
import { docTitle, documentWaits, shortDigest } from '../features-model.js';
import { documentKey, features, flagOf, isBehind } from '../features-store.js';
import { el, mono, present } from '../dom.js';
import { Region } from '../region.js';
import { viewPath, type Route } from '../routes.js';
import type { State } from '../store.js';
import { actionsNodes, startPanel } from './document-actions.js';
import { createDocumentBody, type DocumentBody } from './document-body.js';
import { fileBar, openFile } from './document-file-bar.js';
import { belowNode, roundsNode, threadsNode } from './document-side.js';
import { noticeNode } from './feature-ui.js';
import { interviewRecord } from './interview-view.js';
import { stageStripEl } from './stage-strip.js';

export interface DocumentPage {
  readonly root: HTMLElement;
  update(state: State): void;
}

const SELECTION_SETTLE_MS = 250;
const BACK = '← All features';
const MUTED = 'pill-muted';
const FILE_ERROR = 'file-error';
const ENDED: readonly string[] = ['taken', 'rejected', 'resolved'];

const STATE_PILL: Readonly<Record<Document['state'], string>> = { missing: MUTED, draft: MUTED, approved: 'pill-ok', stale: 'pill-stale', skipped: MUTED };
const LOOP_PILL: Readonly<Record<FeatureLoopState, { readonly tone: string; readonly text: string }>> = {
  writing: { tone: 'running', text: 'the writer writes' },
  reviewing: { tone: 'running', text: 'the reviewer reviews' },
  clean: { tone: 'ok', text: 'review clean' },
  limit: { tone: 'turn', text: 'round limit reached' },
  failed: { tone: 'blocked', text: 'run failed' },
  stopped: { tone: 'muted', text: 'stopped' },
};

function loopPill(view: Document): Node | null {
  if (view.loop === null) {
    return null;
  }
  const pill = LOOP_PILL[view.loop.state];
  const dot = pill.tone === 'running' ? el('span', { class: 'pulse', 'aria-hidden': 'true' }) : null;
  return el('span', { class: `pill pill-${pill.tone}` }, dot, pill.text);
}

function headNodes(view: Document, shown: Document, projectId: string): Node[] {
  const file = shown.files[0];
  const path = shown.files.length > 1 ? `changes/${view.feature.id}/` : (file?.path ?? `changes/${view.feature.id}/`);
  return present(
    el('a', { class: 'conv-back', href: viewPath(projectId, 'features') }, BACK),
    el('div', { class: 'view-head doc-title-row' }, el('h1', { class: 'view-title' }, `${docTitle(view.doc)}: ${view.feature.title ?? view.feature.id}`), el('span', { class: 'doc-meta mono muted' }, `${path} · v${String(shown.version)} · sha ${shortDigest(shown.digest)}`)),
    el(
      'div',
      { class: 'doc-states' },
      el('span', { class: `pill ${STATE_PILL[shown.state]}` }, shown.state),
      loopPill(view),
      shown.approval === null ? null : el('span', { class: 'muted mono' }, `approved by ${shown.approval.by}, sha ${shortDigest(shown.approval.digest)}`),
      shown.skip === null ? null : el('span', { class: 'muted mono' }, `skipped by ${shown.skip.by}: ${shown.skip.reason}`),
    ),
    stageStripEl(documentWaits(view)),
    view.interview === null ? null : interviewRecord(view.interview, documentKey(projectId, view.feature.id, view.doc)),
  );
}

function behindNode(view: Document, shown: Document): Node | null {
  if (!isBehind({ ...features.open, view, shown })) {
    return null;
  }
  const latest = el('button', { type: 'button', class: 'button turn-button', 'data-key': 'show-latest' }, `Show version ${String(view.version)}`);
  latest.addEventListener('click', showLatest);
  return el('div', { class: 'feature-notice feature-notice-turn', role: 'status' }, el('p', {}, `This document changed after you opened it (version ${String(shown.version)} is on screen, version ${String(view.version)} is the newest). Approving is off until you have read the new one. `, latest));
}

function problemNodes(): Node[] {
  const { error } = features.open;
  if (error === null) {
    return [];
  }
  if (error.code === UNSUPPORTED) {
    return [el('div', { class: 'panel feature-unsupported', role: 'status' }, el('h2', {}, 'This tinysdd cannot run the document loop yet'), el('p', {}, error.message))];
  }
  return [el('div', { class: 'panel' }, el('p', { class: FILE_ERROR }, `${error.message} `, mono(error.code, 'muted')))];
}

interface Sides {
  readonly threads: Region;
  readonly below: Region;
  readonly rounds: Region;
}

function createSides(): { readonly aside: HTMLElement; readonly sides: Sides } {
  const sides = { threads: new Region(el('div', { class: 'doc-threads' })), below: new Region(el('div', { class: 'doc-below' })), rounds: new Region(el('div', { class: 'doc-rounds' })) };
  const aside = el('aside', { class: 'doc-aside', 'aria-label': 'Comments, findings and rounds' }, el('h2', { class: 'section-label mono' }, 'COMMENTS'), sides.threads.root, sides.below.root, sides.rounds.root);
  return { aside, sides };
}

function openQuotes(view: Document, file: DocumentFile): string[] {
  return view.threads.filter((thread) => thread.file === file.path && !ENDED.includes(thread.state)).map((thread) => thread.quote);
}

/** Reads the selection once it has settled: a drag or a Shift+arrow fires `selectionchange` many times. */
function watchSelection(isActive: () => boolean, body: { readSelection(): void }): void {
  let timer: number | undefined;
  document.addEventListener('selectionchange', () => {
    if (isActive()) {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        body.readSelection();
      }, SELECTION_SETTLE_MS);
    }
  });
}

interface Parts {
  readonly head: Region;
  readonly notices: Region;
  readonly start: Region;
  readonly bar: Region;
  readonly actions: Region;
  readonly sides: Sides;
  readonly layout: HTMLElement;
  readonly empty: HTMLElement;
  readonly body: DocumentBody;
}

type DocumentRoute = Extract<Route, { readonly name: 'feature-doc' }>;

function drawLoading(parts: Parts, route: DocumentRoute, key: string): void {
  parts.layout.toggleAttribute('hidden', true);
  parts.head.set(['loading', key, features.open.error], () => present(el('a', { class: 'conv-back', href: viewPath(route.projectId, 'features') }, BACK), el('h1', { class: 'view-title' }, `${docTitle(route.doc)}: ${route.feature}`), features.open.error === null ? el('p', { class: 'muted' }, 'Loading the document…') : null));
  parts.start.set(null, () => []);
  parts.actions.set(null, () => []);
}

function drawDocument(parts: Parts, route: DocumentRoute, view: Document, shown: Document): void {
  const key = documentKey(route.projectId, route.feature, route.doc);
  const file = openFile(shown, key);
  const source = flagOf(`source:${key}`);
  const stamp = [features.version, key];
  parts.layout.toggleAttribute('hidden', false);
  parts.head.set(stamp, () => headNodes(view, shown, route.projectId));
  parts.start.set(stamp, () => present(startPanel(view, key)));
  parts.empty.toggleAttribute('hidden', file !== undefined);
  parts.bar.set([...stamp, file?.path, source], () => fileBar(shown, key, file, source));
  if (file !== undefined) {
    parts.body.show({ key, file, source, quotes: openQuotes(view, file) });
  }
  parts.sides.threads.set(stamp, () => threadsNode(view));
  parts.sides.below.set(stamp, () => belowNode(view));
  parts.sides.rounds.set(stamp, () => roundsNode(view));
  parts.actions.set(stamp, () => actionsNodes(view, shown, route.projectId));
}

function draw(parts: Parts, route: DocumentRoute): void {
  const key = documentKey(route.projectId, route.feature, route.doc);
  const { view, shown } = features.open;
  parts.notices.set([features.version, key], () => present(noticeNode(), ...problemNodes(), view === null || shown === null ? null : behindNode(view, shown)));
  if (view === null || shown === null) {
    drawLoading(parts, route, key);
  } else {
    drawDocument(parts, route, view, shown);
  }
}

/** The document view: the text on the left (as it was when opened), the writer's and the reviewer's side on the right. */
export function createDocumentView(): DocumentPage {
  const { aside, sides } = createSides();
  const body = createDocumentBody({ onComment: (file, quote, text) => addThread(file, quote, text) });
  const bar = new Region(el('div', { class: 'doc-filebar' }));
  const empty = el('p', { class: 'quiet', hidden: '' }, 'No file of this document exists yet.');
  const hint = el('p', { class: 'muted help doc-hint' }, 'Select text in the document to comment on it, or use the comment control of a block. Press Escape to drop a selection comment.');
  const layout = el('div', { class: 'doc-layout', hidden: '' }, el('article', { class: 'card doc-article', 'aria-label': 'The document' }, bar.root, empty, body.root, hint), aside);
  const parts = { head: new Region(el('header', { class: 'doc-head' })), notices: new Region(el('div', { class: 'feature-notices' })), start: new Region(el('div', { class: 'doc-start-slot' })), bar, actions: new Region(el('div', { class: 'doc-action-bar' })), sides, layout, empty, body };
  const root = el('section', { class: 'view-document', hidden: '' }, parts.head.root, parts.notices.root, parts.start.root, layout, parts.actions.root);
  let active = false;
  watchSelection(() => active, body);
  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      body.dismiss();
    }
  });
  return {
    root,
    update(state) {
      const { route } = state;
      active = route.name === 'feature-doc';
      root.hidden = !active;
      if (route.name === 'feature-doc') {
        draw(parts, route);
      }
    },
  };
}
