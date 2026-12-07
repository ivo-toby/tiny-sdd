import type { FeatureCreated } from '../api/feature-contract.js';
import type { InterviewAnswerBody, InterviewView } from '../api/interview-contract.js';
import type { LoopProject } from '../review/ports.js';
import { fail, ok, type Err, type Result } from '../result.js';
import { noProject, type Core } from './core.js';
import { MAX_DOC_FILE_BYTES, writeIfMissing } from './docs.js';
import { baseId, makeChange } from './interview-create.js';
import { answeredCount, interviewView } from './interview-model.js';
import { DELEGATED_TEXT } from './interview-prompt.js';
import { endInterview, supportRefusal } from './interview-step.js';
import { isInterviewId, newInterview, newInterviewId, type StoredAnswer, type StoredInterview } from './interview-store.js';
import { readProjectFile } from '../api/task-files.js';
import { modelName, resolveFeatureSettings } from './settings.js';

const MAX_SENTENCE = 4000;
const MAX_ANSWER = 4000;

export function noInterview(id: string): Err {
  return fail('INTERVIEW_NOT_FOUND', `The project has no interview "${id}".`);
}

function notPossible(message: string): Err {
  return fail('INTERVIEW_NOT_POSSIBLE', message);
}

function maxOf(core: Core, project: LoopProject): number {
  return resolveFeatureSettings(core.deps, project).review.maxQuestions;
}

/** The project, then the CLI's support: the refusal an old CLI gets before the operator types anything. */
async function readyProject(core: Core, projectId: string): Promise<Result<LoopProject>> {
  const project = core.deps.projects.get(projectId);
  if (project === undefined) {
    return noProject();
  }
  const refused = await supportRefusal(core, project);
  return refused === undefined ? ok(project) : { ok: false, error: refused };
}

interface Found {
  readonly project: LoopProject;
  readonly interview: StoredInterview;
}

function find(core: Core, projectId: string, id: string): Result<Found> {
  const project = core.deps.projects.get(projectId);
  if (project === undefined) {
    return noProject();
  }
  const interview = isInterviewId(id) ? core.interview(projectId, id) : undefined;
  return interview === undefined ? noInterview(id) : ok({ project, interview });
}

function viewOf(core: Core, project: LoopProject, interview: StoredInterview): InterviewView {
  return interviewView(interview, maxOf(core, project));
}

/** Every interview that has not made its feature yet, oldest first. */
export function inProgress(core: Core, project: LoopProject): InterviewView[] {
  return core
    .interviews(project.ref.id)
    .filter((interview) => interview.phase !== 'created')
    .toSorted((a, b) => `${a.createdAt}${a.id}`.localeCompare(`${b.createdAt}${b.id}`))
    .map((interview) => viewOf(core, project, interview));
}

/** The interview that made a feature, if any. */
export function interviewOfFeature(core: Core, project: LoopProject, featureId: string): InterviewView | null {
  const found = core.interviews(project.ref.id).find((interview) => interview.phase === 'created' && interview.featureId === featureId);
  return found === undefined ? null : viewOf(core, project, found);
}

function wake(core: Core, project: LoopProject): void {
  project.announce('features');
  core.request(project.ref.id);
}

/** Starts an interview on one sentence. Refused before anything is stored when the CLI is too old or the writer cannot run. */
export async function startInterview(core: Core, request: { readonly projectId: string; readonly sentence: string }): Promise<Result<InterviewView>> {
  const ready = await readyProject(core, request.projectId);
  if (!ready.ok) {
    return ready;
  }
  const sentence = request.sentence.trim();
  if (sentence === '' || sentence.length > MAX_SENTENCE) {
    return fail('INVALID_BODY', `Send "sentence": the idea, at most ${String(MAX_SENTENCE)} characters.`);
  }
  const settings = resolveFeatureSettings(core.deps, ready.value);
  if (settings.problem !== null) {
    return fail(settings.problem.code, settings.problem.message);
  }
  const model = settings.controller.ok ? modelName(settings.controller.value) : null;
  const saved = core.putInterview(newInterview({ id: newInterviewId(), projectId: request.projectId, sentence, model, now: core.deps.now().toISOString() }));
  wake(core, ready.value);
  return ok(viewOf(core, ready.value, saved));
}

