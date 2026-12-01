import { isActive } from '../tinysdd/launch-state.js';
import type { Launch } from '../tinysdd/types.js';
import { lastRound, newRound, withRound } from './loop-model.js';
import type { LoopProject } from './ports.js';
import { endLoop, failure, iso, LAUNCH_GRACE_MS, taskOf, type Ctx } from './step-kit.js';
import type { StoredLoop } from './store.js';


function revisionRecorded(project: LoopProject, loop: StoredLoop): boolean {
  const review = taskOf(project, loop.taskId)?.review ?? null;
  return review !== null && review.verdict === 'revision' && review.by === loop.label && review.reviewedAt !== loop.lastSeenReviewAt;
}

/** The revision verdict with the round's report as evidence. */
export async function record(ctx: Ctx, loop: StoredLoop): Promise<boolean> {
  const { host, project, key } = ctx;
  await project.refresh();
  const round = lastRound(loop);
  if (!revisionRecorded(project, loop)) {
    host.transition(key, ['recording'], (current) => withRound(current, { recorded: 'pending' }));
    const result = await host.deps.client.reviewTask(project.ref.path, { taskId: loop.taskId, verdict: 'revision', evidence: round.reportPath ?? '', by: loop.label });
    if (!result.ok) {
      endLoop(host, key, 'failed', failure(result.error));
      return false;
    }
    await project.refresh();
  }
  const seen = taskOf(project, loop.taskId)?.review?.reviewedAt ?? loop.lastSeenReviewAt;
  return host.transition(key, ['recording'], (current) => ({ ...withRound(current, { recorded: 'done' }), state: 'starting', lastSeenReviewAt: seen, intentAt: iso(host) })) !== undefined;
}

/** The next run, built on the reviewed one. */
export async function startRun(ctx: Ctx, loop: StoredLoop): Promise<boolean> {
  const { host, project, key } = ctx;
  await project.refresh();
  const since = Date.parse(loop.intentAt ?? loop.updatedAt);
  const adopted = project.snapshot().launches.find((launch) => launch.task === loop.taskId && launch.id !== loop.launchId && Date.parse(launch.startedAt) >= since);
  let launchId = adopted?.id;
  if (launchId === undefined) {
    const worker = loop.worker === null ? {} : { worker: loop.worker };
    const result = await host.deps.client.startWorker(project.ref.path, { taskId: loop.taskId, ...worker, baseRun: loop.runId });
    if (!result.ok) {
      endLoop(host, key, 'failed', failure(result.error));
      return false;
    }
    launchId = result.value.launchId ?? undefined;
  }
  if (launchId === undefined) {
    endLoop(host, key, 'failed', { code: 'TINYSDD_INVALID_OUTPUT', message: 'worker start printed no launch id, so the loop cannot follow the run.' });
    return false;
  }
  const id = launchId;
  await project.refresh();
  return host.transition(key, ['starting'], (current) => ({ ...current, state: 'awaiting_run', launchId: id })) !== undefined;
}

/** Waits for the revision run; a completed one is the next round. */
export function awaitRun(ctx: Ctx, loop: StoredLoop): boolean {
  const { host, project, key } = ctx;
  const launch = project.snapshot().launches.find((item) => item.id === loop.launchId);
  if (launch === undefined) {
    missingLaunch(ctx, loop);
    return false;
  }
  if (isActive(launch)) {
    return false;
  }
  if (launch.state === 'finished' && launch.errorCode === null && launch.outcome === 'completed' && launch.runId !== null) {
    const { runId } = launch;
    const reviewer = lastRound(loop).reviewer;
    return host.transition(key, ['awaiting_run'], (current) => ({ ...current, state: 'reviewing', runId, rounds: [...current.rounds, newRound(lastRound(current).n + 1, runId, reviewer, iso(host))] })) !== undefined;
  }
  endLoop(host, key, 'failed', { code: 'RUN_NOT_COMPLETED', message: `The revision run (launch ${launch.id}) ${describeEnd(launch)}. The loop stopped; the open findings are in the last report.` });
  return false;
}

function describeEnd(launch: Launch): string {
  if (launch.state === 'interrupted') {
    return 'was interrupted';
  }
  if (launch.errorCode === null) {
    return `ended with outcome ${launch.outcome ?? 'none'}`;
  }
  return `failed with ${launch.errorCode}${launch.errorMessage === null ? '' : `: ${launch.errorMessage}`}`;
}

function missingLaunch(ctx: Ctx, loop: StoredLoop): void {
  const { host, key } = ctx;
  if (host.deps.now().getTime() - Date.parse(loop.updatedAt) > LAUNCH_GRACE_MS) {
    endLoop(host, key, 'failed', { code: 'LAUNCH_MISSING', message: `Launch ${loop.launchId ?? ''} is not in the project any more, so the loop cannot follow the run.` });
  }
}

export async function applyRun(ctx: Ctx, loop: StoredLoop): Promise<boolean> {
  const { host, project, key } = ctx;
  await project.refresh();
  if (taskOf(project, loop.taskId)?.applied?.runId !== loop.runId) {
    const result = await host.deps.client.applyRun(project.ref.path, { taskId: loop.taskId, runId: loop.runId, by: loop.label });
    if (!result.ok) {
      endLoop(host, key, 'failed', failure(result.error));
      return false;
    }
  }
  return host.transition(key, ['applying'], (current) => ({ ...current, state: 'accepting' })) !== undefined;
}

export async function accept(ctx: Ctx, loop: StoredLoop): Promise<boolean> {
  const { host, project, key } = ctx;
  await project.refresh();
  const review = taskOf(project, loop.taskId)?.review ?? null;
  const done = review !== null && review.verdict === 'accepted' && review.by === loop.label;
  if (!done) {
    const result = await host.deps.client.reviewTask(project.ref.path, { taskId: loop.taskId, verdict: 'accepted', evidence: lastRound(loop).reportPath ?? '', by: loop.label });
    if (!result.ok) {
      endLoop(host, key, 'failed', failure(result.error));
      return false;
    }
  }
  host.transition(key, ['accepting'], (current) => ({ ...current, state: 'accepted', autoAccept: { applied: true, note: 'The review was clean and the independently run checks passed, so the loop applied the run and recorded accepted.' } }));
  return false;
}

