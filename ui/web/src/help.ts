import { el } from './dom.js';
import { HELP, type HelpKey, type HelpTopic } from './help-texts.js';

/** One small "?" per term: a button that shows its text in place. It works by keyboard and is announced as expandable. */
interface Open {
  readonly button: HTMLButtonElement;
  readonly body: HTMLElement;
}

let current: Open | null = null;
let counter = 0;
const WIDTH_PX = 340;
const MARGIN_PX = 16;

function closeCurrent(): void {
  if (current !== null) {
    current.body.hidden = true;
    current.body.classList.remove('help-right');
    current.button.setAttribute('aria-expanded', 'false');
    current = null;
  }
}

/** Closes the open help text; true when there was one, so Escape does not also close a dialog. */
export function closeHelp(returnFocus: boolean): boolean {
  const open = current;
  if (open?.button.isConnected !== true) {
    current = null;
    return false;
  }
  closeCurrent();
  if (returnFocus) {
    open.button.focus();
  }
  return true;
}

function bodyOf(topic: HelpTopic): Node[] {
  return topic.lines.map((line) => el('p', {}, line.term === undefined ? null : el('strong', {}, `${line.term} `), line.text));
}

function place(button: HTMLElement, body: HTMLElement): void {
  const room = window.innerWidth - button.getBoundingClientRect().left;
  body.classList.toggle('help-right', room < WIDTH_PX + MARGIN_PX);
}

function toggle(button: HTMLButtonElement, body: HTMLElement): void {
  const wasOpen = current?.button === button;
  closeCurrent();
  if (!wasOpen) {
    body.removeAttribute('hidden');
    button.setAttribute('aria-expanded', 'true');
    current = { button, body };
    place(button, body);
  }
}

export function helpFor(topic: HelpTopic, key: string): HTMLElement {
  counter += 1;
  const id = `help-${String(counter)}`;
  const button = el('button', { type: 'button', class: 'help-button', 'aria-expanded': 'false', 'aria-controls': id, 'aria-label': `Explain: ${topic.title}`, 'data-key': `help:${key}` }, '?');
  const body = el('div', { id, class: 'help-body', hidden: '' }, el('p', { class: 'help-title' }, topic.title), ...bodyOf(topic));
  button.addEventListener('click', () => {
    toggle(button, body);
  });
  return el('span', { class: 'help-wrap' }, button, body);
}

export function helpButton(key: HelpKey): HTMLElement {
  return helpFor(HELP[key], key);
}

/** Escape closes an open help text; a click anywhere else closes it too. Called once at start. */
export function installHelpDismiss(): void {
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && closeHelp(true)) {
      event.stopPropagation();
      event.preventDefault();
    }
  }, true);
  document.addEventListener('click', (event) => {
    const target = event.target;
    if (current !== null && target instanceof Node && current.body.parentElement?.contains(target) !== true) {
      closeHelp(false);
    }
  });
}

/** A section label (the page's `label` style) with the "?" of its term next to it. */
export function helpHeading(text: string, key: HelpKey): HTMLElement {
  return el('h3', { class: 'label' }, text, ' ', helpButton(key));
}
