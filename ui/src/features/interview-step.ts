import { cliReason, type LoopProject } from '../review/ports.js';
import { ReviewRun } from '../review/reviewer.js';
import { fail, ok, type Failure, type Result } from '../result.js';
import type { Core } from './core.js';
import { unsupported } from './support.js';
import { parseInterviewTurn, type InterviewTurn } from './interview-answer.js';
import { baseId, makeChange } from './interview-create.js';
import { answeredCount, titleFromSentence } from './interview-model.js';
import { buildBriefInstruction, buildInterviewMessage } from './interview-prompt.js';
import { interviewSessionFile, removeSessions, type StoredEnd, type StoredInterview, type StoredQuestion } from './interview-store.js';
import { startRun } from './run-ops.js';
import { modelName, resolveFeatureSettings, writerAgent, type WriterAgent } from './settings.js';
import type { Reason } from './store.js';
import { featureKey } from './step-kit.js';
import { flushLedger, usageEntry, usageId, withUsage } from './usage.js';

/** Read and search only: the interviewer looks at the project to ask better questions and writes nothing. */
export const INTERVIEW_TOOLS = 'read,grep,find,ls';
/** One interview turn is a question, not a document; it gets less time than a writer turn. */
export const INTERVIEW_TIMEOUT_MINUTES = 10;
/** How often a restart may start the model again for one turn. */
export const INTERVIEW_ATTEMPTS = 2;

type Patch = (interview: StoredInterview) => StoredInterview;

function change(core: Core, projectId: string, id: string, patch: Patch): StoredInterview | undefined {
  const current = core.interview(projectId, id);
  return current === undefined ? undefined : core.putInterview(patch(current));
}

function reasonOf(error: Failure): Reason {
  return cliReason(error);
}

function failTurn(core: Core, project: LoopProject, id: string, reason: Reason): void {
  change(core, project.ref.id, id, (interview) => ({ ...interview, phase: 'failed', failedAt: 'turn', failure: reason }));
  project.announce('features');
}

function failFinish(core: Core, project: LoopProject, id: string, reason: Reason): void {
  change(core, project.ref.id, id, (interview) => ({ ...interview, phase: 'failed', failedAt: 'finish', failure: reason }));
  project.announce('features');
}

/** The interview ends by itself: no further question, the feature is made next. */
export function endInterview(interview: StoredInterview, end: StoredEnd): StoredInterview {
  return { ...interview, phase: 'finishing', end, attempts: 0, failure: null, failedAt: null, questions: interview.questions.filter((question) => question.answer !== null) };
}

function question(interview: StoredInterview, turn: Extract<InterviewTurn, { kind: 'question' | 'plain' }>, now: string): StoredQuestion {
  const n = interview.questions.length + 1;
  return turn.kind === 'question' ? { n, text: turn.question, options: turn.options, structured: true, estimate: turn.estimate, answer: null, askedAt: now } : { n, text: turn.text, options: [], structured: false, estimate: null, answer: null, askedAt: now };
}

function applyTurn(interview: StoredInterview, turn: InterviewTurn, now: string): StoredInterview {
  if (turn.kind === 'done') {
    return endInterview(interview, { reason: 'done', title: turn.title, id: turn.id, summary: turn.summary, open: turn.open });
  }
  return { ...interview, phase: 'question', failure: null, failedAt: null, questions: [...interview.questions, question(interview, turn, now)] };
}

function run(core: Core, project: LoopProject, interview: StoredInterview, turn: Turn): ReviewRun {
  const { deps } = core;
  const { agent, max } = turn;
  return new ReviewRun({
    factory: deps.factory,
    projectPath: project.ref.path,
    sessionFile: interviewSessionFile(deps.dataDir, project.ref.id, interview.id, `turn-${String(interview.generation)}-${String(answeredCount(interview))}-${String(interview.attempts)}`),
    reviewer: { ...agent, timeoutMinutes: INTERVIEW_TIMEOUT_MINUTES },
    tools: INTERVIEW_TOOLS,
    agent: { name: 'interviewer', configKey: 'controller' },
    promptFile: deps.interviewPromptFile,
    message: buildInterviewMessage({ sentence: interview.sentence, questions: interview.questions, max }),
    env: deps.env,
    now: deps.now,
    ...(deps.runTimeoutMs === undefined ? {} : { timeoutMs: deps.runTimeoutMs }),
  });
}

