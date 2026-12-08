import type { DocName, FeatureInboxItem } from '../../src/api/feature-contract.js';
import type { InterviewView } from '../../src/api/interview-contract.js';
import type { StepModel } from './stage-model.js';

/** The words of a card for a document of the document loop that waits for the operator. */
export interface DocumentCardText {
  readonly heading: string;
  /** What it is, in one sentence. */
  readonly what: string;
  /** What the button does. */
  readonly button: string;
  /** What follows. */
  readonly follows: string;
  readonly steps: readonly StepModel[];
}

const READ_BUTTON = 'Read it and decide';

type Place = DocName | 'idea' | 'build' | 'done';

const STAGES: readonly { readonly place: Place; readonly who: string; readonly what: string }[] = [
  { place: 'idea', who: 'You', what: 'The idea' },
  { place: 'brief', who: 'You read', what: 'What it does' },
  { place: 'design', who: 'You read', what: 'How it is built' },
  { place: 'slices', who: 'You read', what: 'The parts' },
  { place: 'build', who: 'Worker', what: 'Building' },
  { place: 'done', who: 'You', what: 'Done' },
];

function stateAt(index: number, at: number): StepModel['state'] {
  if (index === at) {
    return 'now';
  }
  return index < at ? 'done' : 'todo';
}

function stagesAt(current: Place): StepModel[] {
  const at = STAGES.findIndex((stage) => stage.place === current);
  return STAGES.map((stage, index) => ({
    id: stage.place,
    number: index + 1,
    who: stage.who,
    what: stage.what,
    state: stateAt(index, at),
    detail: null,
  }));
}

/** The step a text is, as the page names it everywhere: its number and its words. */
const STEP_OF: Readonly<Record<DocName, { readonly number: number; readonly label: string }>> = {
  brief: { number: 2, label: 'What it does' },
  design: { number: 3, label: 'How it is built' },
  slices: { number: 4, label: 'The parts' },
};

const NEXT: Readonly<Record<DocName, string>> = {
  brief: 'Once you approve it, how it is built gets written and checked.',
  design: 'Once you approve it, the parts get written and checked.',
  slices: 'Once you approve them, they become parts that are built one by one, and you say go for each.',
};

function docOf(item: FeatureInboxItem): DocName {
  return item.doc ?? 'brief';
}

interface Names {
  readonly doc: DocName;
  readonly item: FeatureInboxItem;
}

type Words = Omit<DocumentCardText, 'steps'>;

function approveFollows(item: FeatureInboxItem): string {
  return item.doc === null ? 'Approving it moves the feature on.' : NEXT[item.doc];
}

function openStep(doc: DocName): string {
  const { number, label } = STEP_OF[doc];
  return `Open step ${String(number)}: ${label}`;
}

const WORDS: Readonly<Record<FeatureInboxItem['kind'], (names: Names) => Words>> = {
  start: ({ doc }) => ({ heading: `${STEP_OF[doc].label} is not written yet`, what: 'The feature has started, but this step has no text yet.', button: openStep(doc), follows: 'It gets written and checked. Then it comes back here for you to read.' }),
  approve: ({ doc, item }) => ({ heading: `${STEP_OF[doc].label} waits for you to read`, what: 'It is written and checked, and nothing serious is left to fix.', button: READ_BUTTON, follows: approveFollows(item) }),
  limit: ({ doc }) => ({ heading: `${STEP_OF[doc].label} still has open points after the checks`, what: 'It was checked as often as you allowed and still has points to fix.', button: READ_BUTTON, follows: 'You decide: approve it as it is, comment on a passage, or have it checked again.' }),
  failed: ({ doc }) => ({ heading: `${STEP_OF[doc].label}: writing stopped with an error`, what: 'The writing or the check stopped with an error.', button: openStep(doc), follows: 'The page says what went wrong and lets you try again.' }),
  stopped: ({ doc }) => ({ heading: `${STEP_OF[doc].label}: writing was stopped`, what: 'Someone stopped the writing or the check before it finished.', button: openStep(doc), follows: 'The page lets you try again.' }),
  register: () => ({ heading: 'The parts are approved and can be created', what: 'Everything is approved. The list of parts is ready to become parts of the project.', button: openStep('slices'), follows: 'Each one becomes a part you say go for.' }),
  proposal: ({ doc }) => ({ heading: `${STEP_OF[doc].label}: a suggested change waits for you`, what: 'The writer suggested new words for a passage you commented on.', button: READ_BUTTON, follows: 'Use the new text or not. Nothing changes until you decide.' }),
};

/** The heading, the sentence, the button and what follows, per kind of waiting document. */
export function documentText(item: FeatureInboxItem): DocumentCardText {
  const steps = stagesAt(item.kind === 'register' ? 'slices' : docOf(item));
  return { ...WORDS[item.kind]({ doc: docOf(item), item }), steps };
}

/** What an interview card says: the question, what the answers so far are worth, and what follows. */
export function interviewText(view: InterviewView, name: string): DocumentCardText {
  const open = view.questions.find((question) => question.n === view.current);
  const answered = view.questions.filter((question) => question.answer !== null).length;
  return {
    heading: `${name}: a question waits for your answer`,
    what: open === undefined ? 'The interviewer has a question for you.' : open.text,
    button: 'Answer the question',
    follows: answered === 0 ? 'The next question comes after your answer. At the end, the feature is made and its text is written.' : `${String(answered)} answered so far. The next question comes after your answer; at the end, the feature is made and its text is written.`,
    steps: stagesAt('idea'),
  };
}
