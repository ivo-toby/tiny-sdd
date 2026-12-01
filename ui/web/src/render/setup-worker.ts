import type { SetupOptionsData } from '../../../src/api/contract.js';
import type { InitWorkerChoice } from '../api.js';
import { el } from '../dom.js';
import { defaultProvider, profileLabel } from '../setup-model.js';

export interface WorkerForm {
  readonly root: HTMLElement;
  /** `null` to initialise without a worker; a string is what is missing. */
  choice(): InitWorkerChoice | null | string;
}

const DEFAULT_WORKER_NAME = 'worker';

function labelled(id: string, text: string, input: HTMLElement, help?: string): HTMLElement {
  return el('div', { class: 'setup-field' }, el('label', { for: id, class: 'field-label' }, text), input, help === undefined ? null : el('p', { id: `${id}-help`, class: 'muted help' }, help));
}

function emptyForm(options: SetupOptionsData | null): WorkerForm {
  const reason = options === null ? 'The model profiles could not be read.' : 'TinySDD lists no model profile that names a model route.';
  return { root: el('p', { class: 'muted' }, `${reason} The project is initialised without a worker; you can configure one later.`), choice: () => null };
}

type Profile = SetupOptionsData['profiles'][number];

interface Fields {
  readonly root: HTMLElement;
  readonly selected: () => Profile | undefined;
  readonly name: HTMLInputElement;
  readonly provider: HTMLInputElement;
}

/** Profile select, worker name and provider; the provider follows the profile until the operator edits it. */
function createFields(profiles: readonly Profile[]): Fields {
  const profile = el('select', { id: 'worker-profile' }, ...profiles.map((item) => el('option', { value: item.id }, profileLabel(item))));
  const route = el('p', { class: 'muted help' });
  const name = el('input', { id: 'worker-name', type: 'text', value: DEFAULT_WORKER_NAME, autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'worker-name-help' });
  const provider = el('input', { id: 'worker-provider', type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'worker-provider-help' });
  const edited = { provider: false };
  const selected = (): Profile | undefined => profiles.find((item) => item.id === profile.value);
  const showRoute = (): void => {
    const routeText = selected()?.route ?? '';
    route.textContent = `Model: ${routeText}`;
    if (!edited.provider) {
      provider.value = defaultProvider(routeText);
    }
  };
  provider.addEventListener('input', () => {
    edited.provider = true;
  });
  profile.addEventListener('change', showRoute);
  showRoute();
  const root = el(
    'div',
    { class: 'setup-fields' },
    labelled('worker-profile', 'Model profile', profile),
    route,
    labelled('worker-name', 'Worker name', name, 'Lowercase letters, digits, - and _.'),
    labelled('worker-provider', 'Provider', provider, 'The provider id of the worker, usually the first part of the model route.'),
  );
  return { root, selected, name, provider };
}

/** The worker choice for `init`: a profile from `tinysdd models`, a worker name, and the provider id. */
export function createWorkerForm(options: SetupOptionsData | null): WorkerForm {
  const profiles = options?.profiles ?? [];
  if (profiles.length === 0) {
    return emptyForm(options);
  }
  const use = el('input', { id: 'use-worker', type: 'checkbox', checked: '' });
  const fields = createFields(profiles);
  use.addEventListener('change', () => {
    fields.root.hidden = !use.checked;
  });
  const root = el('fieldset', { class: 'setup-worker' }, el('legend', {}, 'Worker'), el('label', { class: 'check', for: 'use-worker' }, use, ' Set up a worker now'), fields.root);
  return {
    root,
    choice() {
      const item = fields.selected();
      if (!use.checked || item === undefined) {
        return null;
      }
      const values = { name: fields.name.value.trim(), provider: fields.provider.value.trim() };
      if (values.name === '' || values.provider === '') {
        return 'Give the worker a name and a provider, or untick "Set up a worker now".';
      }
      return { ...values, model: item.route, profile: item.id };
    },
  };
}
