// The two fields that are not typed: a checkbox and the P0 to P4 threshold.
import { el } from '../dom.js';
import { THRESHOLDS, defaultFor } from '../settings-model.js';
import { ERROR_CLASS, HINT_CLASS, aField, domId, followsLine, startOf, type Box, type Context } from './settings-fields.js';

/** A box for a field that has no single input to label. */
function plainBox(node: HTMLElement, error: HTMLElement, mark: (message: string | null) => void): Box {
  return {
    node,
    showError(message) {
      error.toggleAttribute('hidden', message === null);
      error.replaceChildren(message ?? '');
      mark(message);
    },
  };
}

/** A checkbox. In a project it can also be put back to follow the default. */
export function boolField(ctx: Context, id: string, text: string, description: string | null): Node {
  const field = aField(id);
  const { input } = ctx;
  const defaultOn = defaultFor(id, input.global) === 'true';
  let value = startOf(ctx, id);
  const check = el('input', { id: domId(input.scope, id), type: 'checkbox' });
  const reset = el('button', { type: 'button', class: 'button small ghost' }, 'Use default');
  const note = el('p', { class: HINT_CLASS });
  const draw = (): void => {
    check.checked = value === '' ? defaultOn : value === 'true';
    reset.hidden = input.scope !== 'project' || value === '';
    note.hidden = input.scope !== 'project';
    note.textContent = followsLine(field, input, value === '');
  };
  const choose = (next: string): void => {
    value = next;
    draw();
    ctx.edited();
  };
  check.addEventListener('change', () => {
    choose(check.checked ? 'true' : 'false');
  });
  reset.addEventListener('click', () => {
    choose('');
  });
  draw();
  const error = el('p', { class: ERROR_CLASS, hidden: '' });
  const words = el('span', {}, el('span', { class: 'check-title' }, text), description === null ? null : el('span', { class: 'hint check-desc' }, description));
  const node = el('div', { class: 'sfield' }, el('label', { class: 'check-line', for: check.id }, check, words), el('div', { class: 'hints' }, note, reset), error);
  ctx.boxes.set(id, plainBox(node, error, (message) => check.toggleAttribute('aria-invalid', message !== null)));
  ctx.controls.set(id, {
    get: () => value,
    set(next) {
      value = next;
      draw();
    },
    focus: () => {
      check.focus();
    },
  });
  return node;
}

/** P0 to P4 as buttons; in a project one more button puts the choice back to the default. */
export function thresholdField(ctx: Context): Node {
  const id = 'review.threshold';
  const base = defaultFor(id, ctx.input.global) ?? 'P2';
  let value = startOf(ctx, id);
  const names = ctx.input.scope === 'project' ? ['', ...THRESHOLDS] : [...THRESHOLDS];
  const buttons = names.map((name) => el('button', { type: 'button', class: 'seg-button mono' }, name === '' ? `default (${base})` : name));
  const draw = (): void => {
    const level = THRESHOLDS.findIndex((name) => name === (value === '' ? base : value));
    buttons.forEach((button, position) => {
      const name = names[position] ?? '';
      button.setAttribute('aria-pressed', String(name === value));
      button.classList.toggle('seg-in-range', name !== '' && THRESHOLDS.findIndex((item) => item === name) < level);
    });
  };
  buttons.forEach((button, position) => {
    button.addEventListener('click', () => {
      value = names[position] ?? '';
      draw();
      ctx.edited();
    });
  });
  draw();
  const labelId = `${domId(ctx.input.scope, id)}-label`;
  const error = el('p', { class: ERROR_CLASS, hidden: '' });
  const words = 'P0 breaks the build or loses data. P2 is a real defect. P3 and P4 are polish, for very tidy projects.';
  const node = el('div', { class: 'sfield' }, el('span', { class: 'sfield-label', id: labelId }, 'Send findings back to the worker from this class up'), el('div', { class: 'seg-group', role: 'group', 'aria-labelledby': labelId }, ...buttons), el('p', { class: HINT_CLASS }, words), error);
  ctx.boxes.set(id, plainBox(node, error, () => undefined));
  ctx.controls.set(id, {
    get: () => value,
    set(next) {
      value = next;
      draw();
    },
    focus: () => {
      buttons.find((button) => button.getAttribute('aria-pressed') === 'true')?.focus();
    },
  });
  return node;
}
