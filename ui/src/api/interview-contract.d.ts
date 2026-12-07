// The wire shapes of the interview (#259): one sentence becomes a brief. The model asks, the operator answers, the daemon stores it.
// A declaration file, imported with `import type` only. Every text in it came from a model or the operator; the page sets it as text only.

import type { FeatureReason } from './feature-contract.js';

/**
 * `thinking`: a model turn is wanted or runs. `asking`: a question waits for the operator. `failed`: the last step failed (`failure`, `failedAt`);
 * *Try again* repeats it. `finishing`: the interview ended and the daemon makes the feature and starts the brief. `created`: the feature exists
 * (`featureId`); the interview is kept and read from the brief's document view.
 */
export type InterviewPhase = 'thinking' | 'asking' | 'failed' | 'finishing' | 'created';

/** `option`: a suggested answer; `text`: typed; `delegated`: "You decide and write it down" (listed in the brief as a decision left to the writer). */
export type InterviewAnswerKind = 'option' | 'text' | 'delegated';

export interface InterviewAnswerView {
  readonly kind: InterviewAnswerKind;
  /** The answer as the writer is told it; for `delegated` the fixed words of the button. */
  readonly text: string;
  readonly at: string;
}

export interface InterviewQuestionView {
  /** From 1; an answer changed earlier drops every question after it. */
  readonly n: number;
  readonly text: string;
  /** Two to four suggested answers; empty for a plain question (the model's reply did not parse). */
  readonly options: readonly string[];
  /** False when the model's reply did not parse and its text stands in as the question, with the free text field only. */
  readonly structured: boolean;
  /** The model's estimate of the total number of questions; null when it gave none. */
  readonly estimate: number | null;
  readonly answer: InterviewAnswerView | null;
  readonly askedAt: string;
}

/** Why the interview ended: the model said it knows enough, the operator said so, or the maximum was reached. */
export interface InterviewEndView {
  readonly reason: 'done' | 'enough' | 'maximum';
  /** The model's proposed title and id (`done` only); the daemon makes them unique and valid. */
  readonly title: string | null;
  readonly id: string | null;
  readonly summary: string | null;
  /** Points the model says are still unsettled; they go under "Open questions" in the brief. */
  readonly open: readonly string[];
}

export interface InterviewView {
  readonly id: string;
  readonly sentence: string;
  readonly phase: InterviewPhase;
  /** The questions asked, in order; the last has no answer while `phase` is `asking`. */
  readonly questions: readonly InterviewQuestionView[];
  /** `n` of the question that waits, else null. */
  readonly current: number | null;
  /** The header's "question N of about M": `about` is null unless the model gave an estimate. */
  readonly progress: { readonly n: number; readonly about: number | null; readonly max: number } | null;
  readonly maxQuestions: number;
  /** How many answers were left to the writer. */
  readonly delegated: number;
  readonly end: InterviewEndView | null;
  readonly failure: FeatureReason | null;
  /** Which step `failure` belongs to; *Try again* repeats it. */
  readonly failedAt: 'turn' | 'finish' | null;
  /** The feature made from it, once `phase` is `created` (or when the feature exists but its brief did not start yet). */
  readonly featureId: string | null;
  /** The controller model that asks, as `provider/model`; null while it is not configured. */
  readonly model: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** `POST .../interviews/:interview/answer`: exactly one of `option` (index into the question's options), `text` and `delegate`. */
export interface InterviewAnswerBody {
  readonly question: number;
  readonly option?: number;
  readonly text?: string;
  readonly delegate?: true;
}

/** `POST .../features/from-file`: a feature from a brief that exists as a file in the project. */
export interface FeatureFromFileBody {
  readonly title: string;
  readonly file: string;
}
