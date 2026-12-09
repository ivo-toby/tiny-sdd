// The choice of agent for one role: Pi or Claude, as two buttons, with one sentence on what the chosen one needs.
import { el } from '../dom.js';
import { AGENTS, DEFAULT_AGENT, defaultFor } from '../settings-model.js';
import { ERROR_CLASS, HINT_CLASS, aField, domId, originOf, startOf, type Context } from './settings-fields.js';
import type { ModelSection } from './settings-pickers.js';

const NAMES: Readonly<Record<string, string>> = { pi: 'Pi', claude: 'Claude' };
export const NEEDS: Readonly<Record<string, string>> = {
  pi: 'Pi uses the providers and keys that are set up in Pi.',
  claude: "Claude uses the Claude Code sign-in of this machine, or ANTHROPIC_API_KEY from the daemon's environment (name it under Advanced).",
};

export interface AgentChoice {
  readonly node: Node;
  /** The agent in force now: the chosen one, or the default a project follows. */
  current(): string;
}

/** The two buttons; `changed` runs after the operator picks one, so the fields that depend on it can follow. */
export function agentChoice(ctx: Context, section: ModelSection, changed: () => void): AgentChoice {
  const id = `${section}.agent`;
  const field = aField(id);
  const { input } = ctx;
  const base = defaultFor(id, input.global) ?? DEFAULT_AGENT;
  let value = startOf(ctx, id);
  const names = input.scope === 'project' ? ['', ...AGENTS] : [...AGENTS];
  const buttons = names.map((name) => el('button', { type: 'button', class: 'seg-button' }, name === '' ? `default (${NAMES[base] ?? base})` : (NAMES[name] ?? name)));
  const origin = originOf(field, input, 'none');
  const sentence = el('p', { class: HINT_CLASS });
  const current = (): string => (value === '' ? base : value);
  const draw = (): void => {
    origin.refresh(value === '');
    sentence.textContent = NEEDS[current()] ?? '';
    buttons.forEach((button, position) => {
      button.setAttribute('aria-pressed', String((names[position] ?? '') === value));
    });
  };
  buttons.forEach((button, position) => {
    button.addEventListener('click', () => {
      value = names[position] ?? '';
      draw();
      changed();
      ctx.edited();
    });
  });
  draw();
  const labelId = `${domId(input.scope, id)}-label`;
  const error = el('p', { class: ERROR_CLASS, hidden: '' });
  const node = el('div', { class: 'sfield' }, el('span', { class: 'sfield-label', id: labelId }, 'Agent', origin.badge), el('div', { class: 'seg-group', role: 'group', 'aria-labelledby': labelId }, ...buttons), sentence, error);
  ctx.boxes.set(id, {
    node,
    showError(message) {
      error.toggleAttribute('hidden', message === null);
      error.replaceChildren(message ?? '');
    },
  });
  ctx.controls.set(id, {
    get: () => value,
    set(next) {
      value = next;
      draw();
      changed();
    },
    focus: () => {
      buttons.find((button) => button.getAttribute('aria-pressed') === 'true')?.focus();
    },
  });
  return { node, current };
}
