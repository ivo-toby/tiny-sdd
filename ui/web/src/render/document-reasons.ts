import type { Allowed } from '../../../src/api/feature-contract.js';
import { el, present } from '../dom.js';

/** Why one action is off, as a notice above the buttons. */
export function reasonLine(prefix: string, allowed: Allowed): Node | null {
  return allowed.ok ? null : el('p', { class: 'feature-refusal doc-off' }, el('strong', {}, `${prefix} is off. `), allowed.message, ' ', el('span', { class: 'mono muted' }, allowed.code));
}

/** Refusals that say nothing the page does not already show: a run is working, or an earlier step is not done yet. */
const OBVIOUS = new Set(['FEATURE_BUSY', 'FEATURE_NO_LOOP', 'FEATURE_DOC_LOCKED', 'FEATURE_NOT_RUNNING', 'CHANGE_DOC_NOT_APPROVED', 'CHANGE_DOC_STALE', 'CHANGE_PREVIOUS_NOT_APPROVED']);

export interface Named {
  readonly prefix: string;
  readonly allowed: Allowed;
}

/** The refusals worth a notice: those the operator has to do something about, and each message once. */
export function worthSaying(items: readonly Named[]): Named[] {
  const seen = new Set<string>();
  return items.filter(({ allowed }) => {
    if (allowed.ok || OBVIOUS.has(allowed.code) || seen.has(allowed.message)) {
      return false;
    }
    seen.add(allowed.message);
    return true;
  });
}

export function refusalLines(items: readonly Named[]): Node[] {
  return present(...worthSaying(items).map(({ prefix, allowed }) => reasonLine(prefix, allowed)));
}
