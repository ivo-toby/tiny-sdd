import type { Allowed, DocName, DocumentView as Document, FeatureLoopState } from '../../../src/api/feature-contract.js';
import { anotherRound, approveDocument, redraw, registerTasks, startDocument, stopDocument } from '../features-controller.js';
import { shortDigest } from '../features-model.js';
import { shortDate } from '../feature-steps.js';
import { documentKey, features, flagOf, isBehind, setDraft, setFlag } from '../features-store.js';
import { el, present } from '../dom.js';
import { plural } from '../format.js';
import { featurePath } from '../routes.js';
import { featureButton, skipForm, textField } from './feature-ui.js';
import { problemNode } from './problem.js';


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
  const raw = reason.paths === null ? reason.message : `${reason.message} Outside the change: ${reason.paths.join(', ')}`;
  return problemNode({ code: reason.code, message: raw });
}

/** What each text is about, in the words of the page, for the buttons that start it. */
const WHAT_OF: Readonly<Record<DocName, string>> = { brief: 'what it does', design: 'how it is built', slices: 'the parts' };

interface StartCopy {
  readonly heading: string;
  readonly intro: string | null;
  readonly label: string;
  readonly placeholder: string;
  readonly verb: string;
}

/** The words of the start panel: a document that exists is a draft to read, review or rework; one that does not is asked for. */
function startCopy(view: Document, ended: boolean): StartCopy {
  const exists = view.files.length > 0;
  const idea = view.doc === 'brief' && !exists;
  const what = WHAT_OF[view.doc];
  const heading = exists ? 'A DRAFT NOBODY HAS CHECKED YET' : 'HAVE IT WRITTEN';
  return {
    heading: ended ? 'THE LAST TRY STOPPED' : heading,
    intro: exists && !ended ? 'This text is a draft. Read it, then have it checked, approve it below, or have it written again.' : null,
    label: idea ? 'The idea' : 'A note (optional)',
    placeholder: idea ? 'Describe the idea in a few sentences: who it is for and what it should do.' : 'Anything the writer should know.',
    verb: exists ? 'Have it written again' : `Write ${what}`,
  };
}

/** The writer's first run (the idea of a brief), a review of a draft that exists, or a fresh run after one that failed or was stopped. */
export function startPanel(view: Document, key: string): HTMLElement | null {
  const { loop } = view;
  const ended = loop !== null && (loop.state === 'failed' || loop.state === 'stopped');
  if (loop !== null && !ended) {
    return null;
  }
  const draftKey = `start:${key}`;
  const exists = view.files.length > 0;
  const copy = startCopy(view, ended);
  const instruction = textField(draftKey, 'textarea', { 'aria-label': `A note about ${WHAT_OF[view.doc]}`, rows: '4', placeholder: copy.placeholder });
  const refusal = refusalOf(view.actions.start);
  const start = featureButton({ label: ended ? 'Start again' : copy.verb, busy: 'start', turn: !exists, ghost: exists, refusal }, () => {
    void startDocument(instruction.value).then((started) => {
      if (started) {
        setDraft(draftKey, '');
      }
    });
  });
  const review = exists
    ? featureButton({ label: 'Have it checked as it is', busy: 'review-only', turn: true, refusal }, () => {
        void startDocument('', { reviewOnly: true });
      })
    : null;
  return el(
    'section',
    { class: 'card feature-card doc-start', 'aria-label': `Have ${WHAT_OF[view.doc]} written` },
    el('h2', { class: 'section-label mono' }, copy.heading),
    endedLine(view),
    copy.intro === null ? null : el('p', { class: 'muted' }, copy.intro),
    el('label', { class: 'feature-field' }, el('span', { class: 'field-label' }, copy.label), instruction),
    el('div', { class: 'feature-buttons' }, review, start),
    reasonLine('Starting', view.actions.start),
  );
}

const APPROVE_LABEL: Readonly<Record<DocName, string>> = { brief: 'Approve: this is what I want', design: 'Approve: build it this way', slices: 'Approve: cut it into these parts' };

function approveControls(view: Document, behind: boolean): Node[] {
  const refusal = behind ? 'The document changed; read the new version first.' : refusalOf(view.actions.approve);
  const name = features.operator === '' ? textField('operator', 'input', { 'aria-label': 'Your name, recorded with the approval', placeholder: 'Your name' }) : null;
  const approve = featureButton({ label: APPROVE_LABEL[view.doc], busy: 'approve', turn: true, refusal }, () => {
    void approveDocument(name?.value ?? '');
  });
  return present(approve, name);
}

