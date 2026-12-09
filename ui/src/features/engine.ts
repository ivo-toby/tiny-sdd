import type { DocName } from '../api/feature-contract.js';
import type { LoopProject } from '../review/ports.js';
import { ProjectPump } from '../review/project-pump.js';
import type { ReviewRun } from '../review/reviewer.js';
import { fail, ok, type Result } from '../result.js';
import { DOC_NAMES } from '../tinysdd/change-types.js';
import { blank, type Core, type ListCache, type Prepared } from './core.js';
import type { FeatureDeps } from './ports.js';
import { prepareFeature } from './prepare.js';
import { driveInterview } from './interview-step.js';
import { deleteInterview, interviewKey, loadInterviews, saveInterview, type StoredInterview } from './interview-store.js';
import { reviewingStep } from './review-step.js';
import { writingStep } from './writer-step.js';
import { answerThread } from './threads.js';
import { flushLedger } from './usage.js';
import { featureKey, runKey, type Change, type Ctx } from './step-kit.js';
import { isActiveDocState, loadFeatures, saveFeature, withVersion, type DocLoopState, type StoredDocLoop, type StoredFeature } from './store.js';

/**
 * The document loop of every project: the stored features, the loops that run, and the comment threads. One writer or reviewer process
 * works per document; the pump gives each project one pass at a time and the pass only starts work, it never waits for a Pi process.
 */
export class FeatureEngine implements Core {
  private readonly features = new Map<string, StoredFeature>();
  private readonly loaded = new Set<string>();
  private readonly runs = new Map<string, ReviewRun>();
  private readonly working = new Map<string, Promise<void>>();
  private readonly lists = new Map<string, ListCache>();
  private readonly interviewMap = new Map<string, StoredInterview>();
  private readonly interviewRuns = new Map<string, ReviewRun>();
  private readonly pump: ProjectPump;

  constructor(readonly deps: FeatureDeps) {
    this.pump = new ProjectPump({ projects: deps.projects, pass: (project) => this.pass(project), announce: deps.announce, label: 'document loop' });
  }

  start(): void {
    this.pump.start();
  }

  /** Stops following and aborts every process that works; what was stored stays, and the next start resumes it. */
  async close(): Promise<void> {
    this.pump.shutdown();
    await Promise.all([...this.runs.values(), ...this.interviewRuns.values()].map((run) => run.stop()));
    await this.settled();
  }

  async settled(): Promise<void> {
    await this.pump.settled();
    while (this.working.size > 0) {
      await Promise.all([...this.working.values()]);
    }
  }

  /** Resolves when the project has nothing left to do; for tests. */
  async idle(projectId: string): Promise<void> {
    await this.pump.idle(projectId);
    while (this.working.size > 0) {
      await Promise.all([...this.working.values()]);
      await this.pump.idle(projectId);
    }
  }

  request(projectId: string): void {
    this.pump.request(projectId);
  }

  get(key: string): StoredFeature | undefined {
    return this.features.get(key);
  }

  record(projectId: string, featureId: string): StoredFeature {
    return this.features.get(featureKey(projectId, featureId)) ?? blank(projectId, featureId, this.deps.now().toISOString());
  }

  update(key: string, change: (feature: StoredFeature) => StoredFeature): StoredFeature | undefined {
    const [projectId = '', featureId = ''] = key.split('\u0000');
    const base = this.features.get(key) ?? blank(projectId, featureId, this.deps.now().toISOString());
    const next = { ...change(base), updatedAt: this.deps.now().toISOString() };
    this.features.set(key, next);
    const saved = saveFeature(this.deps.dataDir, next);
    if (!saved.ok) {
      this.deps.announce(`document loop: ${saved.error.message}`);
    }
    return next;
  }

  transition(key: string, doc: DocName, from: readonly DocLoopState[], change: Change): StoredDocLoop | undefined {
    const current = this.features.get(key)?.docs[doc];
    if (current === undefined || !from.includes(current.state)) {
      return undefined;
    }
    const now = this.deps.now().toISOString();
    const next = { ...change(current), updatedAt: now };
    this.update(key, (feature) => ({ ...feature, docs: { ...feature.docs, [doc]: next } }));
    this.announceKey(key);
    return next;
  }

