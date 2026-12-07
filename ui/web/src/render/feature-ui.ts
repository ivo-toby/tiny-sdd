import { dismissNotice, redraw, skipDesign } from '../features-controller.js';
import { draftOf, features, setDraft, setFlag } from '../features-store.js';
import { el, mono } from '../dom.js';
import type { Child } from '../dom.js';

/** A single-line or multi-line field whose text lives in the store, so a redraw or a refresh never loses it. */
export function textField(key: string, kind: 'input', attrs: Readonly<Record<string, string>>): HTMLInputElement;
export function textField(key: string, kind: 'textarea', attrs: Readonly<Record<string, string>>): HTMLTextAreaElement;
export function textField(key: string, kind: 'input' | 'textarea', attrs: Readonly<Record<string, string>>): HTMLInputElement | HTMLTextAreaElement {
  const control = kind === 'input' ? el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', ...attrs, 'data-key': key }) : el('textarea', { rows: '3', ...attrs, 'data-key': key });
  control.value = draftOf(key);
  control.addEventListener('input', () => {
    setDraft(key, control.value);
  });
  return control;
}

export interface ButtonOptions {
  readonly label: string;
  /** The busy key of the call; the button is disabled and says so while it runs. */
  readonly busy?: string;
  readonly primary?: boolean;
  readonly turn?: boolean;
  readonly ghost?: boolean;
  /** Why the button is off, from the daemon; shown as its tooltip and read to a screen reader. */
  readonly refusal?: string | null;
  readonly key?: string;
}

function classOf(options: ButtonOptions): string {
  const names = ['button'];
  if (options.turn === true) {
    names.push('turn-button');
  } else if (options.primary === true) {
    names.push('primary');
  }
  if (options.ghost === true) {
    names.push('ghost');
  }
  return names.join(' ');
}

/** A button of the document loop: amber for the step that is the operator's, off with a reason when the daemon would refuse. */
export function featureButton(options: ButtonOptions, onClick: () => void): HTMLButtonElement {
  const busy = options.busy !== undefined && features.busy.has(options.busy);
  const refusal = options.refusal ?? null;
  const button = el('button', { type: 'button', class: classOf(options), 'aria-busy': busy ? 'true' : undefined, 'data-key': options.key, title: refusal ?? undefined }, busy ? 'Working…' : options.label);
  button.disabled = busy || refusal !== null;
  button.addEventListener('click', onClick);
  return button;
}

/** The last answer of an action (or its refusal with the CLI's code), above the content, until it is dismissed. */
export function noticeNode(): Node | null {
  const { notice } = features;
  if (notice === null) {
    return null;
  }
  const dismiss = el('button', { type: 'button', class: 'button small ghost' }, 'Dismiss');
  dismiss.addEventListener('click', dismissNotice);
  return el('div', { class: `feature-notice feature-notice-${notice.tone}`, role: notice.tone === 'bad' ? 'alert' : 'status' }, el('p', {}, notice.text, notice.code === null ? null : ' ', notice.code === null ? null : mono(notice.code, 'muted'), ' ', dismiss));
}

export function section(label: string, ...children: Child[]): HTMLElement {
  return el('section', { class: 'card feature-card', 'aria-label': label }, ...children);
}

/** The form that skips the design: why, and who (asked only when no review operator is set). */
export function skipForm(feature: string): HTMLElement {
  const key = `skip:${feature}`;
  const reason = textField(`${key}:reason`, 'textarea', { 'aria-label': `Why the design of ${feature} is skipped`, placeholder: 'Why the design is not needed' });
  const name = features.operator === '' ? textField('operator', 'input', { 'aria-label': 'Your name', placeholder: 'Your name' }) : null;
  const submit = featureButton({ label: 'Skip the design', busy: key, turn: true }, () => {
    void skipDesign(feature, reason.value, name?.value ?? '').then((skipped) => {
      if (skipped) {
        setDraft(`${key}:reason`, '');
        setFlag(`${key}:open`, false);
        redraw();
      }
    });
  });
  const cancel = featureButton({ label: 'Cancel', ghost: true }, () => {
    setFlag(`${key}:open`, false);
    redraw();
  });
  return el('div', { class: 'feature-skip' }, el('label', { class: 'field-label' }, 'Skip the design', reason), name, el('div', { class: 'feature-buttons' }, submit, cancel));
}
