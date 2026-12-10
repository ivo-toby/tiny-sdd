import { el, mono, pillEl } from '../dom.js';
import type { EventRow } from '../run-rows.js';

function lineOf(row: EventRow): HTMLElement {
  const summaryClass = row.tone === 'tool' || row.tone === 'check' ? 'ev-summary mono' : 'ev-summary';
  const detail = row.detail === null ? null : mono(row.detail, 'ev-detail muted');
  return el('div', { class: 'ev-line' }, el('span', { class: summaryClass }, row.summary), detail, row.pill === null ? null : pillEl(row.pill));
}

/** One row; every string of the event is set as text. */
export function rowEl(row: EventRow): HTMLLIElement {
  const line = lineOf(row);
  const body = el('div', { class: 'ev-body' }, line);
  if (row.full !== null) {
    const full = el('pre', { class: 'ev-full' }, row.full);
    full.hidden = true;
    const toggle = el('button', { type: 'button', class: 'ev-more', 'aria-expanded': 'false' }, 'Show more');
    toggle.addEventListener('click', () => {
      const open = full.hidden === true;
      full.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      toggle.textContent = open ? 'Show less' : 'Show more';
    });
    line.append(toggle);
    body.append(full);
  }
  const group = row.group === null ? {} : { 'data-group': row.group };
  return el('li', { class: `ev ev-${row.tone}`, ...group }, el('span', { class: 'ev-time mono muted' }, row.time ?? ''), el('span', { class: 'ev-kind' }, row.label), body);
}
