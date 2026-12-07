// The form of one settings scope. It owns its inputs: what the operator typed lives in them, so a redraw of the page
// around the form never loses it. The view builds a new form only when saved data changed or the operator discards.
import type { ProjectSettingsData } from '../../../src/api/settings-contract.js';
import { el } from '../dom.js';
import { buildPatch, errorTarget, isDirty, type Draft, type Scope, type Section } from '../settings-model.js';
import { ERROR_CLASS, HINT_CLASS, domId, type Context, type FormInput } from './settings-fields.js';
import { modelPair, textField, thinkingField, type ModelSection } from './settings-pickers.js';
import { boolField, thresholdField } from './settings-toggles.js';

export type { FormInput } from './settings-fields.js';

export interface ScopeForm {
  readonly root: HTMLElement;
  draft(): Draft;
  dirty(): boolean;
  /** One line under the buttons: what a save did, or why it did not. */
  status(text: string, tone: 'ok' | 'bad'): void;
  /** Puts a refusal next to its field, or at the top of its card when no field is named. */
  refuse(code: string, message: string): void;
}

interface CardSpec {
  readonly scope: Scope;
  readonly id: string;
  readonly title: string;
  readonly sections: readonly Section[];
  readonly badge?: boolean;
}

const ROW_CLASS = 'sfield-row';
const CARD_CLASS = 'panel settings-card';
type CardErrors = Map<Section, HTMLElement>;

function restartBadgeNode(): HTMLElement {
  return el('span', { class: 'restart-badge mono' }, 'restart to apply');
}

function card(spec: CardSpec, errors: CardErrors, ...body: (Node | null)[]): HTMLElement {
  const problem = el('p', { class: ERROR_CLASS, hidden: '' });
  spec.sections.forEach((section) => errors.set(section, problem));
  const titleId = `${domId(spec.scope, spec.id)}-title`;
  const badge = spec.badge === true ? restartBadgeNode() : null;
  const head = el('div', { class: 'settings-card-head' }, el('span', { class: 'section-label mono', id: titleId }, spec.title), badge);
  return el('section', { class: CARD_CLASS, 'aria-labelledby': titleId }, head, problem, ...body.filter((node) => node !== null));
}

function workersNode(project: ProjectSettingsData | null): Node {
  const workers = project?.workers ?? [];
  const none = project?.available === false ? 'The project cannot be read now, so its worker is not shown.' : 'No worker is configured in this project.';
  const list = workers.length === 0 ? el('p', { class: 'muted' }, none) : el('ul', { class: 'worker-list mono' }, ...workers.map((worker) => el('li', {}, `${worker.name} · ${worker.provider} · ${worker.model}`)));
  const note = 'The worker belongs to the project’s TinySDD setup. Changing it needs the tinysdd CLI, not this page.';
  return el('div', { class: 'sfield' }, el('span', { class: 'sfield-label' }, 'Worker, writes the code'), list, el('p', { class: HINT_CLASS }, note));
}

function agentGroup(ctx: Context, section: ModelSection, text: { readonly title: string; readonly about: string }): Node {
  return el('fieldset', { class: 'settings-group' }, el('legend', {}, text.title), el('p', { class: HINT_CLASS }, text.about), el('div', { class: ROW_CLASS }, ...modelPair(ctx, section), thinkingField(ctx, section)));
}

function modelsCard(ctx: Context, errors: CardErrors): HTMLElement {
  const { scope, project } = ctx.input;
  return card(
    { scope, id: 'models', title: 'MODELS', sections: ['controller', 'reviewer', 'documentReviewer'] },
    errors,
    scope === 'project' ? workersNode(project) : null,
    agentGroup(ctx, 'controller', { title: 'Controller', about: 'The agent you talk to on the Conversations page.' }),
    agentGroup(ctx, 'reviewer', { title: 'Reviewer', about: 'Reviews every finished worker run.' }),
    agentGroup(ctx, 'documentReviewer', { title: 'Reviewer for specs and plans', about: 'Reviews briefs, designs and slice plans. It must not be the model that writes them (the controller).' }),
    el('p', { class: HINT_CLASS }, 'The lists come from Pi. Only names are read from it.'),
  );
}

function reviewCard(ctx: Context, errors: CardErrors): HTMLElement {
  const accept = 'Only after a clean review and a passing task verify on the same run. Anything else lands in your inbox.';
  return card(
    { scope: ctx.input.scope, id: 'review', title: 'REVIEW LOOP', sections: ['review'] },
    errors,
    boolField(ctx, 'review.enabled', 'Start after every worker run', null),
    thresholdField(ctx),
    el('div', { class: ROW_CLASS }, textField(ctx, 'review.maxRounds', { label: 'Most rounds', type: 'number' }), textField(ctx, 'review.operator', { label: 'Operator name on verdicts' })),
    textField(ctx, 'review.maxQuestions', { label: 'Most interview questions', type: 'number', hint: 'The interview that turns an idea into a brief ends by itself after this many questions. Default 8, at most 30.' }),
    boolField(ctx, 'review.autoAccept', 'Accept without me', accept),
  );
}