  observe(key: string, doc: DocName, digest: string | null, cause: 'observed' | 'writer' | 'proposal'): void {
    if (digest !== null) {
      this.update(key, (feature) => withVersion(feature, doc, { digest, at: this.deps.now().toISOString(), cause }));
    }
  }

  setRun(key: string, run: ReviewRun | undefined): void {
    if (run === undefined) {
      this.runs.delete(key);
    } else {
      this.runs.set(key, run);
      this.stopIfClosed(run);
    }
  }

  /** A run that starts while the engine closes is not in the list close() stopped; without this it would keep close() waiting for ever. */
  private stopIfClosed(run: ReviewRun): void {
    if (this.pump.closed) {
      run.stop().catch(() => undefined);
    }
  }

  setThreadRun(key: string, run: ReviewRun | undefined): void {
    this.setRun(key, run);
  }

  /** True once some run's model works on its prompt; a run that only starts its process does not count. */
  get turnRunning(): boolean {
    return [...this.runs.values(), ...this.interviewRuns.values()].some((run) => run.transcript.isWorking);
  }

  hasRun(key: string): boolean {
    return this.runs.has(key);
  }

  runOf(key: string, doc: DocName): ReviewRun | undefined {
    return this.runs.get(runKey(key, doc));
  }

  /** The writer or reviewer of the document that works now, with the round it works on. */
  liveRun(projectId: string, featureId: string, doc: DocName): { readonly round: number; readonly run: ReviewRun } | undefined {
    const key = featureKey(projectId, featureId);
    const run = this.runs.get(runKey(key, doc));
    const loop = this.features.get(key)?.docs[doc];
    return run === undefined || loop === undefined ? undefined : { round: loop.rounds.at(-1)?.n ?? 0, run };
  }

  prepare(projectId: string, featureId: string): Promise<Result<Prepared>> {
    return prepareFeature(this.deps, projectId, featureId);
  }

  kick(project: LoopProject, key: string, featureId: string, threadId: string): void {
    this.spawn(`${key}\u0000thread\u0000${threadId}`, project.ref.id, () => answerThread({ host: this, project, key, featureId, threadId }));
  }

  /** The last `change list` the loop read for the project. */
  listOf(projectId: string): ListCache | undefined {
    return this.lists.get(projectId);
  }

  interview(projectId: string, id: string): StoredInterview | undefined {
    this.load(projectId);
    return this.interviewMap.get(interviewKey(projectId, id));
  }

  interviews(projectId: string): readonly StoredInterview[] {
    this.load(projectId);
    return [...this.interviewMap.values()].filter((interview) => interview.projectId === projectId);
  }

  putInterview(next: StoredInterview): StoredInterview {
    const stamped = { ...next, updatedAt: this.deps.now().toISOString() };
    this.interviewMap.set(interviewKey(next.projectId, next.id), stamped);
    const saved = saveInterview(this.deps.dataDir, stamped);
    if (!saved.ok) {
      this.deps.announce(`document loop: ${saved.error.message}`);
    }
    return stamped;
  }

  dropInterview(projectId: string, id: string): Result<void> {
    this.interviewMap.delete(interviewKey(projectId, id));
    return deleteInterview(this.deps.dataDir, projectId, id);
  }

  setInterviewRun(projectId: string, id: string, run: ReviewRun | undefined): void {
    if (run === undefined) {
      this.interviewRuns.delete(interviewKey(projectId, id));
    } else {
      this.interviewRuns.set(interviewKey(projectId, id), run);
      this.stopIfClosed(run);
    }
  }

  interviewRun(projectId: string, id: string): ReviewRun | undefined {
    return this.interviewRuns.get(interviewKey(projectId, id));
  }

  private announceKey(key: string): void {
    const [projectId = ''] = key.split('\u0000');
    this.deps.projects.get(projectId)?.announce('features');
  }

