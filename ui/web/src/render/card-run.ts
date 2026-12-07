import type { ActionPlan } from '../actions.js';
import { entryOf, runCard } from '../card-state.js';
import { el } from '../dom.js';

const WORKING = 'Working…';

export type Emphasis = 'primary' | 'quiet' | 'plain';

const CLASS: Readonly<Record<Emphasis, string>> = { primary: 'button turn-button action-button', quiet: 'button small ghost', plain: 'button' };

/** A button that runs the plan of a card at the click; while any action of the card runs, it is disabled. */
export function runPlanOf(card: { readonly projectId: string; readonly cardKey: string }, plan: ActionPlan, emphasis: Emphasis, label: string = plan.label): HTMLButtonElement {
  const { projectId, cardKey } = card;
  const entry = entryOf(projectId, cardKey);
  const busy = entry?.busy !== null && entry?.busy !== undefined;
  const mine = entry?.busy === plan.key;
  const button = el('button', { type: 'button', class: CLASS[emphasis], 'data-key': `${cardKey}:${plan.key}`, ...(mine ? { 'aria-busy': 'true' } : {}) }, mine ? WORKING : label);
  button.disabled = busy;
  button.addEventListener('click', () => {
    void runCard(projectId, cardKey, plan);
  });
  return button;
}
