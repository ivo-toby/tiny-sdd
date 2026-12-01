import type { Pill } from './rows.js';

export type Child = Node | string | null | undefined | false;
export type Attrs = Readonly<Record<string, string | undefined>>;

/** Builds an element from text and nodes only; page data never goes through markup. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value !== undefined) {
      node.setAttribute(name, value);
    }
  }
  node.append(...children.filter((child): child is Node | string => child !== null && child !== undefined && child !== false));
  return node;
}

export function mono(value: string, extra = ''): HTMLSpanElement {
  return el('span', { class: `mono ${extra}`.trim() }, value);
}

export function muted(value: string): HTMLSpanElement {
  return el('span', { class: 'muted' }, value);
}

export function label(value: string): HTMLHeadingElement {
  return el('h3', { class: 'label' }, value);
}

/** A status pill: text and colour, plus a pulsing dot for a running task. */
export function pillEl(pill: Pill): HTMLSpanElement {
  return el('span', { class: `pill pill-${pill.tone}` }, pill.tone === 'running' && el('span', { class: 'pulse', 'aria-hidden': 'true' }), pill.label);
}

export function ids(values: readonly string[], href: (id: string) => string): HTMLSpanElement {
  const list = el('span', { class: 'ids' });
  values.forEach((value, index) => {
    list.append(index > 0 ? ', ' : '', el('a', { class: 'mono', href: href(value) }, value));
  });
  return list;
}

/** Replaces the children without losing keyboard focus on an element that comes back with the same `data-key`. */
export function replaceKeepingFocus(container: Element, ...children: Node[]): void {
  const focused = document.activeElement;
  const key = focused !== null && container.contains(focused) ? focused.getAttribute('data-key') : null;
  container.replaceChildren(...children);
  if (key !== null) {
    for (const candidate of container.querySelectorAll('[data-key]')) {
      if (candidate instanceof HTMLElement && candidate.getAttribute('data-key') === key) {
        candidate.focus();
        return;
      }
    }
  }
}

const COPY_RESET_MS = 2000;

function selectText(node: Element): void {
  const selection = window.getSelection();
  if (selection === null) {
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(node);
  selection.removeAllRanges();
  selection.addRange(range);
}

async function copy(text: string, source: Element): Promise<string> {
  try {
    await navigator.clipboard.writeText(text);
    return 'Copied';
  } catch {
    // Browsers only offer the clipboard on https and localhost; select the text so Ctrl+C works.
    selectText(source);
    return 'Selected, press Ctrl+C';
  }
}

/** The command in its own block with a Copy button. Read-only: it only puts text on the clipboard. */
/** The command as words; a word never breaks inside, and a quoted part stays one word. */
function commandWords(command: string): Node[] {
  const nodes: Node[] = [];
  let last = 0;
  for (const match of command.matchAll(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)) {
    nodes.push(document.createTextNode(command.slice(last, match.index)), el('span', { class: 'word' }, match[0]));
    last = match.index + match[0].length;
  }
  nodes.push(document.createTextNode(command.slice(last)));
  return nodes;
}

export function commandBlock(command: string, description: string): HTMLDivElement {
  const code = el('code', { class: 'mono' }, ...commandWords(command));
  const button = el('button', { type: 'button', class: 'button small', 'aria-label': `Copy command: ${description}` }, 'Copy');
  button.addEventListener('click', () => {
    void copy(command, code).then((outcome) => {
      button.textContent = outcome;
      window.setTimeout(() => {
        button.textContent = 'Copy';
      }, COPY_RESET_MS);
    });
  });
  return el('div', { class: 'command' }, el('pre', { class: 'scroll' }, code), button);
}

/** A time that keeps counting from `since`; the page's one-second tick rewrites it. */
export function elapsedEl(since: string, initial: string): HTMLSpanElement {
  return el('span', { class: 'mono elapsed', 'data-since': since }, initial);
}
