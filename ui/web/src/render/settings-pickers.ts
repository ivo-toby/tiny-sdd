// Text, provider and model, and thinking: the fields that hold a name.
import { el } from '../dom.js';
import { THINKING_LEVELS, defaultFor, type FieldDef } from '../settings-model.js';
import { SOURCE_SENTENCE } from './setup-picker.js';
import { HINT_CLASS, aField, defaultText, domId, emptyOption, fieldBox, followsLine, register, restartBadge, selectOf, startOf, withCurrent, type Context } from './settings-fields.js';

export type ModelSection = 'controller' | 'reviewer' | 'documentReviewer';

export interface TextOptions {
  readonly label?: string;
  readonly type?: 'text' | 'number';
  readonly rows?: number;
  readonly hint?: string;
}

function typedInput(field: FieldDef, ctx: Context, options: TextOptions): HTMLInputElement | HTMLTextAreaElement {
  const fallback = defaultText(field, ctx.input);
  const attrs = { id: domId(ctx.input.scope, field.id), autocomplete: 'off', spellcheck: 'false', ...(fallback === null ? {} : { placeholder: fallback }) };
  return options.rows === undefined ? el('input', { ...attrs, type: options.type ?? 'text' }) : el('textarea', { ...attrs, rows: String(options.rows) });
}

/** Typed text. An empty project field follows the default, which is also its placeholder. */
export function textField(ctx: Context, id: string, options: TextOptions = {}): Node {
  const field = aField(id);
  const typed = typedInput(field, ctx, options);
  typed.value = startOf(ctx, id);
  const follows = ctx.input.scope === 'project' ? el('p', { class: HINT_CLASS }) : null;
  const show = (): void => {
    if (follows !== null) {
      follows.textContent = followsLine(field, ctx.input, typed.value.trim() === '');
    }
  };
  typed.addEventListener('input', () => {
    show();
    ctx.edited();
  });
  show();
  const hint = options.hint === undefined ? null : el('p', { class: HINT_CLASS }, options.hint);
  const made = fieldBox({ id: typed.id, label: options.label ?? field.label, control: typed, extras: [restartBadge(field, ctx.input)], hints: [hint, follows] });
  const control = {
    get: () => typed.value,
    set(value: string) {
      typed.value = value;
      show();
    },
    focus: () => {
      typed.focus();
    },
  };
  return register(ctx, id, control, made);
}

function modelsOf(ctx: Context, section: ModelSection, provider: string): readonly string[] {
  const chosen = provider === '' ? defaultFor(`${section}.provider`, ctx.input.global) : provider;
  return ctx.input.pi?.providers.find((item) => item.id === chosen)?.models ?? [];
}

/** Provider and model of one agent: Pi's lists when they could be read, typed names when not. */
export function modelPair(ctx: Context, section: ModelSection): Node[] {
  const { pi } = ctx.input;
  if (pi === null || pi.providers.length === 0) {
    const note = el('p', { class: HINT_CLASS }, `The list of Pi models could not be read, so type the names. ${SOURCE_SENTENCE}`);
    return [textField(ctx, `${section}.provider`, { label: 'Provider' }), textField(ctx, `${section}.model`, { label: 'Model' }), note];
  }
  const [providerField, modelField] = [aField(`${section}.provider`), aField(`${section}.model`)];
  const providerOptions = [emptyOption(providerField, ctx.input), ...pi.providers.map((item) => el('option', { value: item.id }, item.id))];
  const provider = selectOf(domId(ctx.input.scope, providerField.id), providerOptions, startOf(ctx, providerField.id));
  const model = selectOf(domId(ctx.input.scope, modelField.id), [], '');
  const fillModels = (keep: string): void => {
    const names = modelsOf(ctx, section, provider.value).map((name) => el('option', { value: name }, name));
    model.replaceChildren(...withCurrent([emptyOption(modelField, ctx.input), ...names], keep));
    model.value = keep;
  };
  fillModels(startOf(ctx, modelField.id));
  provider.addEventListener('change', () => {
    fillModels(modelsOf(ctx, section, provider.value).includes(model.value) ? model.value : '');
    ctx.edited();
  });
  model.addEventListener('change', ctx.edited);
  const providerControl = {
    get: () => provider.value,
    set(value: string) {
      provider.value = value;
      fillModels(model.value);
    },
    focus: () => {
      provider.focus();
    },
  };
  const modelControl = { get: () => model.value, set: fillModels, focus: () => { model.focus(); } };
  return [
    register(ctx, providerField.id, providerControl, fieldBox({ id: provider.id, label: 'Provider', control: provider })),
    register(ctx, modelField.id, modelControl, fieldBox({ id: model.id, label: 'Model', control: model })),
  ];
}

export function thinkingField(ctx: Context, section: ModelSection): Node {
  const field = aField(`${section}.thinking`);
  const options = [emptyOption(field, ctx.input), ...THINKING_LEVELS.map((level) => el('option', { value: level }, level))];
  const select = selectOf(domId(ctx.input.scope, field.id), options, startOf(ctx, field.id));
  select.addEventListener('change', ctx.edited);
  const control = {
    get: () => select.value,
    set(value: string) {
      select.value = value;
    },
    focus: () => {
      select.focus();
    },
  };
  return register(ctx, field.id, control, fieldBox({ id: select.id, label: 'Thinking', control: select }));
}