function answerOf(question: { readonly options: readonly string[] }, body: InterviewAnswerBody, now: string): Result<StoredAnswer> {
  if (body.delegate === true) {
    return ok({ kind: 'delegated', text: DELEGATED_TEXT, at: now });
  }
  if (body.option !== undefined) {
    const chosen = question.options[body.option];
    return chosen === undefined ? notPossible('The question has no such suggested answer.') : ok({ kind: 'option', text: chosen, at: now });
  }
  const text = body.text?.trim() ?? '';
  return text === '' || text.length > MAX_ANSWER ? fail('INVALID_BODY', `An answer is text of at most ${String(MAX_ANSWER)} characters.`) : ok({ kind: 'text', text, at: now });
}

function sameAnswer(left: StoredAnswer | null, right: StoredAnswer): boolean {
  return left !== null && left.kind === right.kind && left.text === right.text;
}

/** An answer closes the question; at the maximum the interview ends by itself, else the model is asked for the next one. */
function afterAnswer(interview: StoredInterview, max: number): StoredInterview {
  const next = { ...interview, failure: null, failedAt: null, attempts: 0 };
  return answeredCount(next) >= max ? endInterview(next, { reason: 'maximum', title: null, id: null, summary: null, open: [] }) : { ...next, phase: 'turn', end: null };
}

/**
 * Answers the open question, or changes an answer given earlier: then every question after it is dropped, a turn of the model that is
 * running for them is stopped, and the interview continues from there.
 */
export async function answerInterview(core: Core, target: { readonly projectId: string; readonly interviewId: string }, body: InterviewAnswerBody): Promise<Result<InterviewView>> {
  const found = find(core, target.projectId, target.interviewId);
  if (!found.ok) {
    return found;
  }
  const { project, interview } = found.value;
  const refused = answerRefusal(interview);
  if (refused !== undefined) {
    return refused;
  }
  const asked = interview.questions.find((item) => item.n === body.question);
  if (asked === undefined) {
    return notPossible(`The interview has no question ${String(body.question)}.`);
  }
  if (asked.answer === null && interview.phase !== 'question') {
    return notPossible('That question is not waiting for an answer.');
  }
  const answer = answerOf(asked, body, core.deps.now().toISOString());
  if (!answer.ok) {
    return answer;
  }
  if (sameAnswer(asked.answer, answer.value)) {
    return ok(viewOf(core, project, interview));
  }
  const kept = interview.questions.filter((item) => item.n <= asked.n).map((item) => (item.n === asked.n ? { ...item, answer: answer.value } : item));
  const next = afterAnswer({ ...interview, questions: kept, generation: asked.answer === null ? interview.generation : interview.generation + 1 }, maxOf(core, project));
  const saved = core.putInterview(next);
  await core.interviewRun(project.ref.id, interview.id)?.stop();
  wake(core, project);
  return ok(viewOf(core, project, saved));
}

function answerRefusal(interview: StoredInterview): Err | undefined {
  if (interview.phase === 'created') {
    return notPossible('The interview is over: its feature exists.');
  }
  if (interview.phase === 'finishing' || interview.failedAt === 'finish') {
    return notPossible('The interview has ended and the feature is being made. Try again, or discard it.');
  }
  return undefined;
}

/** "Enough, write the brief": ends the interview with what there is; a turn that runs is stopped and a question that waits is dropped. */
export async function enoughInterview(core: Core, target: { readonly projectId: string; readonly interviewId: string }): Promise<Result<InterviewView>> {
  const found = find(core, target.projectId, target.interviewId);
  if (!found.ok) {
    return found;
  }
  const { project, interview } = found.value;
  const refused = answerRefusal(interview);
  if (refused !== undefined) {
    return refused;
  }
  const saved = core.putInterview(endInterview({ ...interview, generation: interview.generation + 1 }, { reason: 'enough', title: null, id: null, summary: null, open: [] }));
  await core.interviewRun(project.ref.id, interview.id)?.stop();
  wake(core, project);
  return ok(viewOf(core, project, saved));
}

