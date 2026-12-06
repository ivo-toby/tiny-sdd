import type { Allowed, DocName, DocumentView as Document } from '../../../src/api/feature-contract.js';
import { anotherRound, approveDocument, redraw, registerTasks, startDocument, stopDocument } from '../features-controller.js';
import { shortDigest } from '../features-model.js';
import { documentKey, features, flagOf, isBehind, setDraft, setFlag } from '../features-store.js';
import { el, mono, present } from '../dom.js';
import { viewPath } from '../routes.js';
import { featureButton, skipForm, textField } from './feature-ui.js';

const FILE_ERROR = 'file-error';

export function refusalOf(allowed: Allowed): string | null {
  return allowed.ok ? null : allowed.message;
}

export function reasonLine(prefix: string, allowed: Allowed): Node | null {
  return allowed.ok ? null : el('p', { class: 'feature-refusal muted' }, `${prefix} is off: ${allowed.message} (${allowed.code})`);
}

function endedLine(view: Document): Node | null {
  const reason = view.loop?.reason ?? null;
  if (reason === null) {
    return null;
  }
  const outside = reason.paths === null ? '' : ` Outside the change: ${reason.paths.join(', ')}`;
  return el('p', { class: FILE_ERROR }, `${reason.message} `, mono(reason.code, 'muted'), outside);
}

/** The writer's first run (the idea of a brief), or a fresh run after one that failed or was stopped. */
export function startPanel(view: Document, key: string): HTMLElement | null {
  const { loop } = view;
  const ended = loop !== null && (loop.state === 'failed' || loop.state === 'stopped');
  if (loop !== null && !ended) {
    return null;
  }
  const draftKey = `start:${key}`;
  const label = view.doc === 'brief' ? 'The idea' : 'A note for the writer';
  const placeholder = view.doc === 'brief' ? 'Describe the idea in a few sentences: who it is for and what it should do.' : 'Anything the writer should know (optional).';
  const instruction = textField(draftKey, 'textarea', { 'aria-label': `What the ${view.doc} should cover`, rows: '4', placeholder });
  const start = featureButton({ label: ended ? 'Start again' : `Write the ${view.doc}`, busy: 'start', turn: true, refusal: refusalOf(view.actions.start) }, () => {
    void startDocument(instruction.value).then((started) => {
      if (started) {
        setDraft(draftKey, '');
      }
    });
  });
  return el(
    'section',
    { class: 'card feature-card doc-start', 'aria-label': `Start the ${view.doc}` },
    el('h2', { class: 'section-label mono' }, ended ? 'THE LAST RUN ENDED' : 'ASK THE WRITER'),
    endedLine(view),
    el('label', { class: 'feature-field' }, el('span', { class: 'field-label' }, label), instruction),
    el('div', { class: 'feature-buttons' }, start),
    reasonLine('Starting', view.actions.start),
  );
}

const APPROVE_LABEL: Readonly<Record<DocName, string>> = { brief: 'Approve brief, go to design', design: 'Approve design, go to slices', slices: 'Approve slices' };

function approveControls(view: Document, behind: boolean): Node[] {
  const refusal = behind ? 'The document changed; read the new version first.' : refusalOf(view.actions.approve);
  const name = features.operator === '' ? textField('operator', 'input', { 'aria-label': 'Your name, recorded with the approval', placeholder: 'Your name' }) : null;
  const approve = featureButton({ label: APPROVE_LABEL[view.doc], busy: 'approve', turn: true, refusal }, () => {
    void approveDocument(name?.value ?? '');
  });
  return present(approve, name);
}

function roundControls(view: Document, noteKey: string): Node {
  const note = textField(noteKey, 'textarea', { 'aria-label': 'A note for the writer in the next round', placeholder: 'A note for the writer (optional)', rows: '2' });
  const round = featureButton({ label: 'Ask for another review round', busy: 'round', refusal: refusalOf(view.actions.round) }, () => {
    void anotherRound(note.value).then((started) => {
      if (started) {
        setDraft(noteKey, '');
        note.value = '';
      }
    });
  });
  return el('div', { class: 'doc-round' }, round, el('details', { class: 'feature-disclosure doc-note-details' }, el('summary', {}, 'Add a note for the next round'), note));
}

function skipControl(view: Document): Node | null {
  if (view.doc !== 'design' || view.state === 'skipped') {
    return null;
  }
  const key = `skip:${view.feature.id}:open`;
  return featureButton({ label: 'Skip design…', ghost: true, refusal: refusalOf(view.actions.skip) }, () => {
    setFlag(key, !flagOf(key));
    redraw();
  });
}

function registerControl(view: Document, projectId: string): Node | null {
  if (view.doc !== 'slices') {
    return null;
  }
  const register = featureButton({ label: 'Register tasks', busy: `register:${view.feature.id}`, turn: view.state === 'approved', refusal: refusalOf(view.actions.register) }, () => void registerTasks(view.feature.id));
  return view.registration.complete ? el('a', { class: 'button primary', href: viewPath(projectId, 'tasks') }, 'Open tasks') : register;
}

function footNotes(view: Document, shown: Document): Node[] {
  const { registration } = view;
  const decisions = view.openDecisions;
  const plural = decisions === 1 ? '' : 's';
  return present(
    el('p', { class: 'muted mono doc-bind' }, `approval binds sha ${shortDigest(shown.digest)}; any later change asks for approval again`),
    view.doc === 'slices' ? el('p', { class: 'muted mono doc-bind' }, `registered ${String(registration.registered.length)} of ${String(registration.expected.length)} tasks`) : null,
    decisions > 0 ? el('p', { class: 'feature-refusal' }, `${String(decisions)} open decision${plural} in the slice files; the validator refuses a plan that has any.`) : null,
  );
}

export function actionsNodes(view: Document, shown: Document, projectId: string): Node[] {
  const behind = isBehind({ ...features.open, view, shown });
  const stop = view.actions.stop.ok ? featureButton({ label: 'Stop', busy: 'stop' }, () => void stopDocument()) : null;
  const skipOpen = flagOf(`skip:${view.feature.id}:open`);
  return present(
    el('div', { class: 'doc-actions' }, ...approveControls(view, behind), roundControls(view, `note:${documentKey(projectId, view.feature.id, view.doc)}`), stop, skipControl(view), registerControl(view, projectId)),
    skipOpen && view.doc === 'design' ? skipForm(view.feature.id) : null,
    ...footNotes(view, shown),
    behind ? el('p', { class: 'feature-refusal muted' }, 'Approve is off: the document changed; read the new version first.') : reasonLine('Approve', view.actions.approve),
    reasonLine('Another round', view.actions.round),
    view.doc === 'slices' ? reasonLine('Register', view.actions.register) : null,
  );
}

