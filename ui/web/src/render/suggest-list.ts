import * as api from '../api.js';
import { el } from '../dom.js';

const DEBOUNCE_MS = 200;

function note(count: number, truncated: boolean): string {
  if (count === 0) {
    return 'No project file matches.';
  }
  return `${String(count)} matching ${count === 1 ? 'file' : 'files'}${truncated ? ', more exist: type more of the path' : ''}. Use the arrow keys and Enter to choose one, or keep typing.`;
}

export interface SuggestOptions {
  readonly projectId: string;
  readonly taskId: string | null;
  /** Unique on the page while the field exists. */
  readonly id: string;
  readonly control: HTMLInputElement;
  /** Called with the chosen path after it was put into the field. */
  readonly onChoose: (path: string) => void;
}

const SELECTED = 'aria-selected';

class Suggestions {
  readonly list: HTMLElement;
  readonly status: HTMLElement;
  private active = -1;
  private ticket = 0;
  private timer: number | undefined;

  constructor(private readonly options: SuggestOptions) {
    const listId = `${options.id}-list`;
    this.list = el('ul', { id: listId, role: 'listbox', class: 'suggest-list', 'aria-label': 'Matching project files', hidden: '' });
    this.status = el('span', { class: 'visually-hidden', role: 'status' });
    const { control } = options;
    control.setAttribute('role', 'combobox');
    control.setAttribute('aria-autocomplete', 'list');
    control.setAttribute('aria-controls', listId);
    control.setAttribute('aria-expanded', 'false');
    control.addEventListener('input', () => {
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => {
        this.refresh();
      }, DEBOUNCE_MS);
    });
    control.addEventListener('focus', () => {
      this.setOpen(this.items().length > 0);
    });
    control.addEventListener('blur', () => {
      this.setOpen(false);
    });
    control.addEventListener('keydown', (event) => {
      this.onKey(event);
    });
    this.refresh();
  }

  private items(): HTMLElement[] {
    return [...this.list.querySelectorAll<HTMLElement>('[role="option"]')];
  }

  private setOpen(open: boolean): void {
    this.list.hidden = !open;
    this.options.control.setAttribute('aria-expanded', String(open));
    if (!open) {
      this.mark(-1);
    }
  }

  private mark(index: number): void {
    const all = this.items();
    this.active = index;
    all.forEach((item, position) => {
      item.setAttribute(SELECTED, String(position === index));
    });
    const current = all[index];
    if (current === undefined) {
      this.options.control.removeAttribute('aria-activedescendant');
    } else {
      this.options.control.setAttribute('aria-activedescendant', current.id);
      current.scrollIntoView({ block: 'nearest' });
    }
  }

  private choose(path: string): void {
    const { control } = this.options;
    control.value = path;
    this.options.onChoose(path);
    this.ticket += 1;
    this.setOpen(false);
    control.focus();
  }

  private show(files: readonly string[]): void {
    this.list.replaceChildren(
      ...files.map((file, index) => {
        const item = el('li', { id: `${this.options.id}-option-${String(index)}`, role: 'option', [SELECTED]: 'false', class: 'suggest-option mono' }, file);
        item.addEventListener('mousedown', (event) => {
          event.preventDefault();
        });
        item.addEventListener('click', () => {
          this.choose(file);
        });
        return item;
      }),
    );
    this.mark(-1);
    this.setOpen(files.length > 0 && document.activeElement === this.options.control);
  }

  private refresh(): void {
    this.ticket += 1;
    const mine = this.ticket;
    const { control } = this.options;
    void api.getFiles(this.options.projectId, control.value.trim(), this.options.taskId).then((reply) => {
      if (mine !== this.ticket || !reply.ok || !control.isConnected) {
        return;
      }
      this.show(reply.data.files);
      this.status.textContent = note(reply.data.files.length, reply.data.truncated);
    });
  }

  private move(step: number): void {
    const count = this.items().length;
    if (count === 0) {
      return;
    }
    this.setOpen(true);
    const entry = step > 0 ? -1 : count;
    const from = this.active < 0 ? entry : this.active;
    this.mark((((from + step) % count) + count) % count);
  }

  private onKey(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.move(event.key === 'ArrowDown' ? 1 : -1);
    } else if (!this.list.hasAttribute('hidden')) {
      this.onOpenKey(event);
    }
  }

  private onOpenKey(event: KeyboardEvent): void {
    const chosen = this.items()[this.active];
    if (event.key === 'Enter' && chosen !== undefined) {
      event.preventDefault();
      this.choose(chosen.textContent);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.setOpen(false);
    }
  }
}

/**
 * The editable combobox pattern with a list of options (ARIA 1.2): the field keeps focus, ArrowUp and ArrowDown move through the
 * suggestions, Enter chooses, Escape closes, and typing anything else stays possible. The list comes from the daemon while the
 * operator types; an answer for an older query is dropped. Returns the nodes to place under the field.
 */
export function attachSuggestions(options: SuggestOptions): HTMLElement[] {
  const suggestions = new Suggestions(options);
  return [suggestions.list, suggestions.status];
}
