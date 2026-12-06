import type { ReviewLoopSummary, ReviewLoopView, ReviewSnapshotData } from '../api/review-contract.js';
import { fail, ok, type Result } from '../result.js';
import { interference } from './interference.js';
import { ProjectPump } from './project-pump.js';
import { lastRound, loopSummary, loopView } from './loop-model.js';
import { autoLoop, candidates, manualLoop } from './loop-factory.js';
import type { EngineDeps, LoopProject } from './ports.js';
import type { ReviewRun } from './reviewer.js';
import { loadRunMaterial } from './run-material.js';
import { projectSettings, settingsView, type ProjectSettings } from './settings-view.js';
import { endLoop, type Change, type StepHost } from './step-kit.js';
import { step } from './steps.js';
import { clearArmedAt, isActiveState, loadLoops, readArmedAt, saveLoop, writeArmedAt, type LoopState, type StoredLoop } from './store.js';

const MAX_STEPS_PER_PASS = 20;
const SEPARATOR = '\u0000';

function keyOf(projectId: string, taskId: string): string {
  return `${projectId}${SEPARATOR}${taskId}`;
}

/** What a page needs to watch a running review. */
export type LiveReview = Pick<ReviewRun, 'transcript' | 'listeners'>;

export interface ReviewEngine {
  start(): void;
  close(): Promise<void>;
  /** Looks at the project now (a snapshot changed). */
  request(projectId: string): void;
  /** Resolves when the project's queued work is done; for tests. */
  idle(projectId: string): Promise<void>;
  snapshotData(projectId: string): ReviewSnapshotData | undefined;
  loopOf(projectId: string, taskId: string): ReviewLoopView | null;
  /** The running reviewer of the task's newest round, to watch. */
  liveRun(projectId: string, taskId: string): { readonly run: LiveReview; readonly round: number } | undefined;
  stop(projectId: string, taskId: string): Promise<Result<{ readonly stopped: true }>>;
  startManual(projectId: string, taskId: string, runId: string): Promise<Result<ReviewLoopSummary>>;
}

class Engine implements ReviewEngine, StepHost {
  private readonly loops = new Map<string, StoredLoop>();
  private readonly runs = new Map<string, ReviewRun>();
  private readonly loaded = new Set<string>();
  private readonly pump: ProjectPump;

  constructor(readonly deps: EngineDeps) {
    this.pump = new ProjectPump({ projects: deps.projects, pass: (project) => this.pass(project), announce: deps.announce, label: 'review loop' });
  }

  start(): void {
    this.pump.start();
  }

  async close(): Promise<void> {
    this.pump.shutdown();
    await Promise.all([...this.runs.values()].map((run) => run.stop()));
    await this.pump.settled();
  }

  request(projectId: string): void {
    this.pump.request(projectId);
  }

  idle(projectId: string): Promise<void> {
    return this.pump.idle(projectId);
  }

  private async pass(project: LoopProject): Promise<void> {
    const projectId = project.ref.id;
    this.ensureLoaded(projectId);
    const settings = projectSettings(this.deps, project);
    this.arm(projectId, settings);
    await this.guard(project, settings);
    if (settings.review.enabled && settings.readiness.ok) {
      this.trigger(project, settings);
    }
    for (const loop of this.activeLoops(projectId)) {
      await this.drive(project, keyOf(projectId, loop.taskId));
    }
  }

  private async drive(project: LoopProject, key: string): Promise<void> {
    for (let count = 0; count < MAX_STEPS_PER_PASS && !this.pump.closed; count += 1) {
      if (!(await step(this, project, key))) {
        return;
      }
    }
  }

  private activeLoops(projectId: string): StoredLoop[] {
    return [...this.loops.values()].filter((loop) => loop.projectId === projectId && isActiveState(loop.state));
  }

  private ensureLoaded(projectId: string): void {
    if (this.loaded.has(projectId)) {
      return;
    }
    this.loaded.add(projectId);
    const stored = loadLoops(this.deps.dataDir, projectId);
    if (!stored.ok) {
      this.deps.announce(`review loops of ${projectId} cannot be read: ${stored.error.message}`);
      return;
    }
    stored.value.loops.forEach((loop) => this.loops.set(keyOf(projectId, loop.taskId), loop));
    if (stored.value.skipped.length > 0) {
      this.deps.announce(`review loops of ${projectId}: ${stored.value.skipped.join(', ')} could not be read and were left alone`);
    }
  }

  private arm(projectId: string, settings: ProjectSettings): void {
    const armed = readArmedAt(this.deps.dataDir, projectId);
    if (settings.review.enabled && armed === undefined) {
      writeArmedAt(this.deps.dataDir, projectId, this.deps.now().toISOString());
    } else if (!settings.review.enabled && armed !== undefined) {
      clearArmedAt(this.deps.dataDir, projectId);
    }
  }

