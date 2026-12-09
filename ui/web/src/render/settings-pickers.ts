// Text, provider and model, and thinking: the fields that hold a name.
import { el } from '../dom.js';
import { THINKING_LEVELS, defaultFor, type FieldDef } from '../settings-model.js';
import { HINT_CLASS, aField, defaultText, domId, emptyOption, fieldBox, originOf, register, restartBadge, selectOf, startOf, withCurrent, type Box, type Context, type Control, type Origin } from './settings-fields.js';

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
  const origin = originOf(field, ctx.input);
  const show = (): void => {
    origin.refresh(typed.value.trim() === '');
  };
  typed.addEventListener('input', () => {
    show();
    ctx.edited();
  });
  origin.reset.addEventListener('click', () => {
    typed.value = '';
    show();
    ctx.edited();
  });
  show();
  const hint = options.hint === undefined ? null : el('p', { class: HINT_CLASS }, options.hint);
  const made = fieldBox({ id: typed.id, label: options.label ?? field.label, control: typed, extras: [origin.badge, restartBadge(field, ctx.input)], hints: [hint, ...origin.hints] });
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

/** True when Pi's model lists could be read, so the model fields are lists and not typed names. */
export function hasModelLists(ctx: Context): boolean {
  return ctx.input.pi !== null && ctx.input.pi.providers.length > 0;
}

export function selectControl(select: HTMLSelectElement, after: () => void): Control {
  return {
    get: () => select.value,
    set(value: string) {
      Object.assign(select, { value });
      after();
    },
    focus: () => {
      select.focus();
    },
  };
}

/** Provider and model of one agent: Pi's lists when they could be read, typed names when not. The group says where the lists come from. */
export function modelPair(ctx: Context, section: ModelSection): Node[] {
  const { pi } = ctx.input;
  if (pi === null || !hasModelLists(ctx)) {
    return [textField(ctx, `${section}.provider`, { label: 'Provider' }), textField(ctx, `${section}.model`, { label: 'Model' })];
  }
  const [providerField, modelField] = [aField(`${section}.provider`), aField(`${section}.model`)];
  const providerOptions = [emptyOption(providerField, ctx.input), ...pi.providers.map((item) => el('option', { value: item.id }, item.id))];
  const provider = selectOf(domId(ctx.input.scope, providerField.id), providerOptions, startOf(ctx, providerField.id));
  const model = selectOf(domId(ctx.input.scope, modelField.id), [], '');
  const origins = { provider: originOf(providerField, ctx.input), model: originOf(modelField, ctx.input) };
  const sync = (): void => {
    origins.provider.refresh(provider.value === '');
    origins.model.refresh(model.value === '');
  };
  const fillModels = (keep: string): void => {
    const names = modelsOf(ctx, section, provider.value).map((name) => el('option', { value: name }, name));
    model.replaceChildren(...withCurrent([emptyOption(modelField, ctx.input), ...names], keep));
    model.value = keep;
    sync();
  };
  fillModels(startOf(ctx, modelField.id));
  const providerChanged = (): void => {
    fillModels(modelsOf(ctx, section, provider.value).includes(model.value) ? model.value : '');
    ctx.edited();
  };
  provider.addEventListener('change', providerChanged);
  model.addEventListener('change', () => {
    sync();
    ctx.edited();
  });
  origins.provider.reset.addEventListener('click', () => {
    provider.value = '';
    providerChanged();
  });
  origins.model.reset.addEventListener('click', () => {
    fillModels('');
    ctx.edited();
  });
  const providerControl = selectControl(provider, () => {
    fillModels(model.value);
  });
  const modelSet = { ...selectControl(model, sync), set: fillModels };
  const boxOf = (select: HTMLSelectElement, label: string, origin: Origin): Box => fieldBox({ id: select.id, label, control: select, extras: [origin.badge], hints: origin.hints });
  return [
    register(ctx, providerField.id, providerControl, boxOf(provider, 'Provider', origins.provider)),
    register(ctx, modelField.id, modelSet, boxOf(model, 'Model', origins.model)),
  ];
}

export function thinkingField(ctx: Context, section: ModelSection): Node {
  const field = aField(`${section}.thinking`);
  const options = [emptyOption(field, ctx.input), ...THINKING_LEVELS.map((level) => el('option', { value: level }, level))];
  const select = selectOf(domId(ctx.input.scope, field.id), options, startOf(ctx, field.id));
  const origin = originOf(field, ctx.input);
  const sync = (): void => {
    origin.refresh(select.value === '');
  };
  select.addEventListener('change', () => {
    sync();
    ctx.edited();
  });
  origin.reset.addEventListener('click', () => {
    select.value = '';
    sync();
    ctx.edited();
  });
  sync();
  const control = selectControl(select, sync);
  return register(ctx, field.id, control, fieldBox({ id: select.id, label: 'Thinking', control: select, extras: [origin.badge], hints: origin.hints }));
}
