// The form of one settings scope. It owns its inputs: what the operator typed lives in them, so a redraw of the page
// around the form never loses it. The view builds a new form only when saved data changed or the operator discards.
import { el } from '../dom.js';
import { buildPatch, errorTarget, isDirty, type Draft, type Scope, type Section } from '../settings-model.js';
import { ERROR_CLASS, HINT_CLASS, domId, groupHead, type Context, type FormInput } from './settings-fields.js';
import { agentChoice } from './settings-agent.js';
import { hasModelLists, modelPair, textField, thinkingField, type ModelSection } from './settings-pickers.js';
import { SOURCE_SENTENCE } from './setup-picker.js';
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
  readonly about: string;
  readonly sections: readonly Section[];
  readonly restart?: boolean;
}

const GROUP_CLASS = 'settings-group';
const ROW_CLASS = 'sfield-row';
const CARD_CLASS = 'panel settings-card';
type CardErrors = Map<Section, HTMLElement>;

/** One group of the form: a title, one line on what it is for, a place for a refusal, then the fields. */
function card(spec: CardSpec, errors: CardErrors, ...body: (Node | null)[]): HTMLElement {
  const problem = el('p', { class: ERROR_CLASS, hidden: '' });
  spec.sections.forEach((section) => errors.set(section, problem));
  const titleId = `${domId(spec.scope, spec.id)}-title`;
  const head = groupHead({ id: titleId, title: spec.title, about: spec.about, restart: spec.restart === true });
  return el('section', { class: CARD_CLASS, id: domId(spec.scope, spec.id), 'aria-labelledby': titleId }, head, problem, ...body.filter((node) => node !== null));
}

/** The environment variable names of one role: rarely touched, so behind a disclosure. Global only; a project cannot change them. */
function advanced(ctx: Context, section: ModelSection): Node | null {
  if (ctx.input.scope !== 'global') {
    return null;
  }
  const names = { hint: 'Names only, separated by commas. The values never show here.' };
  return el('details', { class: 'feature-disclosure settings-advanced' }, el('summary', {}, 'Advanced'), textField(ctx, `${section}.envPassthrough`, names));
}

const CLAUDE_MODEL_HINT = 'A Claude model name or alias, for example opus, sonnet or claude-opus-4-5.';

/** The model fields of one role: Pi has a provider and a model; Claude has a model only, typed, because Pi's lists do not apply. */
function modelRow(ctx: Context, section: ModelSection, agent: string): Node[] {
  const model = agent === 'claude' ? [textField(ctx, `${section}.model`, { label: 'Model', hint: CLAUDE_MODEL_HINT })] : modelPair(ctx, section);
  return [...model, thinkingField(ctx, section)];
}

function agentGroup(ctx: Context, section: ModelSection, text: { readonly title: string; readonly about: string }): Node {
  const row = el('div', { class: ROW_CLASS });
  const ids = [`${section}.provider`, `${section}.model`, `${section}.thinking`];
  let shown: string | undefined;
  const choice = agentChoice(ctx, section, () => {
    redraw();
  });
  function redraw(): void {
    const agent = choice.current();
    if (agent === shown) {
      return;
    }
    // The fields are built again for the other agent, and keep what was typed: a model name that fits both stays.
    const kept = ids.map((id) => ctx.controls.get(id)?.get());
    shown = agent;
    row.replaceChildren(...modelRow(ctx, section, agent));
    row.querySelectorAll('input, select, textarea').forEach((control) => {
      control.setAttribute('form', `settings-form-${ctx.input.scope}`);
    });
    ids.forEach((id, position) => {
      const value = kept[position];
      if (value !== undefined) {
        ctx.controls.get(id)?.set(value);
      }
    });
  }
  redraw();
  return el('fieldset', { class: GROUP_CLASS }, el('legend', {}, text.title), el('p', { class: HINT_CLASS }, text.about), choice.node, row, advanced(ctx, section));
}

function modelSource(ctx: Context): string {
  return hasModelLists(ctx) ? 'The lists come from Pi. Only names are read from it.' : `The list of Pi models could not be read, so type the names. ${SOURCE_SENTENCE}`;
}