  /** Lets go of loops whose project switched the loop off or whose task moved on without them. */
  private async guard(project: LoopProject, settings: ProjectSettings): Promise<void> {
    for (const loop of this.activeLoops(project.ref.id)) {
      const off = { code: 'REVIEW_DISABLED', message: 'The review loop was switched off for this project, so it stopped.' };
      const reason = settings.review.enabled || loop.mode === 'manual' ? interference(loop, project.snapshot()) : off;
      if (reason !== undefined) {
        const key = keyOf(loop.projectId, loop.taskId);
        endLoop(this, key, 'stopped', reason);
        await this.runs.get(key)?.stop();
      }
    }
  }

  private trigger(project: LoopProject, settings: ProjectSettings): void {
    const armed = readArmedAt(this.deps.dataDir, project.ref.id);
    if (armed === undefined || !settings.readiness.ok) {
      return;
    }
    const { review, readiness } = settings;
    const loopSettings = { review, reviewer: readiness.value.reviewer, operator: readiness.value.operator };
    const now = this.deps.now().toISOString();
    for (const candidate of candidates(project.snapshot(), armed, (taskId) => this.loops.has(keyOf(project.ref.id, taskId)))) {
      this.put(autoLoop(project.ref.id, candidate, loopSettings, now));
    }
  }

  private put(loop: StoredLoop): void {
    const saved = saveLoop(this.deps.dataDir, loop);
    if (!saved.ok) {
      this.deps.announce(`review loop of ${loop.taskId} could not be saved: ${saved.error.message}`);
    }
    this.loops.set(keyOf(loop.projectId, loop.taskId), loop);
    this.deps.projects.get(loop.projectId)?.announce();
  }

  get(key: string): StoredLoop | undefined {
    return this.loops.get(key);
  }

  transition(key: string, from: readonly LoopState[], change: Change): StoredLoop | undefined {
    const loop = this.loops.get(key);
    if (loop === undefined || !from.includes(loop.state)) {
      return undefined;
    }
    const next = { ...change(loop), updatedAt: this.deps.now().toISOString() };
    this.put(next);
    return next;
  }

  setRun(key: string, run: ReviewRun | undefined): void {
    if (run === undefined) {
      this.runs.delete(key);
    } else {
      this.runs.set(key, run);
    }
  }

  hasRun(key: string): boolean {
    return this.runs.has(key);
  }

  snapshotData(projectId: string): ReviewSnapshotData | undefined {
    const project = this.deps.projects.get(projectId);
    if (project === undefined) {
      return undefined;
    }
    this.ensureLoaded(projectId);
    const loops = [...this.loops.values()].filter((loop) => loop.projectId === projectId);
    return { settings: settingsView(this.deps, project), loops: Object.fromEntries(loops.map((loop) => [loop.taskId, loopSummary(loop)])) };
  }

  loopOf(projectId: string, taskId: string): ReviewLoopView | null {
    this.ensureLoaded(projectId);
    const loop = this.loops.get(keyOf(projectId, taskId));
    return loop === undefined ? null : loopView(loop, this.liveRun(projectId, taskId)?.round ?? null);
  }

  liveRun(projectId: string, taskId: string): { readonly run: ReviewRun; readonly round: number } | undefined {
    const key = keyOf(projectId, taskId);
    const run = this.runs.get(key);
    const loop = this.loops.get(key);
    return run === undefined || loop === undefined ? undefined : { run, round: lastRound(loop).n };
  }

  async stop(projectId: string, taskId: string): Promise<Result<{ readonly stopped: true }>> {
    const key = keyOf(projectId, taskId);
    const loop = this.loops.get(key);
    if (loop === undefined || !isActiveState(loop.state)) {
      return fail('REVIEW_NOT_FOUND', `Task ${taskId} has no review loop that is running.`);
    }
    endLoop(this, key, 'stopped', { code: 'OPERATOR_STOPPED', message: 'The operator stopped the review loop.' });
    await this.runs.get(key)?.stop();
    return ok({ stopped: true });
  }

  async startManual(projectId: string, taskId: string, runId: string): Promise<Result<ReviewLoopSummary>> {
    const project = this.deps.projects.get(projectId);
    if (project === undefined) {
      return fail('PROJECT_NOT_FOUND', `No project ${projectId}.`);
    }
    this.ensureLoaded(projectId);
    const key = keyOf(projectId, taskId);
    const existing = this.loops.get(key);
    if (existing !== undefined && isActiveState(existing.state)) {
      return fail('REVIEW_BUSY', `Task ${taskId} is already in a review loop (${existing.state}). Stop it first.`);
    }
    const settings = projectSettings(this.deps, project);
    if (!settings.reviewer.ok) {
      return settings.reviewer;
    }
    const material = await loadRunMaterial(project.ref.path, runId);
    if (!material.ok) {
      return material;
    }
    if (material.value.taskId !== taskId) {
      return fail('REVIEW_NOT_POSSIBLE', `Run ${runId} belongs to ${material.value.taskId ?? 'no task'}, not to ${taskId}.`);
    }
    const task = project.snapshot().tasks.find((item) => item.id === taskId);
    const loop = manualLoop({ projectId, task, taskId, runId, review: settings.review, reviewer: settings.reviewer.value }, existing, this.deps.now().toISOString());
    this.put(loop);
    this.request(projectId);
    return ok(loopSummary(loop));
  }
}

export function createReviewEngine(deps: EngineDeps): ReviewEngine {
  return new Engine(deps);
}
