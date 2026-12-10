import type { Allowed, DocName, DocumentView as Document, FeatureLoopState } from '../../../src/api/feature-contract.js';
import { anotherRound, approveDocument, redraw, registerTasks, checkWhole, startDocument } from '../features-controller.js';
import { shortDate } from '../feature-steps.js';
import { documentKey, features, flagOf, isBehind, setDraft, setFlag } from '../features-store.js';
import { el, present } from '../dom.js';
import { plural } from '../format.js';
import { reasonLine, refusalLines, type Named } from './document-reasons.js';
import { askTitle, retryOpen, roundLabel, seriousOpen, seriousTitles, smallOpen } from './document-open-points.js';
import { featurePath, viewPath } from '../routes.js';
import { featureButton, skipForm, textField } from './feature-ui.js';
import { problemNode } from './problem.js';


export function refusalOf(allowed: Allowed): string | null {
  return allowed.ok ? null : allowed.message;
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

/** The writer's first run of a text that does not exist yet: the idea of a brief, or a note. A text that exists is decided in the decision block on top of it. */
export function startPanel(view: Document, key: string): HTMLElement | null {
  const { loop } = view;
  const ended = loop !== null && (loop.state === 'failed' || loop.state === 'stopped');
  if (view.files.length > 0 || (loop !== null && !ended)) {
    return null;
  }
  const draftKey = `start:${key}`;
  const idea = view.doc === 'brief';
  const what = WHAT_OF[view.doc];
  const instruction = textField(draftKey, 'textarea', { 'aria-label': `A note about ${what}`, rows: '4', placeholder: idea ? 'Describe the idea in a few sentences: who it is for and what it should do.' : 'Anything the writer should know.' });
  const start = featureButton({ label: ended ? 'Start again' : `Write ${what}`, busy: 'start', turn: true, refusal: refusalOf(view.actions.start) }, () => {
    void startDocument(instruction.value).then((started) => {
      if (started) {
        setDraft(draftKey, '');
      }
    });
  });
  return el(
    'section',
    { class: 'card feature-card doc-start', 'aria-label': `Have ${what} written` },
    el('h2', { class: 'section-label mono' }, ended ? 'THE LAST TRY STOPPED' : 'HAVE IT WRITTEN'),
    endedLine(view),
    el('label', { class: 'feature-field' }, el('span', { class: 'field-label' }, idea ? 'The idea' : 'A note (optional)'), instruction),
    el('div', { class: 'feature-buttons' }, start),
    reasonLine('Starting', view.actions.start),
  );
}

const APPROVE_LABEL: Readonly<Record<DocName, string>> = { brief: 'Approve: this is what I want', design: 'Approve: build it this way', slices: 'Approve: cut it into these parts' };

function approveControls(view: Document, behind: boolean, unchecked = false, withOpen = false): Node[] {
  const refusal = behind ? 'The document changed; read the new version first.' : refusalOf(view.actions.approve);
  const name = features.operator === '' ? textField('operator', 'input', { 'aria-label': 'Your name, recorded with the approval', placeholder: 'Your name' }) : null;
  const label = withOpen ? 'Approve it as it is' : APPROVE_LABEL[view.doc];
  const approve = featureButton({ label: unchecked ? 'Approve without a check' : label, busy: 'approve', ...(unchecked || withOpen ? { ghost: true } : { turn: true }), refusal }, () => {
    void approveDocument(name?.value ?? '');
  });
  return present(approve, name);
}

/** The button sits in the row of the other buttons; the note field hangs below the row, so every button shares one baseline. */
function roundControls(view: Document, noteKey: string): { readonly button: HTMLButtonElement; readonly note: HTMLElement } {
  const note = textField(noteKey, 'textarea', { 'aria-label': 'A note for the writer in the next round', placeholder: 'A note for the writer (optional)', rows: '2' });
  const button = featureButton({ label: roundLabel(view), busy: 'round', ...(seriousOpen(view) > 0 ? { turn: true } : { ghost: true }), refusal: refusalOf(view.actions.round) }, () => {
    void anotherRound(note.value).then((started) => {
      if (started) {
        setDraft(noteKey, '');
        note.value = '';
      }
    });
  });
  // The round button fixes and then only confirms the fix; a fresh read of everything is the rarer wish, so it sits behind the disclosure.
  const whole = featureButton({ label: 'Check the whole text again', busy: 'review-only', ghost: true, refusal: refusalOf(view.actions.round) }, () => {
    void checkWhole();
  });
  const help = el('p', { class: 'muted help' }, 'The button above has the open points fixed and then only confirms that fix. A check of the whole text reads everything afresh and may find new points.');
  return { button, note: el('details', { class: 'feature-disclosure doc-note-details' }, el('summary', {}, 'More: a note for the writer, or a fresh check'), note, help, whole) };
}

/** A text that exists while no check is running or done: nobody looked at it yet, or the last run failed or was stopped. */
function unchecked(view: Document): boolean {
  const { loop } = view;
  return needsDecision(view) && (loop === null || loop.state === 'failed' || loop.state === 'stopped');
}

/** For an unchecked text: have it checked (the step that is asked), have it written again, and a note for the writer. */
function uncheckedControls(view: Document, draftKey: string): { readonly buttons: readonly Node[]; readonly note: HTMLElement } {
  const instruction = textField(draftKey, 'textarea', { 'aria-label': `A note about ${WHAT_OF[view.doc]}`, rows: '3', placeholder: 'Anything the writer should know when it writes the text again.' });
  const refusal = refusalOf(view.actions.start);
  // A run that ended with points of a check still open is tried again first: the writer fixes them, then the check runs.
  const retry = retryOpen(view);
  const review = featureButton({ label: 'Have it checked as it is', busy: 'review-only', ...(retry > 0 ? { ghost: true } : { turn: true }), refusal }, () => {
    void startDocument('', { reviewOnly: true });
  });
  const again = featureButton({ label: retry > 0 ? `Try again: fix the ${plural(retry, 'open point')} and check` : 'Have it written again', busy: 'start', ...(retry > 0 ? { turn: true } : { ghost: true }), refusal }, () => {
    void startDocument(instruction.value).then((started) => {
      if (started) {
        setDraft(draftKey, '');
      }
    });
  });
  return { buttons: retry > 0 ? [again, review] : [review, again], note: el('details', { class: 'feature-disclosure doc-note-details' }, el('summary', {}, 'Add a note for the writer'), instruction) };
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
  if (view.registration.complete) {
    return el('a', { class: 'button primary', href: featurePath(projectId, view.feature.id, 'build') }, 'Go to the parts being built');
  }
  // Before the approval the button could only be off; it appears when it is the next step.
  return view.state === 'approved' ? register : null;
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
  limit: (checks) => ({ mark: '!', text: `Checked ${plural(checks, 'time')}, the most that run without asking you.` }),
  failed: () => ({ mark: '!', text: 'The last run failed.' }),
  stopped: () => ({ mark: '!', text: 'The last run was stopped.' }),
  writing: () => ({ mark: '?', text: WRITING }),
  reviewing: () => ({ mark: '?', text: WRITING }),
};

/** What ended the last run, in one sentence: the check or the writing, failed or stopped. */
function endedText(view: Document): string {
  const { loop } = view;
  const step = loop?.rounds.at(-1)?.writer.state === 'done' ? 'check' : 'writing';
  if (loop?.state === 'stopped') {
    return step === 'check' ? 'The check was stopped before it finished.' : 'The writing was stopped before it finished.';
  }
  return step === 'check' ? 'The check could not run; the text itself is written.' : 'The writing did not finish.';
}

function checkedStand(view: Document): Stand {
  const { loop } = view;
  const checks = loop === null ? 0 : loop.rounds.filter((round) => round.review.state === 'done').length;
  if (loop !== null && (loop.state === 'failed' || loop.state === 'stopped')) {
    return { mark: '!', text: endedText(view) };
  }
  if (loop === null || checks === 0) {
    return { mark: '?', text: working(view) ? WRITING : 'Nobody has checked it yet.' };
  }
  const small = smallOpen(view) === 0 ? '' : `, ${plural(smallOpen(view), 'small remark')}`;
  return LOOP_STAND[loop.state](checks, small);
}

/** What the last check left open, as its own line: serious findings stop the approval being the obvious step. */
function leftOpenStand(view: Document): Stand | null {
  const serious = seriousOpen(view);
  if (serious === 0) {
    return null;
  }
  const small = smallOpen(view) === 0 ? '' : ` and ${plural(smallOpen(view), 'small remark')}`;
  const titles = seriousTitles(view);
  const named = titles.length === 0 ? '' : `: ${titles.map((title) => `"${title}"`).join('; ')}`;
  return { mark: '!', text: `The last check found ${plural(serious, 'serious point')}${named}${small === '' ? '' : `,${small}`}. They are not fixed yet.` };
}

function openStand(view: Document): Stand | null {
  const threads = view.threads.filter((thread) => ['open', 'answering', 'proposed', 'failed'].includes(thread.state)).length;
  const total = threads + view.openDecisions;
  return total === 0 ? null : { mark: '?', text: total === 1 ? 'One question is still open.' : `${String(total)} questions are still open.` };
}

/** Where the document stands, in ticks: written, checked, anything still open or changed after the check. */
export function standsOf(view: Document): Stand[] {
  const changed: Stand | null = view.changedSinceReview ? { mark: '!', text: 'The text changed after the last check.' } : null;
  return [writtenStand(view), checkedStand(view), leftOpenStand(view), openStand(view), changed].filter((stand): stand is Stand => stand !== null);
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
  if (working(view)) {
    return 'A model is working on this text';
  }
  const ask = askTitle(view);
  if (ask !== null) {
    return ask;
  }
  if (view.loop?.state === 'failed') {
    return 'The last run failed: have it checked again';
  }
  if (view.loop?.state === 'stopped') {
    return 'The last run was stopped: have it checked';
  }
  return view.loop === null ? 'Nobody has checked this text yet' : READ_TITLE[view.doc];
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

function actionsRow(view: Document, projectId: string, round: { readonly buttons: readonly Node[] }, behind: boolean): Node {
  const decide = needsDecision(view);
  // With serious points open the round is the step that is asked, and approving is the exception.
  const roundFirst = unchecked(view) || seriousOpen(view) > 0;
  const first = roundFirst ? [...round.buttons, ...approveControls(view, behind, unchecked(view), seriousOpen(view) > 0)] : [...approveControls(view, behind), ...round.buttons];
  const deciding = decide ? [...first, skipControl(view)] : [];
  return el('div', { class: 'doc-actions' }, ...deciding, registerControl(view, projectId), decide ? asLine() : null);
}

/** Where the models are chosen, for a refusal that only the settings can lift. */
function settingsLink(view: Document, projectId: string): Node | null {
  const codes = [view.actions.start, view.actions.round].flatMap((allowed) => (allowed.ok ? [] : [allowed.code]));
  const about = codes.some((code) => code === 'FEATURE_SAME_MODEL' || code === 'CONTROLLER_NOT_CONFIGURED');
  return about && needsDecision(view) ? el('p', { class: 'doc-off-link' }, el('a', { class: 'button', href: viewPath(projectId, 'settings') }, 'Open Settings to choose the models')) : null;
}

/** Why a button is off, only when the operator has to do something about it, and each reason once. */
function reasons(view: Document, behind: boolean): Node[] {
  const approve = behind ? el('p', { class: 'feature-refusal doc-off' }, el('strong', {}, 'Approve is off. '), 'The document changed; read the new version first.') : null;
  const check: Named = unchecked(view) ? { prefix: 'Starting', allowed: view.actions.start } : { prefix: 'Another check', allowed: view.actions.round };
  return present(approve, ...refusalLines([...(behind ? [] : [{ prefix: 'Approve', allowed: view.actions.approve }]), check]));
}

function controlsOf(view: Document, key: string): { readonly buttons: readonly Node[]; readonly note: HTMLElement } {
  if (unchecked(view)) {
    return uncheckedControls(view, `start:${key}`);
  }
  const again = roundControls(view, `note:${key}`);
  return { buttons: [again.button], note: again.note };
}

function headOf(view: Document, decide: boolean): Node {
  const badge = working(view) ? 'WORKING' : 'YOUR TURN';
  return el('div', { class: 'card-head' }, el('span', { class: 'badge mono' }, decide ? badge : 'DECIDED'), el('h2', { class: 'turn-title' }, titleOf(view, decide)));
}

function nothingToDecide(view: Document): boolean {
  return view.files.length === 0 || (needsDecision(view) && working(view));
}

/** What the operator decides about the document, on top of it: where it stands, what approving does, and the buttons. */
export function decisionNodes(view: Document, shown: Document, projectId: string): Node[] {
  // Without a text there is nothing to decide. While a model works the band above says so; the decision comes back when it is done.
  if (nothingToDecide(view)) {
    return [];
  }
  const behind = isBehind({ ...features.open, view, shown });
  const round = controlsOf(view, documentKey(projectId, view.feature.id, view.doc));
  const decide = needsDecision(view);
  const ended = unchecked(view) ? endedLine(view) : null;
  const deciding = decide ? present(standsBody(view), ended) : [];
  return [
    el(
      'section',
      { class: `card doc-decision${decide && !working(view) ? ' you' : ''}`, 'aria-label': 'Your decision', 'data-state': view.state },
      headOf(view, decide),
      ...deciding,
      approvedLine(view),
      // Why a button is off stands above the buttons: below them it was read as a footnote.
      ...(needsDecision(view) ? reasons(view, behind) : []),
      settingsLink(view, projectId),
      actionsRow(view, projectId, round, behind),
      decide ? round.note : null,
      flagOf(`skip:${view.feature.id}:open`) && view.doc === 'design' ? skipForm(view.feature.id) : null,
      ...footNotes(view),
    ),
  ];
}

