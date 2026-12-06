import type { FeatureSummary } from '../../../src/api/feature-contract.js';
import { el } from '../dom.js';
import { stageStrip, type StageItem, type StageTone } from '../features-model.js';

const HINT: Readonly<Record<StageTone, string>> = { done: 'done', turn: 'waits for you', live: 'a model works here', current: 'here now', todo: 'not yet' };

function stageEl(item: StageItem): HTMLLIElement {
  const here = item.tone === 'turn' || item.tone === 'live' || item.tone === 'current';
  return el(
    'li',
    { class: `stage stage-${item.tone}`, ...(here ? { 'aria-current': 'step' } : {}) },
    el('span', { class: 'stage-dot', 'aria-hidden': 'true' }),
    item.name,
    el('span', { class: 'visually-hidden' }, ` (${item.skipped ? 'skipped' : HINT[item.tone]})`),
  );
}

/** `idea › brief › design › slices › build › accepted`: where the feature stands, amber where it waits for the operator. */
export function stageStripEl(summary: Pick<FeatureSummary, 'stage' | 'accepted' | 'waits' | 'documents'>): HTMLOListElement {
  return el('ol', { class: 'stage-strip', 'aria-label': 'Stages' }, ...stageStrip(summary).map(stageEl));
}
