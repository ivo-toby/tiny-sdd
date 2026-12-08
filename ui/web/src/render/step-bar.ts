import { el } from '../dom.js';
import { PHASE_LABEL, STEP_DEFS, type Phase, type StepState, type StepStatus } from '../feature-steps.js';
import { featurePath, type FeatureStepName } from '../routes.js';

export interface StepBarInput {
  readonly projectId: string;
  readonly feature: string;
  readonly statuses: readonly StepStatus[];
  /** The step on screen. */
  readonly shown: FeatureStepName;
  /** The step the feature is at. */
  readonly current: FeatureStepName | null;
}

const NBSP = ' ';

function stepEl(input: StepBarInput, status: StepStatus): HTMLElement {
  const { def } = status;
  const isShown = def.name === input.shown;
  const here = def.name === input.current;
  const classes = ['fstep', `fstep-${status.state}`, status.reached ? 'fstep-open' : 'fstep-closed', isShown ? 'fstep-shown' : ''].filter((name) => name !== '');
  const body = [
    el('span', { class: 'fstep-number mono' }, here ? `${String(def.number)} · you are here` : String(def.number)),
    el('b', { class: 'fstep-name' }, def.label),
    el('span', { class: 'fstep-line' }, status.line === '' ? NBSP : status.line),
  ];
  const attrs = { class: classes.join(' '), 'data-step': def.name, 'data-state': status.state };
  if (!status.reached) {
    return el('div', { ...attrs, 'aria-disabled': 'true' }, ...body);
  }
  return el('a', { ...attrs, href: featurePath(input.projectId, input.feature, def.name), ...(isShown ? { 'aria-current': 'step' } : {}) }, ...body);
}

const STATE_OF_PHASE: Readonly<Record<Phase, readonly StepState[]>> = { product: ['done'], build: ['done'] };

function finished(statuses: readonly StepStatus[], phase: Phase): boolean {
  const own = statuses.filter((status) => status.def.phase === phase);
  return own.length > 0 && own.every((status) => STATE_OF_PHASE[phase].includes(status.state));
}

/** The six steps in two groups, PRODUCT 1 to 4 and BUILD 5 and 6. A step the feature has reached is a link; the others cannot be opened. */
export function stepBarEl(input: StepBarInput): HTMLElement {
  const groups = (['product', 'build'] as const).map((phase) => {
    const own = input.statuses.filter((status) => status.def.phase === phase);
    const caption = `${PHASE_LABEL[phase]}${finished(input.statuses, phase) ? ' ✓' : ''}`;
    return el('div', { class: `step-group step-group-${phase}` }, el('span', { class: `step-group-cap mono cap-${phase}` }, caption), el('div', { class: 'step-list' }, ...own.map((status) => stepEl(input, status))));
  });
  return el('nav', { class: 'step-bar', 'aria-label': 'Steps of this feature' }, ...groups);
}

/** Statuses of the six steps for a page that has no feature behind it (an interview): only the first is reached. */
export function ideaStatuses(line: string): StepStatus[] {
  return STEP_DEFS.map((def) => ({ def, state: def.name === 'idea' ? 'turn' : 'todo', reached: false, line: def.name === 'idea' ? line : '' }));
}
