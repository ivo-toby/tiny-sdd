import type { InterviewPhase, InterviewView } from '../api/interview-contract.js';
import { reasonView } from './model.js';
import type { InterviewPhaseName, StoredInterview, StoredQuestion } from './interview-store.js';

const PHASE: Readonly<Record<InterviewPhaseName, InterviewPhase>> = { turn: 'thinking', question: 'asking', failed: 'failed', finishing: 'finishing', created: 'created' };

export function answeredCount(interview: Pick<StoredInterview, 'questions'>): number {
  return interview.questions.filter((question) => question.answer !== null).length;
}

/** The question that waits for an answer: the last one, when it has none. */
export function openQuestion(interview: Pick<StoredInterview, 'questions'>): StoredQuestion | undefined {
  const last = interview.questions.at(-1);
  return last?.answer === null ? last : undefined;
}

function progressOf(interview: StoredInterview, max: number): InterviewView['progress'] {
  const open = openQuestion(interview);
  if (open === undefined || interview.phase !== 'question') {
    return null;
  }
  return { n: open.n, about: open.estimate === null ? null : Math.max(open.estimate, open.n), max };
}

export function interviewView(interview: StoredInterview, max: number): InterviewView {
  return {
    id: interview.id,
    sentence: interview.sentence,
    phase: PHASE[interview.phase],
    questions: interview.questions,
    current: openQuestion(interview)?.n ?? null,
    progress: progressOf(interview, max),
    maxQuestions: max,
    delegated: interview.questions.filter((question) => question.answer?.kind === 'delegated').length,
    end: interview.end,
    failure: reasonView(interview.failure),
    failedAt: interview.failedAt,
    featureId: interview.featureId,
    model: interview.model,
    createdAt: interview.createdAt,
    updatedAt: interview.updatedAt,
  };
}

const TITLE_CHARS = 80;

/** A title from the sentence, for an interview that ended without the model proposing one. */
export function titleFromSentence(sentence: string): string {
  const flat = sentence.replaceAll(/\s+/gu, ' ').trim();
  if (flat.length <= TITLE_CHARS) {
    return flat;
  }
  const cut = flat.slice(0, TITLE_CHARS);
  const space = cut.lastIndexOf(' ');
  return `${(space > TITLE_CHARS / 2 ? cut.slice(0, space) : cut).replaceAll(/[\s.,;:]+$/gu, '')}…`;
}