  private spawn(id: string, projectId: string, work: () => Promise<void>): void {
    if (this.working.has(id) || this.pump.closed) {
      return;
    }
    const task = work()
      .catch((error: unknown) => {
        this.deps.announce(`document loop: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        this.working.delete(id);
        this.pump.request(projectId);
      });
    this.working.set(id, task);
  }

  private load(projectId: string): void {
    if (this.loaded.has(projectId)) {
      return;
    }
    this.loaded.add(projectId);
    this.loadInterviewsOf(projectId);
    const stored = loadFeatures(this.deps.dataDir, projectId);
    if (!stored.ok) {
      this.deps.announce(`document loop: ${stored.error.message}`);
      return;
    }
    for (const name of stored.value.skipped) {
      this.deps.announce(`document loop: ${name} could not be read and was left in place`);
    }
    for (const feature of stored.value.features) {
      this.features.set(featureKey(projectId, feature.featureId), feature);
    }
  }

  private loadInterviewsOf(projectId: string): void {
    const stored = loadInterviews(this.deps.dataDir, projectId);
    if (!stored.ok) {
      this.deps.announce(`document loop: ${stored.error.message}`);
      return;
    }
    for (const name of stored.value.skipped) {
      this.deps.announce(`document loop: interview ${name} could not be read and was left in place`);
    }
    for (const interview of stored.value.interviews) {
      this.interviewMap.set(interviewKey(projectId, interview.id), interview);
    }
  }

  private async pass(project: LoopProject): Promise<void> {
    const projectId = project.ref.id;
    this.load(projectId);
    const support = await this.deps.support.check(project.ref.path);
    if (!support.ok || !support.value.ok) {
      return;
    }
    const listed = await this.deps.client.changeList(project.ref.path);
    if (listed.ok) {
      const before = JSON.stringify(this.lists.get(projectId)?.entries);
      this.lists.set(projectId, { entries: listed.value, readAt: this.deps.now().toISOString() });
      // The snapshot's `documentLoop` is built from this read: tell the page when it changed, or it waits for the next unrelated event.
      if (before !== JSON.stringify(listed.value)) {
        project.announce('features');
      }
    }
    for (const feature of [...this.features.values()].filter((item) => item.projectId === projectId)) {
      this.resume(project, feature);
    }
    for (const interview of this.interviews(projectId).filter((item) => item.phase === 'turn' || item.phase === 'finishing')) {
      this.spawn(`${interviewKey(projectId, interview.id)}\u0000interview`, projectId, () => driveInterview(this, project, interview.id));
    }
  }

  private resume(project: LoopProject, feature: StoredFeature): void {
    const key = featureKey(project.ref.id, feature.featureId);
    for (const doc of DOC_NAMES) {
      const loop = feature.docs[doc];
      if (loop !== undefined && isActiveDocState(loop.state)) {
        const ctx: Ctx = { host: this, project, key, featureId: feature.featureId, doc };
        this.spawn(runKey(key, doc), project.ref.id, () => this.drive(ctx));
      }
    }
    this.flushWaiting(project, feature);
    for (const thread of feature.threads) {
      if (thread.state === 'open' || thread.state === 'answering') {
        if (thread.state === 'answering' && !this.working.has(`${key}\u0000thread\u0000${thread.id}`)) {
          this.update(key, (current) => ({ ...current, threads: current.threads.map((item) => (item.id === thread.id ? { ...item, state: 'open' } : item)) }));
        }
        this.kick(project, key, feature.featureId, thread.id);
      }
    }
  }

  /** What a restart left unwritten in the ledger (#273) is written now, once. */
  private flushWaiting(project: LoopProject, feature: StoredFeature): void {
    const key = featureKey(project.ref.id, feature.featureId);
    if ((feature.usage ?? []).some((entry) => entry.ledger === 'pending' || entry.ledger === 'recording')) {
      this.spawn(`${key}\u0000usage`, project.ref.id, () => flushLedger(this, { key, projectPath: project.ref.path, featureId: feature.featureId }));
    }
  }

  private async step(ctx: Ctx): Promise<boolean> {
    const state = this.features.get(ctx.key)?.docs[ctx.doc]?.state;
    if (state === 'writing') {
      return writingStep(ctx);
    }
    return state === 'reviewing' ? reviewingStep(ctx) : false;
  }

  private async drive(ctx: Ctx): Promise<void> {
    for (;;) {
      const more = await this.step(ctx);
      if (!more || this.pump.closed) {
        break;
      }
    }
    ctx.project.announce('features');
  }
}

export function noFeature(featureId: string): Result<never> {
  return fail('FEATURE_NOT_FOUND', `The project has no change "${featureId}".`);
}

export { ok };
