// The OpenCode half of a worker's form: the config file path, and provider and model names read from that file. The names
// are suggestions (a datalist), so a name can always be typed: the file may be unreadable, or the provider not listed in it.
import type { OpenCodeModelsData } from '../../../src/api/settings-contract.js';
import { el } from '../dom.js';
import { lookupOpenCodeModels, type Done } from '../workers-controller.js';
import { fieldBox, HINT_CLASS } from './settings-fields.js';
import type { Picker } from './settings-worker-pickers.js';

const LOOKUP_DEBOUNCE_MS = 400;
const NO_PATH_NOTE = 'The OpenCode config file defines the provider the worker talks to. Give its absolute path on the machine the daemon runs on; the provider and model names are read from it, and nothing else of the file.';

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? '' : 's'}`;
}

/** The sentence that says where the suggested names came from. */
export function sourceNote(data: OpenCodeModelsData): string {
  const left = data.skipped === 1 ? '1 other provider of the file is' : `${String(data.skipped)} other providers of the file are`;
  const skipped = data.skipped === 0 ? '' : ` ${left} left out: only openai-compatible providers can run.`;
  return `Suggestions come from that file: ${plural(data.providers.length, 'provider')}.${skipped}`;
}

function noteOf(done: Done<OpenCodeModelsData>): string {
  if (!done.ok) {
    return done.error.message;
  }
  return done.value.unavailable ?? sourceNote(done.value);
}

function datalistOptions(names: readonly string[]): HTMLOptionElement[] {
  return names.map((name) => el('option', { value: name }));
}

function typedInput(id: string, label: string, list: string | undefined, onEdit: () => void): { readonly picker: Picker; readonly input: HTMLInputElement } {
  const input = el('input', { id, type: 'text', autocomplete: 'off', spellcheck: 'false', ...(list === undefined ? {} : { list }) });
  input.addEventListener('input', onEdit);
  const picker: Picker = { box: fieldBox({ id, label, control: input }), get: () => input.value, set: (value) => { input.value = value; }, focus: () => { input.focus(); } };
  return { picker, input };
}

export class OpenCodeControls {
  readonly path: Picker;
  readonly provider: Picker;
  readonly model: Picker;
  readonly node: HTMLElement;
  private readonly note = el('p', { class: HINT_CLASS, role: 'status', 'aria-live': 'polite' }, NO_PATH_NOTE);
  private readonly providers = el('datalist', { id: '' });
  private readonly models = el('datalist', { id: '' });
  private readonly providerInput: HTMLInputElement;
  private data: OpenCodeModelsData | null = null;
  private asked = '';
  private sequence = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(idPrefix: string, onEdit: () => void) {
    this.providers.id = `${idPrefix}-oc-providers`;
    this.models.id = `${idPrefix}-oc-models`;
    const path = typedInput(`${idPrefix}-opencode-config`, 'OpenCode config file', undefined, () => {
      this.pathEdited();
      onEdit();
    });
    path.input.setAttribute('placeholder', '/home/you/.config/opencode/opencode.json');
    const provider = typedInput(`${idPrefix}-oc-provider`, 'Provider', this.providers.id, () => {
      this.fillModels();
      onEdit();
    });
    const model = typedInput(`${idPrefix}-oc-model`, 'Model', this.models.id, onEdit);
    this.path = path.picker;
    this.provider = provider.picker;
    this.model = model.picker;
    this.providerInput = provider.input;
    this.node = el('div', { class: 'worker-opencode' }, this.path.box.node, this.note, el('div', { class: 'sfield-row' }, this.provider.box.node, this.model.box.node), this.providers, this.models);
  }

  /** Sets the path from outside (a saved worker, or a discard) and reads the file it names, once per distinct path. */
  setPath(value: string): void {
    this.path.set(value);
    this.pathEdited(0);
  }

  private pathEdited(delay = LOOKUP_DEBOUNCE_MS): void {
    clearTimeout(this.timer);
    const path = this.path.get().trim();
    if (path === this.asked) {
      return;
    }
    this.sequence += 1;
    this.asked = path;
    if (path === '') {
      this.offer(null, NO_PATH_NOTE);
      return;
    }
    const mine = this.sequence;
    this.timer = setTimeout(() => {
      void lookupOpenCodeModels(path).then((done) => {
        if (mine !== this.sequence) {
          return;
        }
        this.offer(done.ok ? done.value : null, noteOf(done));
      });
    }, delay);
  }

  private offer(data: OpenCodeModelsData | null, note: string): void {
    this.data = data;
    this.note.textContent = note;
    this.providers.replaceChildren(...datalistOptions(data?.providers.map((item) => item.id) ?? []));
    this.fillModels();
  }

  private fillModels(): void {
    const chosen = this.data?.providers.find((item) => item.id === this.providerInput.value.trim());
    this.models.replaceChildren(...datalistOptions(chosen?.models ?? []));
  }
}
