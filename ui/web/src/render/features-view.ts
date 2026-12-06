import type { FeatureSummary, FeaturesData } from '../../../src/api/feature-contract.js';
import { createFeature, redraw, registerTasks, UNSUPPORTED } from '../features-controller.js';
import { badgeOf, cardActions, factsOf, type CardAction } from '../features-model.js';
import { draftOf, features, flagOf, setDraft, setFlag } from '../features-store.js';
import { el, mono } from '../dom.js';
import { Region } from '../region.js';
import { documentPath, viewPath } from '../routes.js';
import type { State } from '../store.js';
import { featureButton, noticeNode, skipForm, textField } from './feature-ui.js';
import { stageStripEl } from './stage-strip.js';

export interface FeaturesView {
  readonly root: HTMLElement;
  update(state: State): void;
}

function factsEl(summary: FeatureSummary, data: FeaturesData): HTMLElement {
  const facts = factsOf(summary, data.settings.threshold);
  const part = (label: string, value: string | null, tone = ''): HTMLSpanElement | null => (value === null ? null : el('span', {}, `${label} `, el('span', { class: `fact-value ${tone}`.trim() }, value)));
  return el(
    'div',
    { class: 'feature-facts mono' },
    part('written by', facts.writer),
    part('reviewed by', facts.reviewer),
    part('rounds', facts.rounds),
    part('findings', facts.findings, summary.findings !== null && summary.findings.aboveThreshold > 0 ? 'fact-bad' : 'fact-ok'),
    part('open questions', String(facts.questions), facts.questions > 0 ? 'fact-turn' : ''),
  );
}

function actionNode(projectId: string, summary: FeatureSummary, action: CardAction): Node {
  switch (action.kind) {
    case 'doc':
      return el('a', { class: `button${action.primary ? ' turn-button' : ' ghost'}`, href: documentPath(projectId, summary.id, action.doc) }, action.label);
    case 'tasks':
      return el('a', { class: `button${action.primary ? ' primary' : ' ghost'}`, href: viewPath(projectId, 'tasks') }, action.label);
    case 'register':
      return featureButton({ label: action.label, busy: `register:${summary.id}`, turn: true }, () => {
        void registerTasks(summary.id);
      });
    case 'skip':
      return featureButton({ label: action.label, ghost: true }, () => {
        setFlag(`skip:${summary.id}:open`, !flagOf(`skip:${summary.id}:open`));
        redraw();
      });
  }
}

function problemLine(summary: FeatureSummary): Node | null {
  if (summary.error === null) {
    return null;
  }
  return el('p', { class: 'file-error' }, `${summary.error.message} `, mono(summary.error.code, 'muted'), summary.error.paths === null ? null : ` Files outside the change: ${summary.error.paths.join(', ')}`);
}

function card(projectId: string, summary: FeatureSummary, data: FeaturesData): HTMLElement {
  const badge = badgeOf(summary);
  const turn = badge.tone === 'turn';
  const actions = cardActions(summary);
  const open = flagOf(`skip:${summary.id}:open`);
  const title = summary.title ?? summary.id;
  return el(
    'section',
    { class: `card feature-card${turn ? ' feature-turn' : ''}${summary.valid ? '' : ' feature-invalid'}`, 'aria-label': `Feature ${summary.id}`, 'data-feature': summary.id },
    el(
      'div',
      { class: 'card-head' },
      el('span', { class: `badge badge-${badge.tone} mono` }, badge.tone === 'live' ? el('span', { class: 'pulse', 'aria-hidden': 'true' }) : null, badge.text),
      el('h2', { class: 'turn-title' }, title),
      mono(`changes/${summary.id}`, 'muted feature-path'),
      el('span', { class: 'feature-where mono muted' }, summary.waits.text),
    ),
    problemLine(summary),
    summary.valid ? stageStripEl(summary) : null,
    summary.valid ? factsEl(summary, data) : null,
    actions.length === 0 ? null : el('div', { class: 'feature-buttons' }, ...actions.map((action) => actionNode(projectId, summary, action))),
    open ? skipForm(summary.id) : null,
  );
}

function newForm(): { readonly form: HTMLFormElement; readonly submit: HTMLButtonElement } {
  const title = textField('new:title', 'input', { 'aria-label': 'Title of the new feature', placeholder: 'Notifications for new reviews', required: 'required' });
  const id = textField('new:id', 'input', { 'aria-label': 'Id of the new feature', placeholder: 'made from the title', class: 'mono' });
  const submit = featureButton({ label: 'Create feature', busy: 'create', primary: true }, () => undefined);
  submit.type = 'submit';
  const form = el(
    'form',
    { class: 'feature-new-form' },
    el('label', { class: 'feature-field' }, el('span', { class: 'field-label' }, 'Title'), title),
    el('label', { class: 'feature-field' }, el('span', { class: 'field-label' }, 'Id (optional)'), id),
    submit,
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void createFeature(draftOf('new:id'), draftOf('new:title')).then((made) => {
      if (made) {
        setDraft('new:title', '');
        setDraft('new:id', '');
        title.value = '';
        id.value = '';
      }
    });
  });
  return { form, submit };
}

function unsupported(message: string): HTMLElement {
  return el('div', { class: 'panel feature-unsupported', role: 'status' }, el('h2', {}, 'This tinysdd cannot run the document loop yet'), el('p', {}, message), el('p', { class: 'muted' }, 'The Features view needs a tinysdd with the change commands. Everything else in this project works as before.'));
}

function body(projectId: string): Node[] {
  const { data, error } = features.list;
  if (error !== null) {
    return [error.code === UNSUPPORTED ? unsupported(error.message) : el('p', { class: 'file-error' }, `${error.message} `, mono(error.code, 'muted'))];
  }
  if (data === null) {
    return [el('p', { class: 'muted' }, 'Loading features…')];
  }
  const problem = data.settings.problem;
  const cards = data.features.map((summary) => card(projectId, summary, data));
  return [
    problem === null ? null : el('p', { class: 'feature-problem' }, `A run cannot start yet: ${problem.message} `, mono(problem.code, 'muted')),
    ...(cards.length === 0 ? [el('p', { class: 'quiet' }, 'No feature yet. Make the first one above.')] : cards),
  ].filter((node) => node !== null);
}

/** The Features view of a project: a card for every feature (the document loop of #257) and a small form to start one. */
export function createFeaturesView(): FeaturesView {
  const notice = new Region(el('div', { class: 'feature-notices' }));
  const cards = new Region(el('div', { class: 'feature-list' }));
  const { form, submit } = newForm();
  const fresh = el('section', { class: 'card feature-card feature-new', 'aria-label': 'New feature', 'data-slot': 'new-idea' }, el('h2', { class: 'section-label mono' }, 'NEW FEATURE'), form, el('p', { class: 'muted help' }, 'Give it a title. The writer asks nothing yet: you describe the idea when you start the brief.'));
  const root = el('div', { class: 'view view-features', hidden: '' }, el('div', { class: 'view-head' }, el('h1', { class: 'view-title' }, 'Features'), el('span', { class: 'muted' }, 'From an idea to accepted code. Each stage ends with your approval.')), notice.root, fresh, cards.root);
  return {
    root,
    update(state) {
      const { route } = state;
      if (route.name !== 'project' || route.view !== 'features') {
        return;
      }
      const blocked = features.list.error?.code === UNSUPPORTED;
      fresh.hidden = blocked;
      submit.disabled = features.busy.has('create');
      notice.set(features.version, () => [noticeNode()].filter((node) => node !== null));
      cards.set([features.version, route.projectId], () => body(route.projectId));
    },
  };
}
