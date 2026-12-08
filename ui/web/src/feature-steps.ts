import type { DocName, FeatureDetail, FeatureSummary } from '../../src/api/feature-contract.js';
import type { InterviewView } from '../../src/api/interview-contract.js';
import { plural } from './format.js';
import type { FeatureParts } from './feature-parts.js';
import { FEATURE_STEPS, type FeatureStepName } from './routes.js';

export type Phase = 'product' | 'build';

export interface StepDef {
  readonly name: FeatureStepName;
  readonly number: number;
  /** The words of the page; the CLI's names stay in the address and in the technical details. */
  readonly label: string;
  readonly phase: Phase;
}

export const STEP_DEFS: readonly StepDef[] = [
  { name: 'idea', number: 1, label: 'The idea', phase: 'product' },
  { name: 'brief', number: 2, label: 'What it does', phase: 'product' },
  { name: 'design', number: 3, label: 'How it is built', phase: 'product' },
  { name: 'slices', number: 4, label: 'The parts', phase: 'product' },
  { name: 'build', number: 5, label: 'Building', phase: 'build' },
  { name: 'accepted', number: 6, label: 'Done', phase: 'build' },
];

export const PHASE_LABEL: Readonly<Record<Phase, string>> = { product: 'PRODUCT', build: 'BUILD' };
export const PHASE_NOTE: Readonly<Record<Phase, string>> = { product: 'you and the model work out what it must be', build: 'worker and reviewer make it' };

export function stepDef(name: FeatureStepName): StepDef {
  const found = STEP_DEFS.find((step) => step.name === name);
  if (found === undefined) {
    throw new Error(`unknown step ${name}`);
  }
  return found;
}

export function stepIndex(name: FeatureStepName): number {
  return FEATURE_STEPS.indexOf(name);
}

export const DOC_OF_STEP: Readonly<Partial<Record<FeatureStepName, DocName>>> = { brief: 'brief', design: 'design', slices: 'slices' };

export function isDocStep(step: FeatureStepName): boolean {
  return Object.hasOwn(DOC_OF_STEP, step);
}

/**
 * The step a feature is at. The CLI's stage `idea` means no brief file exists yet; that is the brief's start panel, so it is step 2 ("What it
 * does"): step 1 is the interview, and a feature made by hand has none. A stage this page does not know gives null.
 */
export function currentStepOf(feature: Pick<FeatureSummary, 'stage' | 'accepted'>): FeatureStepName | null {
  if (feature.accepted) {
    return 'accepted';
  }
  if (feature.stage === 'idea') {
    return 'brief';
  }
  return FEATURE_STEPS.find((step) => step === feature.stage) ?? null;
}

/** A step is open to the reader when the feature has reached it. */
export function isReached(step: FeatureStepName, current: FeatureStepName): boolean {
  return stepIndex(step) <= stepIndex(current);
}

/** The lane of a feature on the board: its phase and step. */
export function phaseOf(step: FeatureStepName): Phase {
  return stepDef(step).phase;
}

export type StepState = 'done' | 'turn' | 'live' | 'now' | 'todo';

export interface StepStatus {
  readonly def: StepDef;
  readonly state: StepState;
  readonly reached: boolean;
  /** The one line under the step's name; empty for a step that is not reached. */
  readonly line: string;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `28 Nov`, in the viewer's time zone; the input when it is not a date. */
export function shortDate(iso: string): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) {
    return iso;
  }
  const date = new Date(time);
  return `${String(date.getDate())} ${SHORT_MONTHS[date.getMonth()] ?? ''}`.trim();
}

function answered(interview: InterviewView | null): number {
  return interview === null ? 0 : interview.questions.filter((question) => question.answer !== null).length;
}

function ideaLine(interview: InterviewView | null): string {
  return interview === null ? 'no interview' : plural(answered(interview), 'answer');
}

type Decisions = FeatureDetail['decisions'];

function approvedLine(doc: DocName, decisions: Decisions | null): string | null {
  const record = decisions?.[doc];
  if (record?.skip !== null && record?.skip !== undefined) {
    return 'skipped';
  }
  return record?.approval === null || record?.approval === undefined ? null : `approved ${shortDate(record.approval.at)}`;
}

