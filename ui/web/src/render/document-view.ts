import { stepUseLines } from '../use-text.js';
import type { DocumentFile, DocumentView as Document, FeatureLoopState } from '../../../src/api/feature-contract.js';
import { addThread, showLatest, stopDocument, UNSUPPORTED } from '../features-controller.js';
import { shortDigest } from '../features-model.js';
import { STEP_DEFS } from '../feature-steps.js';
import { documentKey, features, flagOf, isBehind, setFlag } from '../features-store.js';
import { el, present } from '../dom.js';
import { Region } from '../region.js';
import type { State } from '../store.js';
import { decisionNodes, startPanel } from './document-actions.js';
import { createDocumentBody, type DocumentBody, type ThreadMark } from './document-body.js';
import { fileBar, openFile } from './document-file-bar.js';
import { stillOpenNodes } from './document-open.js';
import { belowNode, liveNode, roundsNode, threadsNode } from './document-side.js';
import { workingNode } from './document-working.js';
import { featureButton } from './feature-ui.js';
import { problemNode } from './problem.js';

export interface DocumentPage {
  readonly root: HTMLElement;
  update(state: State): void;
}

const SELECTION_SETTLE_MS = 250;
const MUTED = 'pill-muted';

/** Only what the decision block does not already say: a draft or a missing text has no chip. */
const STATE_WORD: Readonly<Record<Document['state'], string | null>> = { missing: null, draft: null, approved: 'approved', stale: 'changed since you approved it', skipped: 'skipped' };
const STATE_PILL: Readonly<Record<Document['state'], string>> = { missing: MUTED, draft: MUTED, approved: 'pill-ok', stale: 'pill-stale', skipped: MUTED };
const LOOP_PILL: Readonly<Record<FeatureLoopState, { readonly tone: string; readonly text: string }>> = {
  writing: { tone: 'running', text: 'being written' },
  reviewing: { tone: 'running', text: 'being checked' },
  clean: { tone: 'ok', text: '' },
  limit: { tone: 'turn', text: 'the checks did not settle it' },
  failed: { tone: 'blocked', text: 'did not finish' },
  stopped: { tone: 'muted', text: 'stopped' },
};

function loopPill(view: Document): Node | null {
  if (view.loop === null || view.loop.state === 'clean') {
    return null;
  }
  const pill = LOOP_PILL[view.loop.state];
  const dot = pill.tone === 'running' ? el('span', { class: 'pulse', 'aria-hidden': 'true' }) : null;
  return el('span', { class: `pill pill-${pill.tone}` }, dot, pill.text);
}

function stepLabel(doc: Document['doc']): string {
  return STEP_DEFS.find((def) => def.name === doc)?.label ?? doc;
}

