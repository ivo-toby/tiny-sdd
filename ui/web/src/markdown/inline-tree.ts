import type { Inline } from './ast.js';
import type { Delim, Mark } from './emphasis.js';

/** What the scanner finds, in order. A link opener gets its destination (or a refusal) when its `]` is read. */
export class LinkOpen {
  /** `undefined` while unmatched; `null` for a refused destination. */
  href: string | null | undefined;

  constructor(readonly image: boolean) {}

  resolve(href: string | null): void {
    this.href = href;
  }
}

export type Tok =
  | { readonly k: 'text'; readonly v: string }
  | { readonly k: 'code'; readonly v: string }
  | { readonly k: 'br' }
  | { readonly k: 'delim'; readonly d: Delim }
  | { readonly k: 'lopen'; readonly l: LinkOpen }
  | { readonly k: 'lend' }
  | { readonly k: 'image'; readonly alt: string; readonly src: string };

type FrameKind = Mark | 'link' | 'plain';

interface Frame {
  readonly kind: FrameKind;
  readonly href?: string;
  readonly out: Inline[];
}

function push(out: Inline[], node: Inline): void {
  const last = out.at(-1);
  if (node.t === 'text' && last?.t === 'text') {
    out.splice(-1, 1, { t: 'text', v: last.v + node.v });
  } else {
    out.push(node);
  }
}

function pushAll(out: Inline[], nodes: readonly Inline[]): void {
  for (const node of nodes) {
    push(out, node);
  }
}

function wrap(frame: Frame): readonly Inline[] {
  switch (frame.kind) {
    case 'link':
      return [{ t: 'link', href: frame.href ?? '', c: frame.out }];
    case 'plain':
      return frame.out;
    case 'em':
    case 'strong':
      return [{ t: frame.kind, c: frame.out }];
  }
}

class Tree {
  private readonly frames: Frame[] = [{ kind: 'plain', out: [] }];
  private readonly linkKinds: FrameKind[] = [];

  private top(): Frame {
    return this.frames[this.frames.length - 1] ?? { kind: 'plain', out: [] };
  }

  add(node: Inline): void {
    push(this.top().out, node);
  }

  open(frame: Frame): void {
    this.frames.push(frame);
  }

  openLink(frame: Frame): void {
    this.linkKinds.push(frame.kind);
    this.open(frame);
  }

  closeLink(): void {
    this.close(this.linkKinds.pop() ?? 'link');
  }

  /** Closes the newest frame of `kind`; frames left open above it are flattened into their parent. */
  close(kind: FrameKind): void {
    let at = this.frames.length - 1;
    while (at > 0 && this.frames[at]?.kind !== kind) {
      at -= 1;
    }
    if (at === 0) {
      return;
    }
    while (this.frames.length - 1 > at) {
      this.flatten();
    }
    const frame = this.frames.pop();
    if (frame !== undefined) {
      pushAll(this.top().out, wrap(frame));
    }
  }

  private flatten(): void {
    const frame = this.frames.pop();
    if (frame !== undefined) {
      pushAll(this.top().out, frame.out);
    }
  }

  finish(): Inline[] {
    while (this.frames.length > 1) {
      this.flatten();
    }
    return this.frames[0]?.out ?? [];
  }
}

function addLinkOpen(tree: Tree, link: LinkOpen): void {
  const { href, image } = link;
  if (typeof href === 'string') {
    tree.openLink({ kind: 'link', href, out: [] });
  } else if (href === null) {
    tree.openLink({ kind: 'plain', out: [] });
  } else {
    tree.add({ t: 'text', v: image ? '![' : '[' });
  }
}

function addDelim(tree: Tree, delim: Delim): void {
  for (const mark of delim.closes) {
    tree.close(mark);
  }
  if (delim.remaining > 0) {
    tree.add({ t: 'text', v: delim.ch.repeat(delim.remaining) });
  }
  for (const mark of delim.opens.toReversed()) {
    tree.open({ kind: mark, out: [] });
  }
}

function addTok(tree: Tree, tok: Tok): void {
  switch (tok.k) {
    case 'text':
      tree.add({ t: 'text', v: tok.v });
      return;
    case 'code':
      tree.add({ t: 'code', v: tok.v });
      return;
    case 'br':
      tree.add({ t: 'br' });
      return;
    case 'image':
      tree.add({ t: 'image', alt: tok.alt, src: tok.src });
      return;
    case 'lopen':
      addLinkOpen(tree, tok.l);
      return;
    case 'lend':
      tree.closeLink();
      return;
    case 'delim':
      addDelim(tree, tok.d);
  }
}

/** Turns the token list into nested inline nodes. Matched pairs nest properly, so one pass is enough. */
export function buildInline(toks: readonly Tok[]): Inline[] {
  const tree = new Tree();
  for (const tok of toks) {
    addTok(tree, tok);
  }
  return tree.finish();
}