/** The button sits in the row of the other buttons; the note field hangs below the row, so every button shares one baseline. */
function roundControls(view: Document, noteKey: string): { readonly button: HTMLButtonElement; readonly note: HTMLElement } {
  const note = textField(noteKey, 'textarea', { 'aria-label': 'A note for the writer in the next round', placeholder: 'A note for the writer (optional)', rows: '2' });
  const button = featureButton({ label: 'Have it checked once more', busy: 'round', ghost: true, refusal: refusalOf(view.actions.round) }, () => {
    void anotherRound(note.value).then((started) => {
      if (started) {
        setDraft(noteKey, '');
        note.value = '';
      }
    });
  });
  return { button, note: el('details', { class: 'feature-disclosure doc-note-details' }, el('summary', {}, 'Add a note for the next round'), note) };
}

function skipControl(view: Document): Node | null {
  if (view.doc !== 'design' || view.state === 'skipped') {
    return null;
  }
  const key = `skip:${view.feature.id}:open`;
  return featureButton({ label: 'It is small, skip this step…', ghost: true, refusal: refusalOf(view.actions.skip) }, () => {
    setFlag(key, !flagOf(key));
    redraw();
  });
}

function registerControl(view: Document, projectId: string): Node | null {
  if (view.doc !== 'slices') {
    return null;
  }
  const register = featureButton({ label: 'Create the parts', busy: `register:${view.feature.id}`, turn: view.state === 'approved', refusal: refusalOf(view.actions.register) }, () => void registerTasks(view.feature.id));
  return view.registration.complete ? el('a', { class: 'button primary', href: featurePath(projectId, view.feature.id, 'build') }, 'Go to the parts being built') : register;
}

const WHEN_APPROVED: Readonly<Record<DocName, readonly string[]>> = {
  brief: ['this text is fixed as what you asked for', 'step 3 starts: how it is built gets written', 'that comes back to you to read'],
  design: ['this text is fixed as how it is built', 'step 4 starts: the parts get written', 'that comes back to you to read'],
  slices: ['these parts are fixed', 'you then create them as parts of the project', 'for each part you say go; a worker builds it and a reviewer checks it'],
};

interface Stand {
  readonly mark: '✓' | '!' | '?';
  readonly text: string;
}

function answersIn(view: Document): number {
  return view.interview === null ? 0 : view.interview.questions.filter((question) => question.answer !== null).length;
}

function writtenStand(view: Document): Stand {
  if (view.files.length === 0) {
    return { mark: '?', text: 'Not written yet.' };
  }
  const answers = answersIn(view);
  return { mark: '✓', text: answers > 0 ? `Written from your ${plural(answers, 'answer')}.` : 'Written.' };
}

const WRITING = 'It is being written or checked right now.';

const LOOP_STAND: Readonly<Record<FeatureLoopState, (checks: number, small: string) => Stand>> = {
  clean: (checks, small) => ({ mark: '✓', text: `Checked ${plural(checks, 'time')}; nothing serious is left${small}.` }),
  limit: (checks) => ({ mark: '!', text: `Checked ${plural(checks, 'time')}, the most you allowed; some remarks are still open.` }),
  failed: () => ({ mark: '!', text: 'The last run failed. Start it again below.' }),
  stopped: () => ({ mark: '!', text: 'The last run was stopped.' }),
  writing: () => ({ mark: '?', text: WRITING }),
  reviewing: () => ({ mark: '?', text: WRITING }),
};

function checkedStand(view: Document): Stand {
  const { loop } = view;
  const checks = loop === null ? 0 : loop.rounds.filter((round) => round.review.state === 'done').length;
  if (loop === null || checks === 0) {
    return { mark: '?', text: working(view) ? WRITING : 'Nobody has checked it yet.' };
  }
  const small = view.below.length === 0 ? '' : `, ${plural(view.below.length, 'small remark')}`;
  return LOOP_STAND[loop.state](checks, small);
}

function openStand(view: Document): Stand | null {
  const threads = view.threads.filter((thread) => ['open', 'answering', 'proposed', 'failed'].includes(thread.state)).length;
  const total = threads + view.openDecisions;
  return total === 0 ? null : { mark: '?', text: total === 1 ? 'One question is still open.' : `${String(total)} questions are still open.` };
}

/** Where the document stands, in ticks: written, checked, anything still open or changed after the check. */
export function standsOf(view: Document): Stand[] {
  const changed: Stand | null = view.changedSinceReview ? { mark: '!', text: 'The text changed after the last check.' } : null;
  return [writtenStand(view), checkedStand(view), openStand(view), changed].filter((stand): stand is Stand => stand !== null);
}

const MARK_WORD: Readonly<Record<string, string>> = { '✓': 'done', '!': 'warning' };

function standEl(stand: Stand): HTMLLIElement {
  const word = MARK_WORD[stand.mark] ?? 'open';
  return el('li', { class: `stand stand-${word}` }, mark(stand.mark), el('span', { class: 'visually-hidden' }, `${word}: `), stand.text);
}

const READ_TITLE: Readonly<Record<DocName, string>> = { brief: 'Read what it does, then approve it', design: 'Read how it is built, then approve it', slices: 'Read the parts, then approve them' };

