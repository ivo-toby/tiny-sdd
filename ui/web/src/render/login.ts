import type { Failure } from '../api.js';
import { el } from '../dom.js';

export type SignIn = (key: string) => Promise<Failure | null>;

function message(error: Failure): string {
  if (error.code === 'RATE_LIMITED') {
    const wait = error.retryAfter === null ? 'a minute' : `${String(error.retryAfter)} seconds`;
    return `Too many failed attempts. Wait ${wait} and try again.`;
  }
  return error.code === 'INVALID_KEY' ? 'That access key is not correct.' : error.message;
}

/** The login panel. The key goes to the daemon once and is not kept. */
export function loginView(signIn: SignIn): HTMLElement {
  const input = el('input', { id: 'access-key', name: 'key', type: 'password', autocomplete: 'current-password', required: '', 'aria-describedby': 'key-help key-error' });
  const error = el('p', { id: 'key-error', class: 'field-error', role: 'alert' });
  const button = el('button', { type: 'submit', class: 'button primary' }, 'Log in');
  const form = el(
    'form',
    { class: 'panel login-panel' },
    el('h1', {}, 'tiny-sdd-ui'),
    el('label', { for: 'access-key', class: 'field-label' }, 'Access key'),
    input,
    error,
    button,
    el('p', { id: 'key-help', class: 'muted help' }, 'The key is in the daemon’s config file. ', el('code', { class: 'mono' }, 'tiny-sdd-ui status'), ' prints its path.'),
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    button.disabled = true;
    void signIn(input.value).then((failure) => {
      button.disabled = false;
      error.textContent = failure === null ? '' : message(failure);
      if (failure !== null) {
        input.select();
      }
    });
  });
  return el('div', { class: 'login' }, form);
}
