import { el } from '../dom.js';
import { FIRST_VISIT_HINT } from '../help-texts.js';

const STORAGE_KEY = 'tinysdd-ui.hint-dismissed';

function dismissed(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function remember(): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, '1');
  } catch {
    // Storage may be blocked; the hint then shows again next time.
  }
}

/** One short note on how the flow goes, shown until the operator dismisses it. */
export function createFirstVisitHint(): HTMLElement {
  const dismiss = el('button', { type: 'button', class: 'button small' }, 'Got it');
  const root = el('aside', { class: 'first-hint', 'aria-label': 'How this page works' }, el('p', {}, FIRST_VISIT_HINT), dismiss);
  root.hidden = dismissed();
  dismiss.addEventListener('click', () => {
    remember();
    root.hidden = true;
  });
  return root;
}