function daemonCard(ctx: Context, errors: CardErrors): HTMLElement {
  const roots = ctx.input.global.effectiveProjectRoots.join(', ');
  const names = { hint: 'Names only, separated by commas.' };
  return card(
    { scope: 'global', id: 'daemon', title: 'DAEMON', sections: ['daemon'], badge: true },
    errors,
    el('div', { class: ROW_CLASS }, textField(ctx, 'host'), textField(ctx, 'port', { type: 'number' })),
    textField(ctx, 'projectRoots', { rows: 2, hint: `One folder per line. When none is set, the folders in force are: ${roots}.` }),
    textField(ctx, 'controller.envPassthrough', names),
    textField(ctx, 'reviewer.envPassthrough', names),
    textField(ctx, 'documentReviewer.envPassthrough', names),
    el('p', { class: HINT_CLASS }, 'The access key and the values of these variables never show here.'),
  );
}

interface Actions {
  readonly node: HTMLElement;
  readonly save: HTMLButtonElement;
  readonly discard: HTMLButtonElement;
  readonly status: HTMLElement;
}

function actions(): Actions {
  const save = el('button', { type: 'submit', class: 'button primary', disabled: '' }, 'Save');
  const discard = el('button', { type: 'button', class: 'button' }, 'Discard');
  const status = el('p', { class: 'settings-status mono', role: 'status', 'aria-live': 'polite' });
  return { node: el('div', { class: 'settings-actions' }, save, discard, status), save, discard, status };
}

function showStatus(status: HTMLElement, text: string, tone: 'ok' | 'bad'): void {
  status.replaceChildren(text);
  status.setAttribute('data-tone', tone);
}

/** Builds the form of one scope. */
export function createScopeForm(input: FormInput): ScopeForm {
  const { scope } = input;
  const errors: CardErrors = new Map();
  const buttons = actions();
  const ctx: Context = { input, controls: new Map(), boxes: new Map(), edited: () => undefined };
  const draft = (): Draft => Object.fromEntries([...ctx.controls].map(([id, control]) => [id, control.get()]));
  const dirty = (): boolean => isDirty(scope, input.saved, draft());
  const clearErrors = (): void => {
    ctx.boxes.forEach((made) => {
      made.showError(null);
    });
    errors.forEach((problem) => {
      problem.toggleAttribute('hidden', true);
    });
  };
  const edited = (): void => {
    clearErrors();
    buttons.save.disabled = !dirty();
    buttons.status.replaceChildren();
    input.onEdit(dirty());
  };
  const live: Context = { ...ctx, edited };
  const cards = [modelsCard(live, errors), reviewCard(live, errors), ...(scope === 'global' ? [daemonCard(live, errors)] : [])];
  const label = scope === 'global' ? 'Settings for all projects' : 'Settings for this project';
  const root = el('form', { class: 'settings-form', novalidate: '', 'aria-label': label }, ...cards, buttons.node);
  root.addEventListener('submit', (event) => {
    event.preventDefault();
    const patch = buildPatch(scope, input.saved, draft());
    if (patch.changed.length > 0) {
      buttons.save.disabled = true;
      void input.onSave(patch).finally(() => {
        buttons.save.disabled = !dirty();
      });
    }
  });
  buttons.discard.addEventListener('click', input.onDiscard);
  buttons.save.disabled = !dirty();
  return {
    root,
    draft,
    dirty,
    status: (text, tone) => {
      showStatus(buttons.status, text, tone);
    },
    refuse: (code, message) => {
      refuse(live, errors, buttons.status, { code, message });
    },
  };
}

function refuse(ctx: Context, errors: CardErrors, status: HTMLElement, refusal: { readonly code: string; readonly message: string }): void {
  const target = errorTarget(refusal.code, refusal.message);
  const field = target.field === null ? undefined : ctx.boxes.get(target.field);
  if (field !== undefined && target.field !== null) {
    field.showError(refusal.message);
    ctx.controls.get(target.field)?.focus();
    return;
  }
  const problem = target.section === null ? undefined : errors.get(target.section);
  if (problem === undefined) {
    showStatus(status, `Not saved. ${refusal.message}`, 'bad');
    return;
  }
  problem.toggleAttribute('hidden', false);
  problem.replaceChildren(refusal.message);
}
