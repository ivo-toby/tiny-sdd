import type { InterviewAnswerBody, InterviewQuestionView, InterviewView } from '../../../src/api/interview-contract.js';
import { answerInterview, interviewBusy, interviewStep, redraw } from '../features-controller.js';
import { features, flagOf, setDraft, setFlag } from '../features-store.js';
import { el, mono, present } from '../dom.js';
import { endText, headline, phaseBadge, progressText, tail } from '../interview-model.js';
import { featureButton, textField } from './feature-ui.js';

/** True while a call of this interview is out: its buttons lock together, so an answer cannot be sent twice. */
function locked(view: InterviewView): boolean {
  const prefix = `${interviewBusy(view.id)}:`;
  return [...features.busy].some((label) => label.startsWith(prefix));
}

interface Choice {
  readonly label: string;
  readonly text: string;
  readonly body: InterviewAnswerBody;
  readonly ghost?: boolean;
  readonly onSent: () => void;
}

function choice(view: InterviewView, spec: Choice): HTMLButtonElement {
  const busy = features.busy.has(`${interviewBusy(view.id)}:${spec.label}`);
  const button = featureButton({ label: spec.text, ...(spec.ghost === true ? { ghost: true } : {}) }, () => {
    void answerInterview(view.id, spec.label, spec.body).then((sent) => {
      if (sent) {
        spec.onSent();
      }
    });
  });
  button.classList.add('interview-choice');
  button.disabled = locked(view);
  if (busy) {
    button.setAttribute('aria-busy', 'true');
  }
  return button;
}

function typedAnswer(view: InterviewView, question: InterviewQuestionView, onDone: () => void): HTMLFormElement {
  const key = `iv:${view.id}:text:${String(question.n)}`;
  const field = textField(key, 'input', { 'aria-label': question.structured ? 'Or type your own answer' : 'Your answer', placeholder: question.structured ? 'or type your own answer' : 'type your answer' });
  const submit = el('button', { type: 'submit', class: 'button primary' }, 'Answer');
  submit.disabled = locked(view);
  const form = el('form', { class: 'interview-typed' }, field, submit);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = field.value.trim();
    if (text === '') {
      field.focus();
      return;
    }
    void answerInterview(view.id, `q${String(question.n)}:text`, { question: question.n, text }).then((sent) => {
      if (sent) {
        setDraft(key, '');
        onDone();
      }
    });
  });
  return form;
}

/** The buttons for one question: the suggested answers, "You decide and write it down", and a field for the operator's own words. */
function answerControls(view: InterviewView, question: InterviewQuestionView, onDone: () => void): HTMLElement {
  const options = question.options.map((text, index) => choice(view, { label: `q${String(question.n)}:o${String(index)}`, text, body: { question: question.n, option: index }, onSent: onDone }));
  const decide = choice(view, { label: `q${String(question.n)}:decide`, text: 'You decide and write it down', body: { question: question.n, delegate: true }, ghost: true, onSent: onDone });
  return el('div', { class: 'interview-controls' }, options.length === 0 ? null : el('div', { class: 'interview-options' }, ...options, decide), options.length === 0 ? el('div', { class: 'interview-options' }, decide) : null, typedAnswer(view, question, onDone));
}

function answerLine(view: InterviewView, question: InterviewQuestionView): HTMLElement {
  const { answer } = question;
  const editKey = `iv:${view.id}:edit:${String(question.n)}`;
  const open = flagOf(editKey);
  const change = featureButton({ label: open ? 'Keep it' : 'Change', ghost: true }, () => {
    setFlag(editKey, !open);
    redraw();
  });
  change.classList.add('small');
  change.setAttribute('aria-label', `${open ? 'Keep' : 'Change'} the answer to question ${String(question.n)}`);
  change.setAttribute('aria-expanded', String(open));
  change.disabled = locked(view);
  const said = answer?.kind === 'delegated' ? el('span', { class: 'interview-delegated' }, 'left to the writer') : (answer?.text ?? '');
  return el(
    'li',
    { class: 'interview-answer', 'data-question': String(question.n) },
    el('div', { class: 'interview-answer-row' }, el('span', { class: 'interview-tick', 'aria-hidden': 'true' }, '✓'), el('span', { class: 'interview-q' }, question.text), el('span', { class: 'interview-a' }, ' — ', said), change),
    open ? el('div', { class: 'interview-change' }, el('p', { class: 'muted help' }, 'A new answer drops the questions after this one; the interview continues from here.'), answerControls(view, question, () => {
      setFlag(editKey, false);
    })) : null,
  );
}

function answersSoFar(view: InterviewView): HTMLElement | null {
  const answered = view.questions.filter((question) => question.answer !== null);
  return answered.length === 0 ? null : el('ol', { class: 'interview-answers', 'aria-label': 'Answers so far' }, ...answered.map((question) => answerLine(view, question)));
}

function stepButton(view: InterviewView, step: 'enough' | 'retry' | 'discard', label: string, options: { readonly ghost?: boolean; readonly primary?: boolean } = {}): HTMLButtonElement {
  const button = featureButton({ label, ...(options.ghost === true ? { ghost: true } : {}), ...(options.primary === true ? { primary: true } : {}) }, () => {
    void interviewStep(view.id, step);
  });
  button.disabled = locked(view);
  if (features.busy.has(`${interviewBusy(view.id)}:${step}`)) {
    button.setAttribute('aria-busy', 'true');
  }
  return button;
}

