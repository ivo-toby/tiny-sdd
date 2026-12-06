import { el } from '../dom.js';
import { setDraft } from '../features-store.js';
import { textField } from './feature-ui.js';

/** A comment about to be written: the quote it is about, and the block the note sits after. `quote` is null when none could be made. */
export interface Pending {
  readonly file: string;
  readonly quote: string | null;
  readonly after: number;
  readonly problem: string | null;
}

export interface NoteOptions {
  /** Where the note goes: the container of the blocks. */
  readonly container: HTMLElement;
  readonly anchor: (index: number) => Element | undefined;
  /** The identity of the open document, for the draft key. */
  readonly keyOf: () => string;
  /** Sends the comment; true when the daemon accepted it. */
  readonly onComment: (file: string, quote: string, text: string) => Promise<boolean>;
}

const PREVIEW_CHARS = 80;

export function preview(text: string): string {
  const flat = text.replaceAll(/\s+/gu, ' ').trim();
  return flat.length > PREVIEW_CHARS ? `${flat.slice(0, PREVIEW_CHARS)}…` : flat;
}

/** The box that sits under the block a selection ended in: first a small bar with the quote, then, when asked for, the comment form. */
export class CommentNote {
  readonly root = el('div', { class: 'doc-note', hidden: '' });
  private pending: Pending | null = null;
  private composing = false;

  constructor(private readonly options: NoteOptions) {}

  get quote(): string | null {
    return this.pending?.quote ?? null;
  }

  get file(): string | null {
    return this.pending?.file ?? null;
  }

  show(next: Pending, compose: boolean): void {
    this.pending = next;
    this.composing = compose && next.quote !== null;
    this.place();
    if (this.composing) {
      this.root.querySelector('textarea')?.focus();
    }
  }

  readonly dismiss = (): void => {
    this.pending = null;
    this.composing = false;
    this.place();
  };

  /** Puts the note back after its block; call it after the blocks were rebuilt. */
  place(): void {
    const { pending } = this;
    if (pending === null) {
      this.root.hidden = true;
      this.root.remove();
      return;
    }
    this.root.hidden = false;
    this.root.replaceChildren(...this.nodes(pending));
    const anchor = this.options.anchor(pending.after);
    if (anchor === undefined) {
      this.options.container.append(this.root);
    } else {
      anchor.after(this.root);
    }
  }

  private dismissButton(): HTMLButtonElement {
    const button = el('button', { type: 'button', class: 'button small ghost' }, this.composing ? 'Cancel' : 'Dismiss');
    button.addEventListener('click', this.dismiss);
    return button;
  }

  private nodes(pending: Pending): Node[] {
    if (pending.quote === null) {
      return [el('p', { class: 'doc-note-problem', role: 'alert' }, pending.problem ?? ''), this.dismissButton()];
    }
    const quote = el('blockquote', { class: 'doc-note-quote mono', title: pending.quote }, preview(pending.quote));
    return this.composing ? [this.form(pending.file, pending.quote, quote)] : [this.bar(quote)];
  }

  private bar(quote: HTMLElement): HTMLElement {
    const open = el('button', { type: 'button', class: 'button small' }, 'Comment on this');
    open.addEventListener('click', () => {
      this.composing = true;
      this.place();
      this.root.querySelector('textarea')?.focus();
    });
    return el('div', { class: 'doc-note-bar' }, quote, open, this.dismissButton());
  }

  private form(file: string, quoted: string, quote: HTMLElement): HTMLFormElement {
    const draftKey = `compose:${this.options.keyOf()}:${file}:${quoted}`;
    const text = textField(draftKey, 'textarea', { 'aria-label': 'Your comment on the quoted text', placeholder: 'What should change, or what is unclear?', rows: '3' });
    const send = el('button', { type: 'submit', class: 'button turn-button' }, 'Send to the writer');
    const form = el('form', { class: 'doc-note-form' }, el('p', { class: 'doc-note-label muted' }, 'Comment on this passage of ', el('span', { class: 'mono' }, file)), quote, text, el('div', { class: 'feature-buttons' }, send, this.dismissButton()));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (text.value.trim() === '') {
        return;
      }
      send.disabled = true;
      void this.options.onComment(file, quoted, text.value.trim()).then((accepted) => {
        send.disabled = false;
        if (accepted) {
          setDraft(draftKey, '');
          this.dismiss();
        }
      });
    });
    return form;
  }
}