interface Turn {
  readonly agent: WriterAgent;
  readonly max: number;
}

/** What a turn needs: the controller and the maximum as the settings say now, or the refusal. */
function turnSettings(core: Core, project: LoopProject): Result<Turn> {
  const settings = resolveFeatureSettings(core.deps, project);
  if (settings.problem !== null) {
    return fail(settings.problem.code, settings.problem.message);
  }
  return settings.controller.ok ? ok({ agent: writerAgent(settings.controller.value), max: settings.review.maxQuestions }) : settings.controller;
}

/** One model turn. Returns true when the interview moved on and the next step may follow. Never rejects. */
async function turnStep(core: Core, project: LoopProject, interview: StoredInterview): Promise<boolean> {
  const { id } = interview;
  const settings = turnSettings(core, project);
  if (!settings.ok) {
    failTurn(core, project, id, reasonOf(settings.error));
    return false;
  }
  if (answeredCount(interview) >= settings.value.max) {
    change(core, project.ref.id, id, (current) => endInterview(current, { reason: 'maximum', title: null, id: null, summary: null, open: [] }));
    return true;
  }
  if (interview.attempts >= INTERVIEW_ATTEMPTS) {
    failTurn(core, project, id, { code: 'REVIEW_RUN_FAILED', message: `The interviewer was started ${String(INTERVIEW_ATTEMPTS)} times for this question and the daemon stopped each time before it answered. Try again, or write the brief from what there is.` });
    return false;
  }
  const started = change(core, project.ref.id, id, (current) => ({ ...current, attempts: current.attempts + 1, model: modelName(settings.value.agent) }));
  if (started === undefined) {
    return false;
  }
  const working = run(core, project, started, settings.value);
  core.setInterviewRun(project.ref.id, id, working);
  project.announce('features');
  const answer = await working.run();
  if (core.interview(project.ref.id, id) === undefined) {
    // Discarded while the process worked: it may have written its session after the files were removed.
    removeSessions(core.deps.dataDir, project.ref.id, id);
  }
  core.setInterviewRun(project.ref.id, id, undefined);
  keepUsage(core, project, { started, model: modelName(settings.value.agent), stopped: working.wasStopped, ok: answer.ok, usage: working.usage });
  return settleTurn(core, project, { started, stopped: working.wasStopped, answer });
}

interface TurnUse {
  readonly started: StoredInterview;
  readonly model: string;
  readonly stopped: boolean;
  readonly ok: boolean;
  readonly usage: ReviewRun['usage'];
}

function interviewOutcome(turn: TurnUse): 'done' | 'failed' | 'stopped' {
  if (turn.stopped) {
    return 'stopped';
  }
  return turn.ok ? 'done' : 'failed';
}

/** What the turn used goes on the interview until the feature exists; the ledger needs a feature to name. */
function keepUsage(core: Core, project: LoopProject, turn: TurnUse): void {
  const { started } = turn;
  const entry = usageEntry({
    id: usageId('interview', started.id),
    step: 'interviewer',
    doc: 'brief',
    round: null,
    model: turn.model,
    at: core.deps.now().toISOString(),
    outcome: interviewOutcome(turn),
    usage: turn.usage,
  });
  if (entry !== undefined) {
    change(core, project.ref.id, started.id, (current) => ({ ...current, usage: [...(current.usage ?? []), entry] }));
  }
}

/** Hands what the interview used to the feature's record and writes it to the ledger; a restart finds the same ids and adds nothing twice. */
async function handOverUsage(core: Core, project: LoopProject, interviewId: string, featureId: string): Promise<void> {
  const entries = core.interview(project.ref.id, interviewId)?.usage ?? [];
  if (entries.length === 0) {
    return;
  }
  const key = featureKey(project.ref.id, featureId);
  core.update(key, (feature) => withUsage(feature, entries));
  change(core, project.ref.id, interviewId, (current) => ({ ...current, usage: [] }));
  await flushLedger(core, { key, projectPath: project.ref.path, featureId });
}

interface Settled {
  readonly started: StoredInterview;
  readonly stopped: boolean;
  readonly answer: Result<{ readonly text: string }>;
}

