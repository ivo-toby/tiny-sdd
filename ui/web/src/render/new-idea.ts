import { createFromFile, redraw, startInterview } from '../features-controller.js';
import { draftOf, features, flagOf, setDraft, setFlag } from '../features-store.js';
import { el, mono } from '../dom.js';
import { Region } from '../region.js';
import { featureButton, textField } from './feature-ui.js';
import { attachSuggestions } from './suggest-list.js';

export interface NewIdea {
  readonly root: HTMLElement;
  /** Follows the list: the refusal that applies, the busy buttons, the brief form of the project. */
  update(projectId: string): void;
}

const SENTENCE = 'new:sentence';
const TITLE = 'new:brief-title';
const FILE = 'new:brief-file';
const OPEN = 'new:brief-open';

/** "I have a brief already": a title and the path of a file of the project, with the same file suggestions the review notes field has. */
function briefForm(projectId: string): HTMLFormElement {
  const title = textField(TITLE, 'input', { 'aria-label': 'Title of the feature', placeholder: 'Notifications for new reviews' });
  const file = textField(FILE, 'input', { 'aria-label': 'Path of the file in the project', placeholder: 'docs/notify-brief.md', class: 'mono' });
  const submit = featureButton({ label: 'Create feature', busy: 'from-file', primary: true }, () => undefined);
  submit.type = 'submit';
  const cancel = featureButton({ label: 'Cancel', ghost: true }, () => {
    setFlag(OPEN, false);
    redraw();
  });
  const choices = attachSuggestions({
    projectId,
    taskId: null,
    id: 'suggest-brief-file',
    control: file,
    onChoose: (path) => {
      setDraft(FILE, path);
    },
  });
  const form = el(
    'form',
    { class: 'brief-form' },
    el('p', { class: 'muted help' }, 'The file becomes the text of what the new feature does, as it is. You then have it checked, or approve it.'),
    el('label', { class: 'feature-field' }, el('span', { class: 'field-label' }, 'Title'), title),
    el('div', { class: 'feature-field brief-file' }, el('label', { class: 'field-label' }, 'File in the project', file), ...choices),
    el('div', { class: 'feature-buttons' }, submit, cancel),
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void createFromFile(draftOf(TITLE), draftOf(FILE)).then((made) => {
      if (made) {
        setDraft(TITLE, '');
        setDraft(FILE, '');
        setFlag(OPEN, false);
        redraw();
      }
    });
  });
  return form;
}

/** The card above the features: one sentence and "Start interview", or a brief that exists already. */
export function createNewIdea(): NewIdea {
  const sentence = textField(SENTENCE, 'input', { 'aria-label': 'Your idea in one sentence', placeholder: 'One sentence, for example: export the list as a CSV file', class: 'idea-input' });
  const start = el('button', { type: 'submit', class: 'button primary' }, 'Start a feature');
  const brief = el('button', { type: 'button', class: 'button ghost', 'aria-expanded': 'false' }, 'I have it written down already…');
  brief.addEventListener('click', () => {
    setFlag(OPEN, !flagOf(OPEN));
    redraw();
  });
  const form = el('form', { class: 'idea-form' }, sentence, start, brief);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void startInterview(sentence.value).then((started) => {
      if (started) {
        setDraft(SENTENCE, '');
        sentence.value = '';
      }
    });
  });
  const refusal = new Region(el('div', { class: 'idea-refusal' }));
  const help = el('p', { class: 'muted help' }, 'One sentence is enough. You get a few questions, one at a time.');
  const slot = new Region(el('div', { class: 'brief-slot' }));
  const root = el(
    'section',
    { class: 'card feature-card feature-new', 'aria-label': 'New idea', 'data-slot': 'new-idea' },
    el('h2', { class: 'section-label mono' }, 'WHAT DO YOU WANT NEXT?'),
    form,
    refusal.root,
    help,
    slot.root,
  );
  return {
    root,
    update(projectId) {
      const problem = features.list.data?.settings.problem ?? null;
      const open = flagOf(OPEN);
      start.disabled = problem !== null || features.busy.has('interview-start');
      start.title = problem === null ? '' : problem.message;
      start.textContent = features.busy.has('interview-start') ? 'Working…' : 'Start a feature';
      brief.setAttribute('aria-expanded', String(open));
      if (sentence.value !== draftOf(SENTENCE)) {
        sentence.value = draftOf(SENTENCE);
      }
      const most = features.list.data?.settings.maxQuestions;
      help.textContent = most === undefined ? 'One sentence is enough. You get a few questions, one at a time.' : `One sentence is enough. You get at most ${String(most)} questions, one at a time.`;
      refusal.set(problem, () => (problem === null ? [] : [el('p', { class: 'feature-problem', role: 'status' }, `A feature cannot be started yet: ${problem.message} `, mono(problem.code, 'muted'))]));
      slot.set([projectId, open], () => (open ? [briefForm(projectId)] : []));
    },
  };
}