function waitLine(waits: FeatureSummary['waits']): string | null {
  if (waits.who === 'writer') {
    return 'being written';
  }
  if (waits.who === 'reviewer') {
    return 'being checked';
  }
  if (waits.who !== 'operator') {
    return null;
  }
  if (waits.step === 'approve') {
    return 'waits for you';
  }
  return OPERATOR_STOPS.has(waits.step) ? 'needs you' : null;
}

const OPERATOR_STOPS: ReadonlySet<string> = new Set(['limit', 'failed', 'stopped']);

function openLine(summary: FeatureSummary, doc: DocName): string {
  const state = summary.documents?.[doc].state ?? 'missing';
  const waiting = waitLine(summary.waits);
  if (waiting !== null) {
    return waiting;
  }
  if (state === 'stale') {
    return 'changed after approval';
  }
  return state === 'missing' ? 'not written yet' : 'a draft';
}

function docLine(summary: FeatureSummary, doc: DocName, decisions: Decisions | null, parts: number | null): string {
  const settled = approvedLine(doc, decisions);
  const state = summary.documents?.[doc].state;
  const done = settled ?? (state === 'approved' ? 'approved' : null);
  if (doc === 'slices' && parts !== null && parts > 0) {
    return done === null ? plural(parts, 'part') : `${plural(parts, 'part')} · ${done}`;
  }
  return done ?? openLine(summary, doc);
}

export interface StepInput {
  readonly summary: FeatureSummary;
  readonly detail: FeatureDetail | null;
  readonly parts: FeatureParts;
  /** A feature that only its tasks know: it has no texts to open. */
  readonly legacy?: boolean;
}

function buildLine(parts: FeatureParts): string {
  if (parts.total === 0) {
    return 'no parts yet';
  }
  const done = `${String(parts.built)} of ${String(parts.total)}`;
  return parts.waitingCount === 0 ? done : `${done} · ${String(parts.waitingCount)} waits for you`;
}

function buildState(parts: FeatureParts): StepState {
  if (parts.waitingCount > 0) {
    return 'turn';
  }
  return parts.live.length > 0 ? 'live' : 'now';
}

function stateOf(def: StepDef, current: FeatureStepName | null, input: StepInput): StepState {
  const { summary } = input;
  if (current === null || stepIndex(def.name) > stepIndex(current)) {
    return 'todo';
  }
  if (def.name !== current) {
    return 'done';
  }
  if (current === 'accepted') {
    return 'done';
  }
  if (current === 'build') {
    return buildState(input.parts);
  }
  switch (summary.waits.who) {
    case 'operator':
      return 'turn';
    case 'writer':
    case 'reviewer':
      return 'live';
    case 'nobody':
      return 'now';
  }
}

function acceptedLine(detail: FeatureDetail | null): string {
  const accepted = detail?.acceptance;
  return accepted === null || accepted === undefined ? '' : `accepted ${shortDate(accepted.at)}`;
}

function documentLine(doc: DocName, input: StepInput): string {
  const { summary, detail } = input;
  return docLine(summary, doc, detail?.decisions ?? null, detail === null ? null : detail.registration.expected.length);
}

function lineOf(def: StepDef, input: StepInput): string {
  const { detail, parts } = input;
  switch (def.name) {
    case 'idea':
      return ideaLine(detail?.interview ?? null);
    case 'brief':
    case 'design':
    case 'slices':
      return documentLine(def.name, input);
    case 'build':
      return buildLine(parts);
    case 'accepted':
      return acceptedLine(detail);
  }
}

/** The six steps of a feature with where it stands: a state for the bar and one line each; a step that is not reached has no line. */
export function stepStatuses(input: StepInput): StepStatus[] {
  const current = currentStepOf(input.summary);
  return STEP_DEFS.map((def) => {
    const reached = current !== null && isReached(def.name, current);
    const unwritten = input.legacy === true && stepIndex(def.name) < stepIndex('build');
    if (unwritten) {
      return { def, state: reached ? ('done' as const) : ('todo' as const), reached: false, line: reached ? 'made outside this page' : '' };
    }
    return { def, state: stateOf(def, current, input), reached, line: reached ? lineOf(def, input) : '' };
  });
}
