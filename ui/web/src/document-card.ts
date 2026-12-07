import type { DocName, FeatureInboxItem } from '../../src/api/feature-contract.js';
import { docTitle } from './features-model.js';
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

const STAGES: readonly { readonly doc: DocName | 'parts'; readonly who: string; readonly what: string }[] = [
  { doc: 'brief', who: 'Brief', what: 'What it is for' },
  { doc: 'design', who: 'Design', what: 'How it will work' },
  { doc: 'slices', who: 'Slices', what: 'Cut into parts' },
  { doc: 'parts', who: 'Parts', what: 'Built one by one' },
];

function stagesAt(current: DocName | 'parts'): StepModel[] {
  const at = STAGES.findIndex((stage) => stage.doc === current);
  return STAGES.map((stage, index) => ({
    id: stage.doc,
    number: index + 1,
    who: stage.who,
    what: stage.what,
    state: index === at ? 'now' : index < at ? 'done' : 'todo',
    detail: null,
  }));
}

const NEXT: Readonly<Record<DocName, string>> = {
  brief: 'Once you approve it, the design is written and checked by a second model.',
  design: 'Once you approve it, the slices are written and checked by a second model.',
  slices: 'Once you approve them, the slices become parts that are built one by one, and you say go for each.',
};

function docOf(item: FeatureInboxItem): string {
  return item.doc === null ? 'next document' : docTitle(item.doc).toLowerCase();
}

/** The heading, the sentence, the button and what follows, per kind of waiting document. */
export function documentText(item: FeatureInboxItem): DocumentCardText {
  const name = item.title ?? item.feature;
  const doc = docOf(item);
  const steps = stagesAt(item.kind === 'register' ? 'parts' : (item.doc ?? 'brief'));
  switch (item.kind) {
    case 'start':
      return { heading: `${name}: the next document can be written`, what: 'A change has been started, but its next document does not exist yet.', button: 'Open the feature', follows: 'A writer model drafts it and a second model reviews it. It comes back here for your approval.', steps };
    case 'approve':
      return { heading: `${name}: the ${doc} is ready for your approval`, what: `A writer model wrote the ${doc} and a second model found nothing left to fix.`, button: `Read the ${doc} and decide`, follows: item.doc === null ? 'Approving it moves the change on.' : NEXT[item.doc], steps };
    case 'limit':
      return { heading: `${name}: the ${doc} did not come out clean in the rounds allowed`, what: `The writer and the reviewer kept finding things to fix in the ${doc}, and the round limit was reached.`, button: `Read the ${doc} and decide`, follows: 'You decide: approve it as it is, comment on a passage, or let the writer try again.', steps };
    case 'failed':
      return { heading: `${name}: a run on the ${doc} failed`, what: `The writing or the review of the ${doc} stopped with an error.`, button: `Open the ${doc}`, follows: 'The document shows what went wrong and lets you start the run again.', steps };
    case 'stopped':
      return { heading: `${name}: a run on the ${doc} was stopped`, what: `Someone stopped the writing or the review of the ${doc} before it finished.`, button: `Open the ${doc}`, follows: 'The document lets you start the run again.', steps };
    case 'register':
      return { heading: `${name}: the slices are approved, the parts can be created`, what: 'Every document of the change is approved. The slices are ready to become parts of the project.', button: 'Open the feature', follows: 'Each slice becomes a part on the board, and you say go for each one.', steps };
    case 'proposal':
      return { heading: `${name}: a proposed change to the ${doc} waits for your decision`, what: `The writer suggested a replacement for a passage of the ${doc} that you commented on.`, button: `Read the ${doc} and decide`, follows: 'Take it or reject it. Nothing changes until you decide.', steps };
  }
}
