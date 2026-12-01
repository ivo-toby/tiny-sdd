import type { PiModelsData } from '../../../src/api/contract.js';
import { el } from '../dom.js';
import { filterModels } from '../setup-model.js';

export interface Picker {
  readonly root: HTMLElement;
  values(): { readonly provider: string; readonly model: string };
  /** Runs when the model changes, so the profile choice can follow. */
  onModel(listener: () => void): void;
  /** What is missing, or null when a provider and a model are chosen. */
  problem(): string | null;
}

const LIST_ROWS = '8';
const PROVIDER = 'worker-provider';
const MODEL = 'worker-model';
const HELP = 'muted help';
const PLAIN = { autocomplete: 'off', spellcheck: 'false' } as const;

function field(id: string, text: string, control: HTMLElement, help?: string): HTMLElement {
  return el('div', { class: 'setup-field' }, el('label', { for: id, class: 'field-label' }, text), control, help === undefined ? null : el('p', { id: `${id}-help`, class: HELP }, help));
}

export const SOURCE_SENTENCE = 'The provider and model names come from the models.json in Pi’s agent directory ($PI_CODING_AGENT_DIR on the machine the daemon runs on, else ~/.config/pi/agent).';

/** Provider and model typed by hand, for when Pi's list cannot be read. */
function freeText(): Picker {
  const provider = el('input', { id: PROVIDER, type: 'text', ...PLAIN, 'aria-describedby': `${PROVIDER}-help` });
  const model = el('input', { id: MODEL, type: 'text', ...PLAIN, 'aria-describedby': `${MODEL}-help` });
  const listeners: (() => void)[] = [];
  model.addEventListener('input', () => {
    listeners.forEach((listener) => {
      listener();
    });
  });
  const note = el('p', { class: HELP, role: 'status' }, `The list of Pi models could not be read, so type them. ${SOURCE_SENTENCE}`);
  return {
    root: el('div', { class: 'setup-fields' }, note, field(PROVIDER, 'Provider', provider, 'The provider name as Pi lists it.'), field(MODEL, 'Model', model, 'The full model id as Pi lists it.')),
    values: () => ({ provider: provider.value.trim(), model: model.value.trim() }),
    onModel: (listener) => listeners.push(listener),
    problem: () => (provider.value.trim() === '' || model.value.trim() === '' ? 'Give the worker a provider and a model.' : null),
  };
}

/** Provider select, then a filterable list of that provider's models. */
function fromList(pi: PiModelsData): Picker {
  const provider = el('select', { id: PROVIDER, 'aria-describedby': `${PROVIDER}-help` }, el('option', { value: '' }, 'Choose a provider…'), ...pi.providers.map((item) => el('option', { value: item.id }, `${item.id} (${String(item.models.length)})`)));
  const filter = el('input', { id: 'worker-model-filter', type: 'search', ...PLAIN, 'aria-controls': MODEL });
  const model = el('select', { id: MODEL, size: LIST_ROWS, 'aria-describedby': `${MODEL}-help` });
  const count = el('p', { id: `${MODEL}-help`, class: HELP, 'aria-live': 'polite' });
  const listeners: (() => void)[] = [];
  const modelsOf = (): readonly string[] => pi.providers.find((item) => item.id === provider.value)?.models ?? [];
  const fill = (): void => {
    const shown = filterModels(modelsOf(), filter.value);
    const keep = model.value;
    model.replaceChildren(...shown.map((id) => el('option', { value: id }, id)));
    model.value = shown.includes(keep) ? keep : '';
    count.textContent = provider.value === '' ? 'Choose a provider first.' : `${String(shown.length)} of ${String(modelsOf().length)} models`;
  };
  const changed = (): void => {
    listeners.forEach((listener) => {
      listener();
    });
  };
  provider.addEventListener('change', () => {
    filter.value = '';
    fill();
    changed();
  });
  filter.addEventListener('input', () => {
    fill();
    changed();
  });
  model.addEventListener('change', changed);
  fill();
  const source = el('p', { id: `${PROVIDER}-help`, class: HELP }, SOURCE_SENTENCE);
  return {
    root: el('div', { class: 'setup-fields' }, field(PROVIDER, 'Provider', provider), source, field('worker-model-filter', 'Filter models', filter), field(MODEL, 'Model', model), count),
    values: () => ({ provider: provider.value, model: model.value }),
    onModel: (listener) => listeners.push(listener),
    problem: () => (provider.value === '' || model.value === '' ? 'Choose a provider and a model from the list.' : null),
  };
}

export function createPicker(pi: PiModelsData | null): Picker {
  return pi === null ? freeText() : fromList(pi);
}