function working(view: Document): boolean {
  return view.loop?.state === 'writing' || view.loop?.state === 'reviewing';
}

function mark(text: string): Node {
  return el('span', { class: 'stand-mark', 'aria-hidden': 'true' }, text);
}

function approvedLine(view: Document): Node | null {
  if (view.approval !== null && view.state === 'approved') {
    return el('p', { class: 'doc-approved' }, mark('✓'), `Approved by ${view.approval.by} on ${shortDate(view.approval.at)}. This text is fixed; any later change asks for your approval again.`);
  }
  return view.skip === null ? null : el('p', { class: 'doc-approved' }, mark('–'), `Skipped by ${view.skip.by} on ${shortDate(view.skip.at)}: ${view.skip.reason}`);
}

function needsDecision(view: Document): boolean {
  return view.state !== 'approved' && view.state !== 'skipped';
}

function footNotes(view: Document): Node[] {
  const { registration } = view;
  const decisions = view.openDecisions;
  return present(
    view.doc === 'slices' ? el('p', { class: 'muted doc-bind' }, `${String(registration.registered.length)} of ${plural(registration.expected.length, 'part')} created in the project`) : null,
    decisions > 0 ? el('p', { class: 'feature-refusal' }, `${plural(decisions, 'open decision')} in the files of the parts; the checker refuses a plan that has any.`) : null,
  );
}

function titleOf(view: Document, decide: boolean): string {
  if (!decide) {
    return 'This text is settled';
  }
  return working(view) ? 'A model is working on this text' : READ_TITLE[view.doc];
}

function standsBody(view: Document): Node {
  return el(
    'div',
    { class: 'card-body' },
    el('div', { class: 'card-left' }, el('section', { class: 'card-section' }, el('h4', { class: 'cap mono' }, 'WHERE IT STANDS'), el('ul', { class: 'stands' }, ...standsOf(view).map(standEl)))),
    el('div', { class: 'card-right' }, el('section', { class: 'card-facts' }, el('h4', { class: 'cap mono' }, 'WHAT HAPPENS WHEN YOU APPROVE'), el('ul', { class: 'when-approved mono' }, ...WHEN_APPROVED[view.doc].map((line) => el('li', {}, `→ ${line}`))))),
  );
}

function asLine(): Node | null {
  const name = features.operator;
  return name === '' || name === null ? null : el('span', { class: 'muted doc-as' }, `as ${name}`);
}

function actionsRow(view: Document, projectId: string, round: ReturnType<typeof roundControls>, behind: boolean): Node {
  const decide = needsDecision(view);
  const stop = view.actions.stop.ok ? featureButton({ label: 'Stop', busy: 'stop' }, () => void stopDocument()) : null;
  const deciding = decide ? [...approveControls(view, behind), round.button, stop, skipControl(view)] : [stop];
  return el('div', { class: 'doc-actions' }, ...deciding, registerControl(view, projectId), decide ? asLine() : null);
}

function reasons(view: Document, behind: boolean): Node[] {
  const decide = needsDecision(view);
  const approve = behind ? el('p', { class: 'feature-refusal muted' }, 'Approve is off: the document changed; read the new version first.') : reasonLine('Approve', view.actions.approve);
  return present(decide ? approve : null, decide ? reasonLine('Another check', view.actions.round) : null, view.doc === 'slices' ? reasonLine('Creating the parts', view.actions.register) : null);
}

/** What the operator decides about the document, on top of it: where it stands, what approving does, and the buttons. */
export function decisionNodes(view: Document, shown: Document, projectId: string): Node[] {
  if (view.files.length === 0) {
    return [];
  }
  const behind = isBehind({ ...features.open, view, shown });
  const round = roundControls(view, `note:${documentKey(projectId, view.feature.id, view.doc)}`);
  const decide = needsDecision(view);
  const badge = working(view) ? 'WORKING' : 'YOUR TURN';
  return [
    el(
      'section',
      { class: `card doc-decision${decide && !working(view) ? ' you' : ''}`, 'aria-label': 'Your decision', 'data-state': view.state },
      el('div', { class: 'card-head' }, el('span', { class: 'badge mono' }, decide ? badge : 'DECIDED'), el('h2', { class: 'turn-title' }, titleOf(view, decide))),
      decide ? standsBody(view) : null,
      approvedLine(view),
      actionsRow(view, projectId, round, behind),
      decide ? round.note : null,
      flagOf(`skip:${view.feature.id}:open`) && view.doc === 'design' ? skipForm(view.feature.id) : null,
      ...footNotes(view),
      ...reasons(view, behind),
    ),
  ];
}

/** What the technical details of a document hold apart from the rounds: where its text lives and what an approval binds. */
export function bindNotes(shown: Document): Node[] {
  return [el('p', { class: 'muted mono doc-bind' }, `approval binds sha ${shortDigest(shown.digest)}; any later change asks for approval again`)];
}