function headNodes(view: Document, shown: Document): Node[] {
  return present(
    el('h2', { class: 'doc-heading' }, stepLabel(view.doc)),
    el('div', { class: 'doc-states' }, STATE_WORD[shown.state] === null ? null : el('span', { class: `pill ${STATE_PILL[shown.state]}` }, STATE_WORD[shown.state]), loopPill(view)),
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
  return [el('div', { class: 'panel' }, problemNode(error))];
}

interface Sides {
  readonly threads: Region;
  readonly below: Region;
}

function createSides(): { readonly aside: HTMLElement; readonly sides: Sides } {
  const sides = { threads: new Region(el('div', { class: 'doc-threads' })), below: new Region(el('div', { class: 'doc-below' })) };
  const aside = el('aside', { class: 'doc-aside', 'aria-label': 'Your remarks and the remarks of the check' }, el('h2', { class: 'section-label mono' }, 'YOUR REMARKS'), sides.threads.root, sides.below.root);
  return { aside, sides };
}

function openMarks(view: Document, file: DocumentFile): ThreadMark[] {
  return view.threads.flatMap((thread) => {
    const { state } = thread;
    if (thread.file !== file.path || state === 'taken' || state === 'rejected' || state === 'resolved') {
      return [];
    }
    return [{ id: thread.id, quote: thread.quote, state, text: thread.messages.find((message) => message.role === 'operator')?.text ?? '' }];
  });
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

/** What sits behind "technical details": the file, the version and digest, the models and the review rounds with their classes. */
function factRow(name: string, value: string): Node[] {
  return [el('dt', {}, name), el('dd', { class: 'mono' }, value)];
}

/** Stop, on the band of a model at work: the decision block is not there while the first text is written. */
function stopButton(view: Document): Node | null {
  return view.actions.stop.ok ? featureButton({ label: 'Stop', busy: 'stop' }, () => void stopDocument()) : null;
}

/** What the whole step used, at the top of the technical details; nothing before the first model turn. */
function stepUseNodes(view: Document): Node[] {
  return stepUseLines(view.usage).map((line) => el('p', { class: 'step-use muted', 'data-slot': 'step-use' }, line));
}

function technicalNodes(view: Document, shown: Document, key: string): Node[] {
  const file = shown.files[0];
  const path = shown.files.length > 1 ? `changes/${view.feature.id}/` : (file?.path ?? `changes/${view.feature.id}/`);
  const { writer, reviewer } = view.settings;
  const rounds = view.loop === null ? 0 : view.loop.rounds.length;
  const flag = `technical:${key}`;
  const details = el(
    'details',
    { class: 'feature-disclosure doc-technical', ...(flagOf(flag) ? { open: '' } : {}), 'data-slot': 'technical' },
    el('summary', {}, 'History and technical details', el('span', { class: 'muted mono' }, ` · ${String(rounds)} check ${rounds === 1 ? 'round' : 'rounds'}, file, version`)),
    ...stepUseNodes(view),
    ...roundsNode(view),
    el('h3', { class: 'technical-title' }, 'File and version'),
    el(
      'dl',
      { class: 'technical-facts' },
      ...factRow('File', path),
      ...factRow('Version', `${String(shown.version)} (${shortDigest(shown.digest)})`),
      ...factRow('Written by', writer === null ? 'no writer set' : `${writer.provider}/${writer.model}`),
      ...factRow('Checked by', reviewer === null ? 'no reviewer set' : `${reviewer.provider}/${reviewer.model}`),
      ...(shown.approval === null ? [] : factRow('Approved by', `${shown.approval.by}, version ${shortDigest(shown.approval.digest)}`)),
    ),
    el('p', { class: 'muted technical-note' }, 'An approval holds for one version: any later change asks for your approval again.'),
  );
  details.addEventListener('toggle', () => {
    setFlag(flag, details.open);
  });
  return [details];
}

interface Parts {
  readonly head: Region;
  readonly notices: Region;
  readonly working: Region;
  readonly decision: Region;
  readonly start: Region;
  readonly still: Region;
  readonly bar: Region;
  readonly technical: Region;
  readonly sides: Sides;
  readonly layout: HTMLElement;
  readonly empty: HTMLElement;
  readonly body: DocumentBody;
}

interface Target {
  readonly projectId: string;
  readonly feature: string;
  readonly doc: Document['doc'];
}

function drawLoading(parts: Parts, target: Target, key: string): void {
  parts.layout.toggleAttribute('hidden', true);
  parts.head.set(['loading', key, features.open.error], () => present(el('h2', { class: 'doc-heading' }, stepLabel(target.doc)), features.open.error === null ? el('p', { class: 'muted' }, 'Loading the document…') : null));
  parts.working.set(null, () => []);
  parts.decision.set(null, () => []);
  parts.start.set(null, () => []);
  parts.still.set(null, () => []);
  parts.technical.set(null, () => []);
}

function drawDocument(parts: Parts, target: Target, view: Document, shown: Document): void {
  const key = documentKey(target.projectId, target.feature, target.doc);
  const file = openFile(shown, key);
  const source = flagOf(`source:${key}`);
  const stamp = [features.version, key];
  const written = shown.files.length > 0;
  parts.layout.toggleAttribute('hidden', !written);
  parts.head.set(stamp, () => headNodes(view, shown));
  parts.working.set(stamp, () => present(workingNode(view, { live: liveNode(view), stop: stopButton(view) })));
  parts.decision.set(stamp, () => decisionNodes(view, shown, target.projectId));
  parts.start.set(stamp, () => present(startPanel(view, key)));
  parts.still.set(stamp, () => stillOpenNodes(shown, key));
  parts.empty.toggleAttribute('hidden', file !== undefined);
  parts.bar.set([...stamp, file?.path, source], () => fileBar(shown, key, file, source));
  if (file !== undefined) {
    parts.body.show({ key, file, source, marks: openMarks(view, file) });
  }
  parts.sides.threads.set(stamp, () => threadsNode(view));
  parts.sides.below.set(stamp, () => belowNode(view));
  parts.technical.set([...stamp, written], () => (written ? technicalNodes(view, shown, key) : []));
}

function draw(parts: Parts, target: Target): void {
  const key = documentKey(target.projectId, target.feature, target.doc);
  const { view, shown } = features.open;
  parts.notices.set([features.version, key], () => present(...problemNodes(), view === null || shown === null ? null : behindNode(view, shown)));
  if (view === null || shown === null) {
    drawLoading(parts, target, key);
  } else {
    drawDocument(parts, target, view, shown);
  }
}

/** The text of one document of a feature, inside the feature page: what is decided about it on top, the text, and the remarks beside it. */
export function createDocumentView(): DocumentPage {
  const { aside, sides } = createSides();
  const body = createDocumentBody({ onComment: (file, quote, text) => addThread(file, quote, text) });
  const bar = new Region(el('div', { class: 'doc-filebar' }));
  const empty = el('p', { class: 'quiet', hidden: '' }, 'No file of this document exists yet.');
  const hint = el('p', { class: 'muted help doc-hint' }, 'Something not right? Select the words and say what should change. Nothing is rewritten without showing you first. Press Escape to drop a selection comment.');
  const layout = el('div', { class: 'doc-layout', hidden: '' }, el('article', { class: 'card doc-article', 'aria-label': 'The document' }, bar.root, empty, body.root, hint), aside);
  const parts = {
    head: new Region(el('header', { class: 'doc-head' })),
    notices: new Region(el('div', { class: 'feature-notices' })),
    working: new Region(el('div', { class: 'doc-working-slot' })),
    decision: new Region(el('div', { class: 'doc-decision-slot' })),
    start: new Region(el('div', { class: 'doc-start-slot' })),
    still: new Region(el('div', { class: 'doc-still-slot' })),
    technical: new Region(el('div', { class: 'doc-technical-slot' })),
    bar,
    sides,
    layout,
    empty,
    body,
  };
  const root = el('section', { class: 'view-document', hidden: '' }, parts.head.root, parts.notices.root, parts.working.root, parts.decision.root, parts.start.root, parts.still.root, layout, parts.technical.root);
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
      const { projectId, feature, doc } = features.open;
      active = route.name === 'feature' && projectId !== null && feature !== null && doc !== null;
      if (active && projectId !== null && feature !== null && doc !== null) {
        draw(parts, { projectId, feature, doc });
      }
    },
  };
}