function asking(view: InterviewView): Node[] {
  const open = view.questions.find((question) => question.n === view.current);
  return open === undefined ? [] : [el('p', { class: 'interview-question', 'data-role': 'question' }, open.text), answerControls(view, open, () => undefined)];
}

function body(view: InterviewView): Node[] {
  const { failure } = view;
  switch (view.phase) {
    case 'asking':
      return asking(view);
    case 'thinking':
      return [el('p', { class: 'interview-status', role: 'status' }, el('span', { class: 'pulse', 'aria-hidden': 'true' }), ' The interviewer is looking at the project and thinking of the next question.')];
    case 'failed':
      return [el('p', { class: 'file-error', role: 'alert' }, failure?.message ?? 'The interview failed.', ' ', mono(failure?.code ?? '', 'muted'))];
    case 'finishing':
    case 'created':
      return [el('p', { class: 'interview-status', role: 'status' }, el('span', { class: 'pulse', 'aria-hidden': 'true' }), ' Making the feature and starting its brief.')];
  }
}

function buttons(view: InterviewView): HTMLElement | null {
  const ended = view.end !== null;
  const row = present(
    view.phase === 'failed' ? stepButton(view, 'retry', 'Try again', { primary: true }) : null,
    !ended && (view.phase === 'asking' || view.phase === 'thinking' || view.failedAt === 'turn') ? stepButton(view, 'enough', 'Enough, write the brief', { ghost: true }) : null,
    view.phase === 'finishing' ? null : stepButton(view, 'discard', 'Discard', { ghost: true }),
  );
  return row.length === 0 ? null : el('div', { class: 'feature-buttons interview-buttons' }, ...row);
}

/** One interview in progress: where it stands, the answers so far (each can be changed), the question and the ways to answer it. */
export function interviewCard(view: InterviewView): HTMLElement {
  const badge = phaseBadge(view);
  const end = endText(view);
  const progress = progressText(view);
  return el(
    'section',
    { class: `card feature-card interview${view.phase === 'asking' ? ' feature-turn' : ''}`, 'aria-label': `Interview: ${headline(view.sentence)}`, 'data-interview': view.id, 'data-phase': view.phase },
    el(
      'div',
      { class: 'card-head' },
      el('span', { class: 'section-label mono' }, 'INTERVIEW'),
      el('span', { class: `badge badge-${badge.tone} mono` }, badge.tone === 'live' ? el('span', { class: 'pulse', 'aria-hidden': 'true' }) : null, badge.text),
      progress === null ? null : el('span', { class: 'interview-progress mono' }, progress),
      el('span', { class: 'interview-meta mono muted' }, tail(view)),
    ),
    el('p', { class: 'interview-idea' }, el('span', { class: 'muted' }, 'The idea: '), view.sentence),
    answersSoFar(view),
    end === null ? null : el('p', { class: 'interview-end', role: 'note' }, end),
    ...body(view),
    buttons(view),
  );
}

/** What redraws the interview region: the data, and the toggles and busy labels of the interviews. */
export function interviewsKey(views: readonly InterviewView[]): unknown {
  const flags = [...features.flags].filter(([key]) => key.startsWith('iv:'));
  const busy = [...features.busy].filter((label) => label.startsWith('iv:'));
  return [views, flags, busy];
}

function recordLine(question: InterviewQuestionView): HTMLElement {
  const { answer } = question;
  const said = answer?.kind === 'delegated' ? el('span', { class: 'interview-delegated' }, 'left to the writer') : (answer?.text ?? '');
  return el('li', { class: 'interview-answer' }, el('div', { class: 'interview-answer-row' }, el('span', { class: 'interview-tick', 'aria-hidden': 'true' }, '✓'), el('span', { class: 'interview-q' }, question.text), el('span', { class: 'interview-a' }, ' — ', said)));
}

/** The interview that made a feature, read-only, as a disclosure on the brief: the idea, every question with its answer, and how it ended. */
export function interviewRecord(view: InterviewView, key: string): HTMLElement {
  const flag = `interview-record:${key}`;
  const answered = view.questions.filter((question) => question.answer !== null);
  const end = endText(view);
  const details = el(
    'details',
    { class: 'feature-disclosure doc-interview', ...(flagOf(flag) ? { open: '' } : {}), 'data-slot': 'interview-record' },
    el('summary', {}, 'How this brief came about: an interview', el('span', { class: 'muted mono' }, ` · ${String(answered.length)} answered${view.delegated === 0 ? '' : `, ${String(view.delegated)} left to the writer`}`)),
    el('p', { class: 'interview-idea' }, el('span', { class: 'muted' }, 'The idea: '), view.sentence),
    answered.length === 0 ? el('p', { class: 'muted' }, 'No question was answered.') : el('ol', { class: 'interview-answers', 'aria-label': 'The interview' }, ...answered.map(recordLine)),
    end === null ? null : el('p', { class: 'muted' }, end),
    view.end === null || view.end.open.length === 0 ? null : el('p', { class: 'muted' }, `The interviewer found these unsettled: ${view.end.open.join('; ')}`),
  );
  details.addEventListener('toggle', () => {
    setFlag(flag, details.open);
  });
  return details;
}
