import { selectFile } from '../diff/controller.js';
import { defaultScope, type ScopeName } from '../diff/paths.js';
import { changes } from '../diff/store.js';

/** How far below its scroll margin a header may rest and still count as the current one (the window may not scroll further). */
const SETTLE_PX = 32;
const FILE_HEAD = '[data-file-head]';
const HUNK_HEAD = '[data-hunk]';

function typing(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

/** The index of the last element that has reached the top of the window, -1 before the first. */
function currentIndex(list: readonly HTMLElement[]): number {
  let at = -1;
  list.forEach((item, index) => {
    const reached = Number.parseFloat(getComputedStyle(item).scrollMarginTop) + SETTLE_PX;
    if (item.getBoundingClientRect().top <= (Number.isNaN(reached) ? SETTLE_PX : reached)) {
      at = index;
    }
  });
  return at;
}

function scopeInAddress(): ScopeName | null {
  const { subject } = changes;
  return subject === null || changes.scope === defaultScope(subject) ? null : changes.scope;
}

function rememberFile(head: HTMLElement): void {
  const key = head.closest('[data-file-key]')?.getAttribute('data-file-key') ?? null;
  if (key !== null) {
    const split = key.indexOf('|');
    const group = key.slice(0, split);
    selectFile(key, { scope: scopeInAddress(), task: group === '' ? null : group, file: key.slice(split + 1) });
  }
}

function move(root: HTMLElement, selector: string, delta: number): void {
  const list = [...root.querySelectorAll<HTMLElement>(selector)];
  const target = list[Math.min(Math.max(currentIndex(list) + delta, 0), list.length - 1)];
  if (target === undefined) {
    return;
  }
  target.scrollIntoView({ block: 'start' });
  target.focus({ preventScroll: true });
  const head = selector === FILE_HEAD ? target : target.closest('[data-file-key]')?.querySelector<HTMLElement>(FILE_HEAD);
  if (head !== null && head !== undefined) {
    rememberFile(head);
  }
}

const MOVES: Readonly<Record<string, readonly [string, number]>> = { ']': [FILE_HEAD, 1], '[': [FILE_HEAD, -1], n: [HUNK_HEAD, 1], p: [HUNK_HEAD, -1] };

/** `]` and `[` jump to the next and previous file, `n` and `p` to the next and previous hunk of the page. */
export function installDiffKeys(root: HTMLElement): void {
  document.addEventListener('keydown', (event) => {
    const step = Object.hasOwn(MOVES, event.key) ? MOVES[event.key] : undefined;
    if (step === undefined || changes.key === null || event.ctrlKey || event.metaKey || event.altKey || typing(event.target) || !root.isConnected) {
      return;
    }
    event.preventDefault();
    move(root, step[0], step[1]);
  });
}
