import { el } from '../dom.js';
import type { Align, Block, Inline } from './ast.js';
import { parseMarkdown } from './blocks.js';

const LINK_ATTRS = { rel: 'noopener noreferrer', target: '_blank' } as const;

const HEADINGS = ['h3', 'h4', 'h5', 'h6', 'h6', 'h6'] as const;

function inlineNode(node: Inline): Node {
  switch (node.t) {
    case 'text':
      return document.createTextNode(node.v);
    case 'code':
      return el('code', { class: 'md-code' }, node.v);
    case 'br':
      return el('br');
    case 'em':
      return el('em', {}, ...inlineNodes(node.c));
    case 'strong':
      return el('strong', {}, ...inlineNodes(node.c));
    case 'link':
      return el('a', { href: node.href, ...LINK_ATTRS }, ...inlineNodes(node.c));
    case 'image':
      return el('span', { class: 'md-image' }, el('span', { class: 'md-image-label' }, 'image'), ` ${node.alt === '' ? '(no alt text)' : node.alt} `, el('code', { class: 'md-code' }, node.src));
  }
}

export function inlineNodes(nodes: readonly Inline[]): Node[] {
  return nodes.map(inlineNode);
}

function scroller(label: string, child: Node): HTMLElement {
  return el('div', { class: 'md-scroll', tabindex: '0', role: 'region', 'aria-label': label }, child);
}

function cell(tag: 'th' | 'td', content: readonly Inline[], align: Align | undefined): HTMLElement {
  const attrs = align === null || align === undefined ? {} : { class: `md-align-${align}` };
  return el(tag, tag === 'th' ? { scope: 'col', ...attrs } : attrs, ...inlineNodes(content));
}

function table(block: Extract<Block, { t: 'table' }>): Node {
  const head = el('thead', {}, el('tr', {}, ...block.head.map((content, index) => cell('th', content, block.align[index]))));
  const body = el('tbody', {}, ...block.rows.map((row) => el('tr', {}, ...row.map((content, index) => cell('td', content, block.align[index])))));
  return scroller('Table', el('table', { class: 'md-table' }, head, body));
}

/** Tight list items show their paragraphs without the paragraph box. */
function itemNodes(blocks: readonly Block[], tight: boolean): Node[] {
  return blocks.flatMap((block) => (tight && block.t === 'p' ? inlineNodes(block.c) : [blockNode(block)]));
}

function list(block: Extract<Block, { t: 'list' }>): Node {
  const items = block.items.map((item) => el('li', {}, ...itemNodes(item, block.tight)));
  if (!block.ordered) {
    return el('ul', {}, ...items);
  }
  return el('ol', block.start === 1 ? {} : { start: String(block.start) }, ...items);
}

function code(block: Extract<Block, { t: 'code' }>): Node {
  const label = block.lang === '' ? 'Code' : `Code (${block.lang})`;
  return scroller(label, el('pre', { class: 'md-pre' }, el('code', {}, block.text)));
}

function heading(block: Extract<Block, { t: 'heading' }>): Node {
  return el(HEADINGS[block.level - 1] ?? 'h6', { class: `md-h md-h${String(block.level)}` }, ...inlineNodes(block.c));
}

function blockNode(block: Block): Node {
  switch (block.t) {
    case 'heading':
      return heading(block);
    case 'p':
      return el('p', {}, ...inlineNodes(block.c));
    case 'hr':
      return el('hr', { class: 'md-hr' });
    case 'quote':
      return el('blockquote', {}, ...blockNodes(block.c));
    case 'code':
      return code(block);
    case 'table':
      return table(block);
    case 'list':
      return list(block);
  }
}

export function blockNodes(blocks: readonly Block[]): Node[] {
  return blocks.map(blockNode);
}

/** Untrusted Markdown as DOM nodes: text is set as text, links are http(s) or relative, nothing is loaded. */
export function renderMarkdown(text: string): HTMLElement {
  return el('div', { class: 'md' }, ...blockNodes(parseMarkdown(text)));
}