/** "Try again" after a failed turn or a failed finish: the step that failed is repeated. */
export function retryInterview(core: Core, target: { readonly projectId: string; readonly interviewId: string }): Result<InterviewView> {
  const found = find(core, target.projectId, target.interviewId);
  if (!found.ok) {
    return found;
  }
  const { project, interview } = found.value;
  if (interview.phase !== 'failed') {
    return notPossible('Only an interview whose last step failed can be tried again.');
  }
  const saved = core.putInterview({ ...interview, phase: interview.failedAt === 'finish' ? 'finishing' : 'turn', attempts: 0, failure: null, failedAt: null });
  wake(core, project);
  return ok(viewOf(core, project, saved));
}

/** Throws the interview away: its file, its sessions, and the model turn that runs for it. A finished one (its feature exists) stays. */
export async function discardInterview(core: Core, target: { readonly projectId: string; readonly interviewId: string }): Promise<Result<{ readonly discarded: true }>> {
  const found = find(core, target.projectId, target.interviewId);
  if (!found.ok) {
    return found;
  }
  const { project, interview } = found.value;
  if (interview.phase === 'created') {
    return notPossible(`The interview made changes/${interview.featureId ?? ''}; it stays with the feature.`);
  }
  if (interview.phase === 'finishing') {
    return notPossible('The feature is being made right now; wait a moment, or discard it if it fails.');
  }
  const dropped = core.dropInterview(project.ref.id, interview.id);
  await core.interviewRun(project.ref.id, interview.id)?.stop();
  wake(core, project);
  return dropped.ok ? ok({ discarded: true }) : dropped;
}

const HIDDEN = ['.git', '.tinysdd'];

/** A path inside the project, not in the repository's own folders. */
function brokenPath(file: string): string | undefined {
  if (file.includes('\0') || file.includes('\\') || file.startsWith('/') || file.split('/').some((part) => part === '..' || HIDDEN.includes(part))) {
    return `${file} is not a file of the project that may be read here (no absolute path, no "..", nothing in .git or .tinysdd).`;
  }
  return undefined;
}

/**
 * "I have a brief already": a feature whose `changes/<id>/proposal.md` is the content of a file of the project. The brief is then a draft,
 * unreviewed; the operator sends it to review or approves it. No model runs here, so no model setting is needed.
 */
export async function createFromFile(core: Core, request: { readonly projectId: string; readonly title: string; readonly file: string }): Promise<Result<FeatureCreated>> {
  const ready = await readyProject(core, request.projectId);
  if (!ready.ok) {
    return ready;
  }
  const project = ready.value;
  const title = request.title.trim();
  const broken = brokenPath(request.file);
  if (broken !== undefined) {
    return fail('FEATURE_FILE_INVALID', broken);
  }
  const read = await readProjectFile(project.ref.path, request.file, MAX_DOC_FILE_BYTES);
  if (!read.ok) {
    return fail(read.error.code === 'FILE_NOT_FOUND' ? 'FILE_NOT_FOUND' : 'FEATURE_FILE_INVALID', read.error.message);
  }
  if (read.value.truncated || read.value.text.trim() === '' || read.value.text.includes('\0')) {
    return fail('FEATURE_FILE_INVALID', `${request.file} is empty, binary or longer than ${String(MAX_DOC_FILE_BYTES)} bytes, so it cannot be a brief.`);
  }
  const made = await makeChange(core, project, { base: baseId(null, title), title });
  if (!made.ok) {
    return made;
  }
  const written = writeIfMissing(project.ref.path, made.value.id, 'proposal.md', read.value.text);
  project.announce('features');
  core.request(project.ref.id);
  if (!written.ok) {
    return fail('FEATURE_IO', `changes/${made.value.id} exists, but its brief could not be written: ${written.error.message}`);
  }
  return ok(made.value);
}
