import type { PiModelsData, SetupOptionsData, SetupProfile } from '../../../src/api/contract.js';
import type { InitWorkerChoice } from '../api.js';
import { commandBlock, el } from '../dom.js';
import { newProfileCommand, profileLabel, profilesForModel } from '../setup-model.js';
import { createPicker } from './setup-picker.js';

export interface WorkerForm {
  readonly root: HTMLElement;
  /** `null` to initialise without a worker; a string is what is missing. */
  choice(): InitWorkerChoice | null | string;
}

const DEFAULT_WORKER_NAME = 'worker';
const PICK = 'Choose a profile.';
const HELP_CLASS = 'muted help';
const OPENCODE_NOTE = 'Initialising can only set up a Pi worker. To use an OpenCode worker, initialise the project without one, then add the worker under Settings, in the Workers card.';

/** The profiles whose route is the chosen model: none (say so), one (used), or several (the operator picks). */
class ProfileChooser {
  readonly root = el('div', { class: 'setup-field', 'aria-live': 'polite' });
  private matches: SetupProfile[] = [];
  private select: HTMLSelectElement | undefined;

  constructor(private readonly profiles: readonly SetupProfile[] | null) {}

  update(model: string): void {
    this.select = undefined;
    this.matches = this.profiles === null ? [] : profilesForModel(this.profiles, model);
    this.root.replaceChildren(...this.nodes(model));
  }

  private nodes(model: string): Node[] {
    if (model === '') {
      return [];
    }
    if (this.profiles === null) {
      return [el('p', { class: HELP_CLASS }, 'The model profiles could not be read, so the worker is set up without a profile.')];
    }
    if (this.matches.length === 0) {
      return [
        el('p', {}, 'No model profile names this model. The worker is set up without a profile. To make one for it, run:'),
        commandBlock(newProfileCommand(model), 'create a profile for this model'),
      ];
    }
    const [only] = this.matches;
    if (this.matches.length === 1 && only !== undefined) {
      return [el('p', {}, 'Model profile: ', el('span', { class: 'mono' }, profileLabel(only)))];
    }
    return this.severalNodes();
  }

  private severalNodes(): Node[] {
    const select = el('select', { id: 'worker-profile' }, el('option', { value: '' }, 'Choose…'), ...this.matches.map((item) => el('option', { value: item.id }, profileLabel(item))));
    this.select = select;
    return [el('label', { for: 'worker-profile', class: 'field-label' }, 'Model profile (several match this model)'), select];
  }

  /** The profile id to use, undefined for none, or the sentence that says one must be chosen. */
  profile(): string | undefined | { readonly missing: string } {
    if (this.select !== undefined) {
      return this.select.value === '' ? { missing: PICK } : this.select.value;
    }
    return this.matches.length === 1 ? this.matches[0]?.id : undefined;
  }
}

function nameField(): { readonly node: HTMLElement; readonly input: HTMLInputElement } {
  const input = el('input', { id: 'worker-name', type: 'text', value: DEFAULT_WORKER_NAME, autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'worker-name-help' });
  const node = el('div', { class: 'setup-field' }, el('label', { for: 'worker-name', class: 'field-label' }, 'Worker name'), input, el('p', { id: 'worker-name-help', class: HELP_CLASS }, 'Lowercase letters, digits, - and _.'));
  return { node, input };
}

/** The worker choice for `init`, which makes Pi workers only: a name, a Pi provider and model, and the profile that matches the model. */
export function createWorkerForm(options: SetupOptionsData | null, pi: PiModelsData | null): WorkerForm {
  const use = el('input', { id: 'use-worker', type: 'checkbox', checked: '' });
  const picker = createPicker(pi);
  const chooser = new ProfileChooser(options === null ? null : options.profiles);
  const name = nameField();
  picker.onModel(() => {
    chooser.update(picker.values().model);
  });
  const fields = el('div', { class: 'setup-fields' }, name.node, picker.root, chooser.root);
  use.addEventListener('change', () => {
    fields.hidden = !use.checked;
  });
  const root = el('fieldset', { class: 'setup-worker' }, el('legend', {}, 'Worker'), el('label', { class: 'check', for: 'use-worker' }, use, ' Set up a worker now'), fields, el('p', { class: HELP_CLASS }, OPENCODE_NOTE));
  return {
    root,
    choice() {
      if (!use.checked) {
        return null;
      }
      const given = name.input.value.trim();
      const problem = picker.problem() ?? (given === '' ? 'Give the worker a name.' : null);
      if (problem !== null) {
        return problem;
      }
      const profile = chooser.profile();
      if (typeof profile === 'object') {
        return profile.missing;
      }
      const { provider, model } = picker.values();
      return { name: given, provider, model, ...(profile === undefined ? {} : { profile }) };
    },
  };
}
