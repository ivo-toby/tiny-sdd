import type { InterviewView } from '../../src/api/interview-contract.js';
import type { Badge } from './features-model.js';

const HEADLINE_CHARS = 60;

/** The first words of the sentence, for a label. */
export function headline(sentence: string): string {
  const flat = sentence.replaceAll(/\s+/gu, ' ').trim();
  return flat.length <= HEADLINE_CHARS ? flat : `${flat.slice(0, HEADLINE_CHARS)}…`;
}

/** "question 4 of about 6", only when the model gave an estimate; null otherwise. */
export function progressText(view: Pick<InterviewView, 'progress'>): string | null {
  const about = view.progress?.about ?? null;
  return view.progress === null || about === null ? null : `question ${String(view.progress.n)} of about ${String(about)}`;
}

export function phaseBadge(view: Pick<InterviewView, 'phase'>): Badge {
  switch (view.phase) {
    case 'asking':
      return { text: 'YOUR TURN', tone: 'turn' };
    case 'thinking':
      return { text: 'THINKING', tone: 'live' };
    case 'failed':
      return { text: 'FAILED', tone: 'bad' };
    case 'finishing':
    case 'created':
      return { text: 'STARTING', tone: 'live' };
  }
}

/** What ended the interview, in words; null while it goes on. */
export function endText(view: Pick<InterviewView, 'end' | 'maxQuestions'>): string | null {
  switch (view.end?.reason) {
    case undefined:
      return null;
    case 'maximum':
      return `The interview reached its limit of ${String(view.maxQuestions)} questions and ended by itself.`;
    case 'enough':
      return 'You ended the interview early.';
    case 'done':
      return 'The interviewer has what it needs.';
  }
}

/** The right-hand side of the card head: the model that asks, and how many questions it may ask. */
export function tail(view: Pick<InterviewView, 'model' | 'maxQuestions'>): string {
  return [view.model, `at most ${String(view.maxQuestions)} questions`].filter((part): part is string => part !== null).join(' · ');
}
