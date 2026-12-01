import { el, mono, muted } from '../dom.js';
import type { UsageText } from '../format.js';
import type { UsageRow } from '../usage.js';

function cell(label: string, value: UsageText): HTMLTableCellElement {
  if (!value.unknown) {
    return el('td', { class: 'c-num', 'data-label': label }, mono(value.text));
  }
  const known = value.known === null ? null : el('small', { class: 'known' }, value.known);
  const body = el('span', { class: 'unknown', title: 'TinySDD did not receive this number from every source.' }, value.text, known);
  return el('td', { class: 'c-num', 'data-label': label }, body);
}

function rowEl(row: UsageRow, first: boolean): HTMLTableRowElement {
  const accepted = row.accepted === true ? el('span', { class: 'pill pill-ok' }, 'accepted') : null;
  return el(
    'tr',
    {},
    el('td', { class: first ? 'c-feature-name' : 'c-feature-name repeat' }, mono(row.feature), first ? accepted : null),
    el('td', { class: 'c-source' }, muted(row.source)),
    cell('Input', row.input),
    cell('Output', row.output),
    cell('Total', row.total),
  );
}

/** Per feature, what the strong model and the workers used. `unknown` is shown as such, never as zero. */
export function usageTable(rows: readonly UsageRow[]): Node[] {
  if (rows.length === 0) {
    return [muted('No usage is recorded yet.')];
  }
  const head = ['Feature', 'Source', 'Input', 'Output', 'Total'];
  return [
    el(
      'table',
      { class: 'grid usage-table' },
      el('thead', {}, el('tr', {}, ...head.map((name) => el('th', { scope: 'col' }, name)))),
      el('tbody', {}, ...rows.map((row, index) => rowEl(row, rows[index - 1]?.feature !== row.feature))),
    ),
  ];
}
