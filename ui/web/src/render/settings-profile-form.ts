// The "New profile" form inside a worker row: the values a profile needs to be useful right away.
// Every field starts with a sane default; the CLI still validates and writes the profile.
import type { ProfileCreateRequest } from '../../../src/api/settings-contract.js';
import { el } from '../dom.js';
import { createProfile } from '../workers-controller.js';
import { ERROR_CLASS, HINT_CLASS } from './settings-fields.js';

const THINKING = ['off', 'minimal', 'low', 'medium', 'high'] as const;
const DEFAULTS = { contextWindow: '128000', parallel: '2', maxTokens: '32768', timeoutMinutes: '10' } as const;
const MINUTES_MS = 60_000;

export interface ProfileFormOptions {
  readonly idPrefix: string;
  readonly onCreated: (id: string) => void;
}

interface Field {
  readonly input: HTMLInputElement | HTMLSelectElement;
  readonly box: HTMLElement;
}

function textInput(id: string, type: 'text' | 'number', value: string): HTMLInputElement {
  return el('input', { id, type, autocomplete: 'off', spellcheck: 'false', value });
}

function field(id: string, text: string, control: HTMLInputElement | HTMLSelectElement, hint?: string): Field {
  const error = el('p', { class: ERROR_CLASS, hidden: '' });
  const box = el('div', { class: 'sfield profile-field' }, el('label', { class: 'sfield-label', for: id }, text), control, hint === undefined ? null : el('p', { class: HINT_CLASS }, hint), error);
  return { input: control, box };
}

function errorOf(entry: Field): HTMLParagraphElement {
  const error = entry.box.querySelector(`.${ERROR_CLASS}`);
  if (!(error instanceof HTMLParagraphElement)) {
    throw new Error('profile field has no error line');
  }
  return error;
}

function thinkingSelect(id: string): HTMLSelectElement {
  return el('select', { id }, ...THINKING.map((level) => el('option', { value: level }, level)));
}

function developerRoleSelect(id: string): HTMLSelectElement {
  return el('select', { id }, el('option', { value: '' }, 'automatic'), el('option', { value: 'true' }, 'supported'), el('option', { value: 'false' }, 'not supported'));
}

function numberOrNull(value: string): number | null {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function optionalNumber(value: string, name: string): Result<number | undefined> {
  if (value.trim() === '') {
    return { ok: true, value: undefined };
  }
  const number = numberOrNull(value);
  return number === null ? { ok: false, message: `${name} must be a whole number of at least 1.` } : { ok: true, value: number };
}

type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string };

export class ProfileForm {
  readonly root: HTMLFormElement;
  private readonly route: Field;
  private readonly id: Field;
  private readonly contextWindow: Field;
  private readonly parallel: Field;
  private readonly maxTokens: Field;
  private readonly timeout: Field;
  private readonly thinking: Field;
  private readonly reasoning: HTMLInputElement;
  private readonly thinkingFormat: Field;
  private readonly developerRole: Field;
  private readonly problem = el('p', { class: ERROR_CLASS, role: 'alert', hidden: '' });
  private readonly status = el('span', { class: 'profile-form-status', role: 'status' });
  private readonly submit = el('button', { type: 'submit', class: 'button primary' }, 'Create profile');
  private readonly fields: readonly Field[];

