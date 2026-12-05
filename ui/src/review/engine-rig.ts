import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTempDir } from '../testing.js';
import { createReviewEngine, type ReviewEngine } from './engine.js';
import { FakeClient, FakeProject, findingsAnswer, makeClock, makeLaunch, makeTask, scriptedFactory, Starts, writeRun, type Script, type VerifyMode } from './engine-fixtures.js';
import { pickOr } from './text.js';
import type { EngineDeps } from './ports.js';
import type { ReviewConfig, ReviewerConfig, ReviewerOverride } from './settings.js';

export const PROJECT = 'alpha';
export const TASK = 'T-1';
export const RUN_1 = 'worker-2026-12-01T10-00-05-000Z-aaaaaaaa';
export const RUN_2 = 'worker-2026-12-01T10-10-05-000Z-bbbbbbbb';
export const RUN_3 = 'worker-2026-12-01T10-20-05-000Z-cccccccc';

export interface RigOptions {
  readonly review?: ReviewConfig;
  readonly override?: { readonly review?: ReviewConfig; readonly reviewer?: ReviewerOverride };
  readonly reviewer?: ReviewerConfig;
  readonly script?: Script;
  /** What the fake `task verify` does; default: it records a pass. */
  readonly verify?: VerifyMode;
  readonly timeoutMs?: number;
  /** Replaces the static `review` and `reviewer`: an object read at use time, as the daemon's live settings are. */
  readonly config?: EngineDeps['config'];
  /** Reuse a folder, project and client: a "restart" of the daemon. */
  readonly from?: Rig;
}

export interface Rig {
  readonly root: string;
  readonly repo: string;
  readonly dataDir: string;
  readonly project: FakeProject;
  readonly client: FakeClient;
  readonly starts: Starts;
  readonly engine: ReviewEngine;
  readonly announced: string[];
  readonly clock: () => Date;
}

const ON: ReviewConfig = { enabled: true, operator: 'ivo' };
const REVIEWER: ReviewerConfig = { provider: 'anthropic', model: 'strong-model' };

function makeProject(options: RigOptions, repo: string): FakeProject {
  const ref = { id: PROJECT, name: PROJECT, path: repo, addedAt: '2026-01-01T00:00:00.000Z' };
  const { review, reviewer } = options.override ?? {};
  return new FakeProject({ ...ref, ...(review === undefined ? {} : { review }), ...(reviewer === undefined ? {} : { reviewer }) }, repo);
}

interface Parts {
  readonly project: FakeProject;
  readonly client: FakeClient;
  readonly starts: Starts;
  readonly clock: () => Date;
}

function partsOf(options: RigOptions, repo: string): Parts {
  const { from } = options;
  if (from !== undefined) {
    return from;
  }
  const clock = makeClock();
  const project = makeProject(options, repo);
  return { project, client: new FakeClient(project, clock), starts: new Starts(), clock };
}

/** One daemon's worth of review loop around a fake project, a fake CLI and a scripted reviewer. */
export function makeRig(options: RigOptions = {}): Rig {
  const root = options.from?.root ?? makeTempDir();
  const repo = options.from?.repo ?? join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  const dataDir = join(root, 'data');
  const { project, client, starts, clock } = partsOf(options, repo);
  if (options.verify !== undefined) {
    client.verifying = options.verify;
  }
  const announced: string[] = [];
  const engine = createReviewEngine({
    dataDir,
    client,
    projects: { list: () => [project], get: (id) => (id === PROJECT ? project : undefined) },
    factory: scriptedFactory(options.script ?? (() => findingsAnswer([])), starts),
    promptFile: '/unused',
    env: {},
    config: options.config ?? { reviewer: pickOr(REVIEWER, options.reviewer), review: pickOr(ON, options.review) },
    now: clock,
    announce: (line) => announced.push(line),
    ...(options.timeoutMs === undefined ? {} : { reviewTimeoutMs: options.timeoutMs }),
  });
  return { root, repo, dataDir, project, client, starts, engine, announced, clock };
}

/** A task with one finished, completed run, as the loop's trigger sees it. */
export function finishedRun(rig: Rig, runId = RUN_1, taskId = TASK): void {
  writeRun(rig.repo, runId, taskId);
  rig.project.addTask(makeTask(taskId));
  rig.project.addLaunch(makeLaunch(`launch-${runId.slice(-RUN_SUFFIX)}-0000-0000-0000-000000000000`, taskId, { runId }));
}

/** Ends the launch the loop started last: the revision run completed with this run folder. */
export function completeLastLaunch(rig: Rig, runId: string, taskId = TASK, baseRunId = RUN_1): void {
  writeRun(rig.repo, runId, taskId, { baseRunId });
  const launch = rig.project.launches.filter((item) => item.task === taskId && item.state === 'running').at(-1);
  if (launch === undefined) {
    throw new Error('no running launch');
  }
  rig.project.setLaunch(launch.id, { state: 'finished', outcome: 'completed', runId });
}

const RUN_SUFFIX = 8;
const DUMP_CHARS = 1500;
const POLL_MS = 5;
const ATTEMPTS = 600;

/** Runs the engine's passes until the condition holds; a test that never gets there fails with the last state. */
export async function until(rig: Rig, condition: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    rig.engine.request(PROJECT);
    // A pass may be inside a review that waits for the test (a hanging reviewer), so it is not awaited to the end.
    await Promise.race([rig.engine.idle(PROJECT), new Promise((resolve) => setTimeout(resolve, POLL_MS))]);
    if (condition()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new Error(`gave up waiting for ${what}: ${JSON.stringify(rig.engine.loopOf(PROJECT, TASK), null, 1).slice(0, DUMP_CHARS)}; calls ${JSON.stringify(rig.client.calls)}; ${rig.announced.join('; ')}`);
}

export function state(rig: Rig, taskId = TASK): string {
  return rig.engine.loopOf(PROJECT, taskId)?.state ?? 'none';
}

export function reportFile(rig: Rig, round: number, taskId = TASK): string {
  return readFileSync(join(rig.repo, 'docs', 'reviews', taskId, `round-${String(round)}.md`), 'utf8');
}