/** What the model said, unless the interview moved on while it worked. */
function settleTurn(core: Core, project: LoopProject, settled: Settled): boolean {
  const { started, answer } = settled;
  const { id } = started;
  const now = core.interview(project.ref.id, id);
  // The operator answered an earlier question, ended the interview or discarded it while the model worked: the reply belongs to an interview that is gone.
  if (settled.stopped || now?.generation !== started.generation || now.phase !== 'turn') {
    return false;
  }
  if (!answer.ok) {
    failTurn(core, project, id, reasonOf(answer.error));
    return false;
  }
  const turn = parseInterviewTurn(answer.value.text);
  if (turn === undefined) {
    failTurn(core, project, id, { code: 'REVIEW_OUTPUT_INVALID', message: 'The interviewer answered nothing. Try again, or write the brief from what there is.' });
    return false;
  }
  change(core, project.ref.id, id, (current) => applyTurn(current, turn, core.deps.now().toISOString()));
  project.announce('features');
  return true;
}

/** The refusal while the CLI cannot run the document loop, else undefined. */
export async function supportRefusal(core: Core, project: LoopProject): Promise<Failure | undefined> {
  const support = await core.deps.support.check(project.ref.path);
  if (!support.ok) {
    return support.error;
  }
  const refusal = support.value.ok ? undefined : unsupported(support.value);
  return refusal !== undefined && !refusal.ok ? refusal.error : undefined;
}

async function featureExists(core: Core, project: LoopProject, featureId: string): Promise<boolean> {
  return (await core.deps.client.changeStatus(project.ref.path, featureId)).ok;
}

/** The feature for an ended interview: `change new` with the proposed or a made id, once; a restart finds the id it stored. */
async function ensureFeature(core: Core, project: LoopProject, interview: StoredInterview, end: StoredEnd): Promise<Result<string>> {
  if (interview.featureId !== null && (await featureExists(core, project, interview.featureId))) {
    return ok(interview.featureId);
  }
  const title = end.title ?? titleFromSentence(interview.sentence);
  const made = await makeChange(core, project, {
    base: interview.featureId ?? baseId(end.id, title),
    title,
    except: interview.id,
    chosen: (featureId) => {
      change(core, project.ref.id, interview.id, (current) => ({ ...current, featureId }));
    },
  });
  return made.ok ? ok(made.value.id) : made;
}

/** Makes the feature, hands the whole interview to the brief writer and starts the brief stage. */
async function finishStep(core: Core, project: LoopProject, interview: StoredInterview): Promise<boolean> {
  const { id } = interview;
  const { end } = interview;
  if (end === null) {
    failFinish(core, project, id, { code: 'FEATURE_NOT_POSSIBLE', message: 'The interview has not ended.' });
    return false;
  }
  const refused = await supportRefusal(core, project);
  if (refused !== undefined) {
    failFinish(core, project, id, reasonOf(refused));
    return false;
  }
  const feature = await ensureFeature(core, project, interview, end);
  if (!feature.ok) {
    failFinish(core, project, id, reasonOf(feature.error));
    return false;
  }
  await handOverUsage(core, project, id, feature.value);
  const target = { projectId: project.ref.id, featureId: feature.value, doc: 'brief' as const };
  if (core.record(target.projectId, target.featureId).docs.brief === undefined) {
    const started = await startRun(core, target, { instruction: buildBriefInstruction(interview, end) });
    if (!started.ok) {
      failFinish(core, project, id, reasonOf(started.error));
      return false;
    }
  }
  change(core, project.ref.id, id, (current) => ({ ...current, phase: 'created', featureId: feature.value, failure: null, failedAt: null }));
  project.announce('features');
  return false;
}

/** Drives one interview until it waits for the operator, fails or ends. Never rejects. */
export async function driveInterview(core: Core, project: LoopProject, id: string): Promise<void> {
  for (;;) {
    const interview = core.interview(project.ref.id, id);
    if (interview === undefined) {
      return;
    }
    let more = false;
    if (interview.phase === 'turn') {
      more = await turnStep(core, project, interview);
    } else if (interview.phase === 'finishing') {
      more = await finishStep(core, project, interview);
    }
    if (!more) {
      return;
    }
  }
}