  constructor(private readonly options: ProfileFormOptions) {
    const id = options.idPrefix;
    this.route = field(`${id}-pf-route`, 'Route', textInput(`${id}-pf-route`, 'text', ''), 'The exact model id of the worker, for example titan/llamacpp/qwen.');
    this.id = field(`${id}-pf-id`, 'Id (optional)', textInput(`${id}-pf-id`, 'text', ''), 'Lowercase letters, digits, dot, dash and underscore; empty derives one from the route.');
    this.contextWindow = field(`${id}-pf-context`, 'Context window (tokens)', textInput(`${id}-pf-context`, 'number', DEFAULTS.contextWindow));
    this.parallel = field(`${id}-pf-parallel`, 'Parallel slots', textInput(`${id}-pf-parallel`, 'number', DEFAULTS.parallel));
    this.maxTokens = field(`${id}-pf-max-tokens`, 'Max response tokens', textInput(`${id}-pf-max-tokens`, 'number', DEFAULTS.maxTokens), 'Includes thinking tokens; the worker cannot answer past this limit.');
    const thinking = thinkingSelect(`${id}-pf-thinking`);
    this.thinking = field(`${id}-pf-thinking`, 'Thinking level', thinking);
    this.timeout = field(`${id}-pf-timeout`, 'Timeout (minutes)', textInput(`${id}-pf-timeout`, 'number', DEFAULTS.timeoutMinutes));
    this.thinkingFormat = field(`${id}-pf-thinking-format`, 'Thinking format (optional)', textInput(`${id}-pf-thinking-format`, 'text', ''), 'For example openai or qwen-chat-template; leave empty to use the model default.');
    const role = developerRoleSelect(`${id}-pf-developer-role`);
    this.developerRole = field(`${id}-pf-developer-role`, 'Developer role', role);
    const reasoning = el('input', { id: `${id}-pf-reasoning`, type: 'checkbox' });
    reasoning.checked = true;
    this.reasoning = reasoning;
    this.fields = [this.route, this.id, this.contextWindow, this.parallel, this.maxTokens, this.thinking, this.timeout, this.thinkingFormat, this.developerRole];
    const reasoningBox = el('div', { class: 'sfield profile-field profile-check' }, reasoning, el('label', { class: 'sfield-label', for: reasoning.id }, 'Reasoning'), el('p', { class: HINT_CLASS }, 'Record that the model accepts reasoning controls.'));
    this.root = el('form', { class: 'profile-form', hidden: '' }, el('h4', { class: 'profile-form-title' }, 'New profile'), ...this.fields.map((entry) => entry.box), reasoningBox, this.problem, el('div', { class: 'settings-actions' }, this.submit, el('button', { type: 'button', class: 'button' }, 'Cancel'), this.status));
    const cancel = this.root.querySelector('button[type="button"]');
    cancel?.addEventListener('click', () => {
      this.close();
    });
    this.root.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.submitProfile();
    });
  }

  /** Shows the form for a model route, with every default restored. */
  open(route: string): void {
    this.root.hidden = false;
    this.problem.hidden = true;
    this.status.replaceChildren();
    for (const entry of this.fields) {
      errorOf(entry).hidden = true;
    }
    this.route.input.value = route;
    this.id.input.value = '';
    this.contextWindow.input.value = DEFAULTS.contextWindow;
    this.parallel.input.value = DEFAULTS.parallel;
    this.maxTokens.input.value = DEFAULTS.maxTokens;
    this.timeout.input.value = DEFAULTS.timeoutMinutes;
    this.thinking.input.value = 'medium';
    this.reasoning.checked = true;
    this.thinkingFormat.input.value = '';
    this.developerRole.input.value = '';
    this.submit.disabled = false;
    this.route.input.focus();
  }

  close(): void {
    this.root.hidden = true;
  }

  private numbers(): Result<{ contextWindow?: number; parallel?: number; maxTokens?: number; timeoutMs?: number }> {
    const parts = [
      ['contextWindow', optionalNumber(this.contextWindow.input.value, 'Context window')],
      ['parallel', optionalNumber(this.parallel.input.value, 'Parallel slots')],
      ['maxTokens', optionalNumber(this.maxTokens.input.value, 'Max response tokens')],
      ['timeoutMs', optionalNumber(this.timeout.input.value, 'Timeout')],
    ] as const;
    const value: { contextWindow?: number; parallel?: number; maxTokens?: number; timeoutMs?: number } = {};
    for (const [key, part] of parts) {
      if (!part.ok) {
        return part;
      }
      if (part.value !== undefined) {
        value[key] = key === 'timeoutMs' ? part.value * MINUTES_MS : part.value;
      }
    }
    return { ok: true, value };
  }

  private request(): Result<ProfileCreateRequest> {
    const route = this.route.input.value.trim();
    if (route === '') {
      return { ok: false, message: 'Give the model route.' };
    }
    const numbers = this.numbers();
    if (!numbers.ok) {
      return numbers;
    }
    const id = this.id.input.value.trim();
    const thinkingFormat = this.thinkingFormat.input.value.trim();
    const role = this.developerRole.input.value;
    const request: ProfileCreateRequest = {
      route,
      thinking: this.thinking.input.value,
      reasoning: this.reasoning.checked,
      ...numbers.value,
      ...(id === '' ? {} : { id }),
      ...(thinkingFormat === '' ? {} : { thinkingFormat }),
      ...(role === '' ? {} : { supportsDeveloperRole: role === 'true' }),
    };
    return { ok: true, value: request };
  }

  private async submitProfile(): Promise<void> {
    for (const entry of this.fields) {
      errorOf(entry).hidden = true;
    }
    this.problem.hidden = true;
    const built = this.request();
    if (!built.ok) {
      this.problem.hidden = false;
      this.problem.textContent = built.message;
      return;
    }
    this.submit.disabled = true;
    this.status.textContent = 'Creating…';
    const done = await createProfile(built.value);
    if (!done.ok) {
      this.problem.hidden = false;
      this.problem.textContent = done.error.cli?.message ?? done.error.message;
      this.submit.disabled = false;
      this.status.replaceChildren();
      return;
    }
    this.status.replaceChildren();
    this.options.onCreated(done.value.id);
    this.close();
  }
}
