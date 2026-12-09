// Provider, model and profile controls of one worker: Pi's lists when they could be read, typed names when not.
import type { PiModelsData } from '../../../src/api/contract.js';
import type { ProfileChoice } from '../../../src/api/settings-contract.js';
import { el } from '../dom.js';
import { fieldBox, HINT_CLASS, selectOf, withCurrent, type Box } from './settings-fields.js';
import { SOURCE_SENTENCE } from './setup-picker.js';
import type { WorkerType } from '../workers-model.js';

export interface Picker {
  readonly box: Box;
  readonly get: () => string;
  readonly set: (value: string) => void;
  readonly focus: () => void;
}

function typed(id: string, label: string, onEdit: () => void): Picker {
  const input = el('input', { id, type: 'text', autocomplete: 'off', spellcheck: 'false' });
  input.addEventListener('input', onEdit);
  return { box: fieldBox({ id, label, control: input }), get: () => input.value, set: (value) => { input.value = value; }, focus: () => { input.focus(); } };
}

function choose(label: string): HTMLOptionElement {
  return el('option', { value: '' }, label);
}

function modelsOf(pi: PiModelsData, provider: string): readonly string[] {
  return pi.providers.find((item) => item.id === provider)?.models ?? [];
}

export interface PairOptions {
  readonly idPrefix: string;
  readonly pi: PiModelsData | null;
  readonly onEdit: () => void;
}

export interface Pair {
  readonly provider: Picker;
  readonly model: Picker;
  /** The line under the pair that says where the names come from, when Pi's list is not used. */
  readonly note: HTMLElement | null;
}

function listed(options: PairOptions, pi: PiModelsData): Pair {
  const providerId = `${options.idPrefix}-provider`;
  const modelId = `${options.idPrefix}-model`;
  const providerSelect = selectOf(providerId, [choose('Choose a provider'), ...pi.providers.map((item) => el('option', { value: item.id }, item.id))], '');
  const modelSelect = selectOf(modelId, [choose('Choose a model')], '');
  const fill = (keep: string): void => {
    const names = modelsOf(pi, providerSelect.value).map((name) => el('option', { value: name }, name));
    modelSelect.replaceChildren(...withCurrent([choose('Choose a model'), ...names], keep));
    modelSelect.value = keep;
  };
  providerSelect.addEventListener('change', () => {
    fill(modelsOf(pi, providerSelect.value).includes(modelSelect.value) ? modelSelect.value : '');
    options.onEdit();
  });
  modelSelect.addEventListener('change', options.onEdit);
  const provider: Picker = {
    box: fieldBox({ id: providerId, label: 'Provider', control: providerSelect }),
    get: () => providerSelect.value,
    set(value) {
      providerSelect.replaceChildren(...withCurrent([choose('Choose a provider'), ...pi.providers.map((item) => el('option', { value: item.id }, item.id))], value));
      providerSelect.value = value;
    },
    focus: () => { providerSelect.focus(); },
  };
  const model: Picker = { box: fieldBox({ id: modelId, label: 'Model', control: modelSelect }), get: () => modelSelect.value, set: fill, focus: () => { modelSelect.focus(); } };
  return { provider, model, note: null };
}

/** Provider and model of a worker. Setting the provider first and then the model fills the model list for it. */
export function createPair(options: PairOptions): Pair {
  const { pi } = options;
  if (pi === null || pi.providers.length === 0) {
    const note = el('p', { class: HINT_CLASS }, `The list of Pi models could not be read, so type the names. ${SOURCE_SENTENCE}`);
    return { provider: typed(`${options.idPrefix}-provider`, 'Provider', options.onEdit), model: typed(`${options.idPrefix}-model`, 'Model', options.onEdit), note };
  }
  return listed(options, pi);
}

/** The profiles that fit a model, when there are several; empty options hide the control. */
export interface ProfilePicker extends Picker {
  readonly show: (choices: readonly ProfileChoice[]) => void;
}

export function createProfilePicker(id: string, onEdit: () => void): ProfilePicker {
  const select = el('select', { id });
  const box = fieldBox({ id, label: 'Profile', control: select });
  box.node.hidden = true;
  select.addEventListener('change', onEdit);
  return {
    box,
    get: () => select.value,
    set(value) {
      select.value = value;
    },
    focus: () => { select.focus(); },
    show(choices) {
      const keep = select.value;
      select.replaceChildren(choose('Choose a profile'), ...choices.map((choice) => el('option', { value: choice.id }, `${choice.id} (${choice.state})`)));
      select.value = choices.some((choice) => choice.id === keep) ? keep : '';
      box.node.hidden = choices.length === 0;
    },
  };
}

const TYPES: readonly { readonly value: WorkerType; readonly label: string }[] = [{ value: 'pi', label: 'Pi' }, { value: 'opencode', label: 'OpenCode' }];

export interface TypePicker extends Picker {
  readonly typeNow: () => WorkerType;
}

/** The first choice of a worker: which agent runs it. */
export function createTypePicker(id: string, onEdit: () => void): TypePicker {
  const select = el('select', { id }, ...TYPES.map((type) => el('option', { value: type.value }, type.label)));
  select.addEventListener('change', onEdit);
  const typeNow = (): WorkerType => (select.value === 'opencode' ? 'opencode' : 'pi');
  return {
    box: fieldBox({ id, label: 'Type', control: select }),
    get: typeNow,
    typeNow,
    set(value) {
      select.value = value === 'opencode' ? 'opencode' : 'pi';
    },
    focus: () => { select.focus(); },
  };
}