function rolesCard(ctx: Context, errors: CardErrors): HTMLElement {
  const { scope } = ctx.input;
  const about = scope === 'global' ? 'The model that writes, and the two that check its work.' : 'The models this project uses. A field left on its default follows the setting for all projects.';
  return card(
    { scope, id: 'roles', title: 'Who writes and who checks', about, sections: ['controller', 'reviewer', 'documentReviewer'] },
    errors,
    agentGroup(ctx, 'controller', { title: 'Controller', about: 'Writes briefs, designs and plans, and is the agent you talk to on the Conversations page.' }),
    agentGroup(ctx, 'reviewer', { title: 'Reviewer', about: 'Checks every finished worker run.' }),
    agentGroup(ctx, 'documentReviewer', { title: 'Reviewer for specs and plans', about: 'Checks briefs, designs and slice plans. It must not be the model that writes them (the controller).' }),
    el('p', { class: HINT_CLASS }, modelSource(ctx)),
  );
}

function reviewGroup(ctx: Context): Node {
  const accept = 'Only after a clean review and a passing task verify on the same run. Anything else lands in your inbox.';
  return el(
    'fieldset',
    { class: 'settings-group' },
    el('legend', {}, 'Review'),
    boolField(ctx, 'review.enabled', 'Start after every worker run', null),
    thresholdField(ctx),
    el('div', { class: ROW_CLASS }, textField(ctx, 'review.maxRounds', { label: 'Most rounds', type: 'number' }), textField(ctx, 'review.operator', { label: 'Operator name on verdicts' })),
    boolField(ctx, 'review.autoAccept', 'Accept without me', accept),
  );
}

function interviewGroup(ctx: Context): Node {
  const hint = 'The interview that turns an idea into a brief ends by itself after this many questions. Default 8, at most 30.';
  return el('fieldset', { class: GROUP_CLASS }, el('legend', {}, 'Interview'), textField(ctx, 'review.maxQuestions', { label: 'Most interview questions', type: 'number', hint }));
}

function rulesCard(ctx: Context, errors: CardErrors): HTMLElement {
  const about = ctx.input.scope === 'global' ? 'How reviews and interviews run.' : 'How reviews and interviews run in this project.';
  return card({ scope: ctx.input.scope, id: 'rules', title: 'Rules', about, sections: ['review'] }, errors, reviewGroup(ctx), interviewGroup(ctx));
}

function daemonCard(ctx: Context, errors: CardErrors): HTMLElement {
  const roots = ctx.input.global.effectiveProjectRoots.join(', ');
  return card(
    { scope: 'global', id: 'daemon', title: 'This daemon', about: 'Where the page listens and which folders may hold projects. Rarely changed.', sections: ['daemon'], restart: true },
    errors,
    el('div', { class: ROW_CLASS }, textField(ctx, 'host'), textField(ctx, 'port', { type: 'number' })),
    textField(ctx, 'projectRoots', { rows: 2, hint: `One folder per line. When none is set, the folders in force are: ${roots}.` }),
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

/**
 * The groups of the scope in order, the live group (MCP) between them, and the one Save bar at the end. The bar is the form;
 * every field names it, so Enter in a field saves, and nothing of the live group is part of it.
 */
function bodyOf(ctx: Context, errors: CardErrors, bar: HTMLFormElement): HTMLElement {
  const { scope } = ctx.input;
  const groups = [rolesCard(ctx, errors), rulesCard(ctx, errors), scope === 'global' ? daemonCard(ctx, errors) : null];
  groups.forEach((group) => {
    group?.querySelectorAll('input, select, textarea').forEach((control) => {
      control.setAttribute('form', bar.id);
    });
  });
  const [roles, rules, daemon] = groups;
  return el('div', { class: 'settings-body' }, roles, ctx.input.liveGroup ?? null, rules, daemon, bar);
}

function saveBar(scope: Scope, buttons: HTMLElement): HTMLFormElement {
  const label = scope === 'global' ? 'Save settings for all projects' : 'Save settings for this project';
  return el('form', { id: `settings-form-${scope}`, class: 'settings-savebar', novalidate: '', 'aria-label': label }, buttons);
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
  const root = saveBar(scope, buttons.node);
  const body = bodyOf(live, errors, root);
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
    root: body,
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
    field.node.closest('details')?.setAttribute('open', '');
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
