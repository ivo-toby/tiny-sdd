import type { ConversationItem } from '../../../src/api/conversation-contract.js';
import { el, mono } from '../dom.js';
import { firstCommandLine, runsTinysdd } from '../conversation-model.js';
import { formatElapsed } from '../format.js';

type ToolItem = Extract<ConversationItem, { kind: 'tool' }>;
type TextItem = Extract<ConversationItem, { kind: 'assistant' | 'reasoning' }>;

const CUT_NOTE = 'The agent’s text was cut here because it is very long.';
const NO_OUTPUT = '(no output)';

function note(truncated: boolean): Node | null {
  return truncated ? el('p', { class: 'msg-note muted' }, CUT_NOTE) : null;
}

function textClass(item: TextItem): string {
  return `msg-text${item.streaming ? ' is-streaming' : ''}`;
}

function statusPill(item: ToolItem): HTMLElement {
  if (item.state === 'running') {
    return el('span', { class: 'pill pill-running' }, el('span', { class: 'pulse', 'aria-hidden': 'true' }), 'running');
  }
  return item.isError ? el('span', { class: 'pill pill-blocked' }, 'failed') : el('span', { class: 'pill pill-ok' }, 'ok');
}

function toolLabel(item: ToolItem): string {
  return item.command === null ? item.args : firstCommandLine(item.command);
}

function toolSummary(item: ToolItem): HTMLElement {
  const tinysdd = runsTinysdd(item.command);
  return el(
    'summary',
    { class: 'tool-summary' },
    mono(item.name, 'tool-name'),
    tinysdd && el('span', { class: 'tool-badge' }, 'tinysdd'),
    el('span', { class: 'mono tool-label' }, toolLabel(item)),
    statusPill(item),
    item.durationMs === null ? null : el('span', { class: 'mono muted tool-time' }, formatElapsed(item.durationMs)),
  );
}

function resultBlock(item: ToolItem, result: string): HTMLElement {
  return el('pre', { class: `tool-block tool-result scroll${item.isError ? ' is-error' : ''}` }, result === '' ? NO_OUTPUT : result);
}

function toolBody(item: ToolItem): Node[] {
  const call = item.command ?? item.args;
  return [
    call === '' ? null : el('pre', { class: 'tool-block scroll' }, call),
    item.result === null ? null : resultBlock(item, item.result),
    note(item.truncated),
  ].filter((node): node is HTMLElement => node !== null);
}

function toolNode(item: ToolItem, open: boolean): HTMLElement {
  const details = el('details', { class: 'tool' }, toolSummary(item), ...toolBody(item));
  details.open = open;
  return el('li', { class: `msg msg-tool${runsTinysdd(item.command) ? ' is-tinysdd' : ''}`, 'data-id': item.id }, details);
}

function textNode(item: TextItem): HTMLElement {
  if (item.kind === 'reasoning') {
    return el('li', { class: 'msg msg-reasoning', 'data-id': item.id }, el('details', {}, el('summary', {}, 'Reasoning'), el('p', { class: textClass(item) }, item.text), note(item.truncated)));
  }
  return el('li', { class: 'msg msg-agent', 'data-id': item.id }, el('div', { class: 'msg-who' }, 'Agent'), el('p', { class: textClass(item) }, item.text), note(item.truncated));
}

function openState(previous: HTMLElement | undefined): boolean {
  const details = previous?.querySelector('details');
  return details?.open === true;
}

/** The list item of a conversation item. A rebuilt tool row keeps its open or closed state. */
export function itemNode(item: ConversationItem, previous?: HTMLElement): HTMLElement {
  switch (item.kind) {
    case 'user':
      return el('li', { class: 'msg msg-user', 'data-id': item.id }, el('div', { class: 'msg-who' }, 'You'), el('p', { class: 'msg-text' }, item.text), note(item.truncated));
    case 'assistant':
    case 'reasoning':
      return textNode(item);
    case 'tool':
      return toolNode(item, openState(previous));
    case 'error':
      return el('li', { class: 'msg msg-error', role: 'alert', 'data-id': item.id }, mono(item.code), ' ', item.message);
    case 'notice':
      return el('li', { class: 'msg msg-notice muted', 'data-id': item.id }, item.message);
  }
}

/** Streaming text changes in place, so a selection or a scroll position inside it survives. True when it was patched. */
export function patchItem(node: HTMLElement, previous: ConversationItem, item: ConversationItem): boolean {
  if ((item.kind !== 'assistant' && item.kind !== 'reasoning') || previous.kind !== item.kind) {
    return false;
  }
  const text = node.querySelector('.msg-text');
  if (text === null || node.querySelector('.msg-note') !== null || item.truncated) {
    return false;
  }
  text.textContent = item.text;
  text.className = textClass(item);
  return true;
}
