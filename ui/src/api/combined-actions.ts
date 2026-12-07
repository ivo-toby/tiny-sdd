import { realpath } from 'node:fs/promises';
import { suggestFiles } from '../projects/file-search.js';
import { reportPath, writeReportFile } from '../review/report.js';
import { describeError, fail, ok, type Err, type Result } from '../result.js';
import type { GoRequest, OkRequest, SendBackRequest } from '../tinysdd/action-args.js';
import type { TinysddClient } from '../tinysdd/client.js';
import type { ProjectState } from '../tinysdd/snapshot.js';
import type { ActionData, ActionName, Task } from './contract.js';

// The one-click buttons of the Inbox are two CLI steps each. Every step is a command the CLI may refuse, so a failure
// between the two is answered as exactly that, and a repeat looks at the project first and does not redo the first step.

export interface CombinedContext {
  readonly client: TinysddClient;
  readonly state: ProjectState;
  readonly projectPath: string;
  readonly now: () => Date;
}

/** What the CLI said, in the words of the page: its own message without the daemon's wrapper. */
function reasonOf(error: Err['error']): string {
  return error.cli === undefined ? error.message : error.cli.message;
}

/** A failure after the first step went through: our sentence first, the CLI's own code and message travel beside it. */
function partial(code: 'APPROVED_NOT_STARTED' | 'APPLIED_NOT_ACCEPTED' | 'SENT_BACK_NOT_STARTED', lead: string, cause: Err['error']): Err {
  const cli = cause.cli === undefined ? {} : { cli: cause.cli };
  return { ok: false, error: { code, message: `${lead}: ${reasonOf(cause)}`, ...cli } };
}

async function taskOf(state: ProjectState, taskId: string): Promise<Task | undefined> {
  await state.refresh();
  return state.snapshot().tasks.find((task) => task.id === taskId);
}

function done(request: { readonly taskId: string }, action: ActionName, steps: readonly ActionName[], launchId: string | null, warnings: readonly string[]): Result<ActionData> {
  return ok({ action, taskId: request.taskId, launchId, warnings: [...new Set(warnings)], steps });
}

/** An approval the CLI would still honour: the task is ready, so it is approved and nothing it binds has changed. */
function approvedAndCurrent(task: Task | undefined): boolean {
  return task?.status === 'ready' && task.approval?.current === true;
}

/** "Go: build this part": approve, then start the worker. A repeat after a failed start only starts. */
export async function go(context: CombinedContext, request: GoRequest): Promise<Result<ActionData>> {
  const { client, state, projectPath } = context;
  const steps: ActionName[] = [];
  if (!approvedAndCurrent(await taskOf(state, request.taskId))) {
    const approved = await client.approveTask(projectPath, { taskId: request.taskId, by: request.by, reason: request.reason });
    if (!approved.ok) {
      return approved;
    }
    steps.push('approve');
    await state.refresh();
  }
  const started = await client.startWorker(projectPath, { taskId: request.taskId, ...(request.worker === undefined ? {} : { worker: request.worker }) });
  if (!started.ok) {
    return partial('APPROVED_NOT_STARTED', 'Approved, but the worker did not start', started.error);
  }
  return done(request, 'go', [...steps, 'start'], started.value.launchId, started.value.warnings);
}

async function newestReport(projectPath: string, taskId: string): Promise<string | null> {
  try {
    const found = await suggestFiles(await realpath(projectPath), '', taskId);
    return found.ok ? found.value.latestReport : null;
  } catch {
    return null;
  }
}

/** "OK: take it into the project": apply the run, then record the accepted verdict with the newest review report as the evidence. */
export async function okAction(context: CombinedContext, request: OkRequest): Promise<Result<ActionData>> {
  const { client, state, projectPath } = context;
  const evidence = request.evidence ?? (await newestReport(projectPath, request.taskId));
  if (evidence === null) {
    return fail('NO_EVIDENCE', 'There is no review report of this task to record as the evidence. Name a review notes file.');
  }
  const task = await taskOf(state, request.taskId);
  const steps: ActionName[] = [];
  const warnings: string[] = [];
  const needsApply = request.runId !== undefined && task?.applied?.runId !== request.runId;
  if (request.runId !== undefined && needsApply) {
    const applied = await client.applyRun(projectPath, { taskId: request.taskId, runId: request.runId, by: request.by });
    if (!applied.ok) {
      return applied;
    }
    steps.push('apply');
    warnings.push(...applied.value.warnings);
    await state.refresh();
  }
  const reviewed = await client.reviewTask(projectPath, { taskId: request.taskId, verdict: 'accepted', evidence, by: request.by });
  if (!reviewed.ok) {
    return request.runId === undefined ? reviewed : partial('APPLIED_NOT_ACCEPTED', 'The files are in your project, but your OK was not recorded', reviewed.error);
  }
  return done(request, 'ok', [...steps, 'review'], null, [...warnings, ...reviewed.value.warnings]);
}

function stamp(now: Date): string {
  return now.toISOString().replaceAll(':', '-').replaceAll('.', '-');
}

function remarkText(request: SendBackRequest, at: string): string {
  return [`# Remark on task ${request.taskId}`, '', `From ${request.by}, ${at}. The run ${request.runId} is sent back.`, '', request.remark, ''].join('\n');
}

/**
 * "Send it back with a remark": the remark becomes an ordinary file under `docs/reviews/<task>/` (never under `.tinysdd`),
 * the CLI records a revision verdict with that file as the evidence, and the worker starts again on the run it built.
 */
export async function sendBack(context: CombinedContext, request: SendBackRequest): Promise<Result<ActionData>> {
  const { client, projectPath, state } = context;
  const now = context.now();
  const target = reportPath(request.taskId, 1);
  if (!target.ok) {
    return target;
  }
  let written: Result<string>;
  try {
    const suffix = Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
    written = writeReportFile(projectPath, { folder: ['docs', 'reviews', request.taskId], name: `operator-${stamp(now)}-${suffix}.md`, replace: false }, remarkText(request, now.toISOString()));
  } catch (error) {
    written = fail('REVIEW_IO', `The remark could not be written: ${describeError(error)}`);
  }
  if (!written.ok) {
    return written;
  }
  const reviewed = await client.reviewTask(projectPath, { taskId: request.taskId, verdict: 'revision', evidence: written.value, by: request.by });
  if (!reviewed.ok) {
    return reviewed;
  }
  await state.refresh();
  const started = await client.startWorker(projectPath, { taskId: request.taskId, baseRun: request.runId, ...(request.worker === undefined ? {} : { worker: request.worker }) });
  if (!started.ok) {
    return partial('SENT_BACK_NOT_STARTED', 'Sent back, but the worker did not start', started.error);
  }
  return done(request, 'send-back', ['review', 'start'], started.value.launchId, [...reviewed.value.warnings, ...started.value.warnings]);
}

/** One request at a time per task, so a repeated click waits for the first and then sees what it did. */
export function serialized(): <T>(key: string, run: () => Promise<T>) => Promise<T> {
  const tails = new Map<string, Promise<unknown>>();
  return async <T>(key: string, run: () => Promise<T>): Promise<T> => {
    const before = tails.get(key) ?? Promise.resolve();
    const mine = before.then(run, run);
    const tail = mine.catch(() => undefined);
    tails.set(key, tail);
    try {
      return await mine;
    } finally {
      if (tails.get(key) === tail) {
        tails.delete(key);
      }
    }
  };
}
