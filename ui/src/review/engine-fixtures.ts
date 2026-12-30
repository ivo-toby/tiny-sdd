import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ActionData } from '../api/contract.js';
import type { AgentAnswer, ControllerHarness, HarnessFactory } from '../conversations/harness.js';
import type { ProjectRef } from '../projects/validate.js';
import { fail, ok, type Result } from '../result.js';
import type { ProjectSnapshot } from '../tinysdd/snapshot.js';
import type { ApplyRequest, ReviewRequest, StartRequest, VerifyRequest } from '../tinysdd/action-args.js';
import type { Launch, Task, TaskVerification, VerifyResult } from '../tinysdd/types.js';
import type { LoopClient, LoopProject } from './ports.js';

const LAUNCH_DIGITS = 8;
export const NOW = '2026-12-01T10:00:00.000Z';
const CLOCK_STEP_MS = 10;
/** The time a launch of a test starts: later than anything the clock below reaches within a test. */
export const LATER = '2026-12-01T12:00:00.000Z';

/** A clock that moves forward a little at every reading, so "after" is well defined without waiting. */
export function makeClock(): () => Date {
  let at = Date.parse(NOW);
  return () => {
    at += CLOCK_STEP_MS;
    return new Date(at);
  };
}
export const OPERATOR_LABEL = 'tiny-sdd-ui review loop, delegated by ivo';

export function makeTask(id: string, patch: Partial<Task> = {}): Task {
  return { id, feature: null, brief: 'docs/brief.md', title: null, summary: null, status: 'ready', order: 1, dependsOn: [], dependents: [], blockedBy: [], allow: [], protect: [], worker: null, workerReason: null, approval: null, review: null, applied: null, closure: null, verifications: [], raw: {}, ...patch };
}

export function makeLaunch(id: string, task: string, patch: Partial<Launch> = {}): Launch {
  return { id, task, worker: 'small', state: 'finished', pid: null, startedAt: LATER, finishedAt: null, runId: null, outcome: 'completed', stopRequestedAt: null, errorCode: null, errorMessage: null, raw: { request: {}, result: null }, ...patch };
}

/** The retained folder of a run, as far as the reviewer's material reads it. */
export function writeRun(project: string, runId: string, taskId: string, extra: { readonly baseRunId?: string; readonly brief?: string } = {}): void {
  const { baseRunId, brief = 'Make add() work.' } = extra;
  const folder = join(project, '.tinysdd', 'runs', runId);
  mkdirSync(folder, { recursive: true });
  const packet = { taskId, brief: { path: 'docs/brief.md', text: brief }, allowedPaths: ['src/a.ts'], protectedPaths: [], context: { path: 'docs/context.md' }, checks: { path: 'docs/checks.md' } };
  writeFileSync(join(folder, 'packet.json'), JSON.stringify(packet));
  writeFileSync(join(folder, 'result.json'), JSON.stringify({ taskId, outcome: 'completed', changedPaths: [{ path: 'src/a.ts', change: 'modified' }], scopeViolations: [], ...(baseRunId === undefined ? {} : { baseRun: { id: baseRunId } }), workerObservedChecks: { runs: [{ checkId: 'unit', outcome: 'passed', exitCode: 0 }] } }));
  writeFileSync(join(folder, 'patch.diff'), '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-x\n+y\n');
}

/** A project whose snapshot the test changes by hand; it stands in for the hub's live state. */
export class FakeProject implements LoopProject {
  tasks: Task[] = [];
  launches: Launch[] = [];
  announced = 0;
  private readonly listeners = new Set<() => void>();

  constructor(
    readonly ref: ProjectRef,
    readonly path: string,
  ) {}

  snapshot(): ProjectSnapshot {
    return { tasks: this.tasks, next: null, launches: this.launches, workers: {}, usage: {}, features: {}, refreshedAt: NOW, lastError: null };
  }

  refresh(): Promise<void> {
    return Promise.resolve();
  }

  announce(): void {
    this.announced += 1;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  clearTasks(): void {
    this.tasks = [];
  }

  addTask(task: Task): void {
    if (!this.tasks.some((item) => item.id === task.id)) {
      this.tasks = [...this.tasks, task];
    }
  }

  addLaunch(launch: Launch): void {
    this.launches = [...this.launches, launch];
  }

  setTask(id: string, patch: Partial<Task>): void {
    this.tasks = this.tasks.map((task) => (task.id === id ? { ...task, ...patch } : task));
  }

  setLaunch(id: string, patch: Partial<Launch>): void {
    this.launches = this.launches.map((launch) => (launch.id === id ? { ...launch, ...patch } : launch));
  }
}

export type Failing = Partial<Record<'start' | 'apply' | 'review' | 'accept' | 'verify', string>>;

/** What the fake `task verify` does: record a passing or a failing verification, or fail the way the CLI refuses. */
export type VerifyMode = 'passed' | 'failed' | 'refused';

export function makeVerification(runId: string, status: 'passed' | 'failed', patch: Partial<TaskVerification> = {}): TaskVerification {
  const checks = status === 'passed' ? [{ id: 'unit', outcome: 'passed', exitCode: 0, timedOut: false, durationMs: 7, truncated: false, tail: 'ok\n' }] : [{ id: 'unit', outcome: 'failed', exitCode: 1, timedOut: false, durationMs: 7, truncated: false, tail: 'boom\n' }];
  return { verificationId: `verify-${runId.slice(-LAUNCH_DIGITS)}`, runId, status, verifiedAt: LATER, current: true, staleReasons: [], checks, ...patch };
}

/** Records every call and changes the fake project the way the CLI would; `failing` makes one command refuse. */
export class FakeClient implements LoopClient {
  readonly calls: string[] = [];
  readonly starts: StartRequest[] = [];
  readonly reviews: ReviewRequest[] = [];
  failing: Failing = {};
  /** What `verifyRun` does next. */
  verifying: VerifyMode = 'passed';
  readonly verifies: VerifyRequest[] = [];
  private launchNumber = 0;

  constructor(
    private readonly project: FakeProject,
    private readonly clock: () => Date,
  ) {}

  private done(action: ActionData['action'], request: { taskId: string }, launchId: string | null = null): Result<ActionData> {
    return ok({ action, taskId: request.taskId, launchId, warnings: [] });
  }

  startWorker(_path: string, request: StartRequest): Promise<Result<ActionData>> {
    this.calls.push(`start ${request.taskId} base=${request.baseRun ?? '-'}`);
    this.starts.push(request);
    if (this.failing.start !== undefined) {
      return Promise.resolve(fail('TINYSDD_ERROR', this.failing.start));
    }
    this.launchNumber += 1;
    const id = `launch-${String(this.launchNumber).padStart(LAUNCH_DIGITS, '0')}-0000-0000-0000-000000000000`;
    this.project.launches = [...this.project.launches, makeLaunch(id, request.taskId, { state: 'running', outcome: null, startedAt: this.clock().toISOString() })];
    return Promise.resolve(this.done('start', request, id));
  }

  applyRun(_path: string, request: ApplyRequest): Promise<Result<ActionData>> {
    this.calls.push(`apply ${request.taskId} ${request.runId} by=${request.by}`);
    if (this.failing.apply !== undefined) {
      return Promise.resolve(fail('TINYSDD_ERROR', this.failing.apply));
    }
    this.project.setTask(request.taskId, { applied: { runId: request.runId, appliedAt: NOW, files: 1 } });
    return Promise.resolve(this.done('apply', request));
  }

  verifyRun(_path: string, request: VerifyRequest): Promise<Result<VerifyResult>> {
    this.calls.push(`verify ${request.taskId} ${request.runId}`);
    this.verifies.push(request);
    if (this.verifying === 'refused') {
      return Promise.resolve(fail('TINYSDD_ERROR', this.failing.verify ?? 'checks cannot run', undefined));
    }
    const verification = makeVerification(request.runId, this.verifying, { verifiedAt: this.clock().toISOString() });
    const task = this.project.tasks.find((item) => item.id === request.taskId);
    this.project.setTask(request.taskId, { verifications: [...(task?.verifications ?? []).filter((item) => item.runId !== request.runId), verification] });
    return Promise.resolve(ok({ verification }));
  }

  reviewTask(_path: string, request: ReviewRequest): Promise<Result<ActionData>> {
    this.calls.push(`review ${request.taskId} ${request.verdict} evidence=${request.evidence ?? ''} by=${request.by}`);
    this.reviews.push(request);
    const refusal = request.verdict === 'accepted' ? this.failing.accept : this.failing.review;
    if (refusal !== undefined) {
      return Promise.resolve(fail('TINYSDD_ERROR', refusal));
    }
    const reviewedAt = this.clock().toISOString();
    this.project.setTask(request.taskId, { review: { verdict: request.verdict, by: request.by, reviewedAt, current: null, appliedFromRun: null } });
    return Promise.resolve(this.done('review', request));
  }
}

export const HANG = '@@hang';
export const CRASH = '@@crash';

export type Script = (round: number, message: string) => string;

/** What the fake reviewer was asked, in order. */
export class Starts {
  readonly messages: string[] = [];
  /** The most reviewers that were between their question and their answer at the same time. */
  most = 0;
  private active = 0;

  begin(text: string): void {
    this.messages.push(text);
    this.active += 1;
    this.most = Math.max(this.most, this.active);
  }

  end(): void {
    this.active = Math.max(0, this.active - 1);
  }

  get count(): number {
    return this.messages.length;
  }
}

/** A reviewer that answers from `script` by round; every start is counted in `tally`. */
export function scriptedFactory(script: Script, tally: Starts): HarnessFactory {
  return (_options, handlers) => {
    let answer: AgentAnswer = { text: '', stopReason: 'stop' };
    let aborted = false;
    const harness: ControllerHarness = {
      alive: true,
      start: () => Promise.resolve(ok(undefined)),
      clearQueue: () => Promise.resolve(ok(undefined)),
      send: (text) => {
        tally.begin(text);
        const round = Number(/Round: (\d+)/u.exec(text)?.[1] ?? '0');
        const next = script(round, text);
        if (next === CRASH) {
          setTimeout(() => {
            handlers.onExit({ unexpected: true, detail: 'exit code 1' });
          }, 1);
        } else if (next !== HANG) {
          answer = { text: next, stopReason: 'stop' };
          setTimeout(() => {
            handlers.onEvent({ type: 'turn_started' });
            handlers.onEvent({ type: 'turn_settled', aborted: false });
          }, 1);
        }
        return Promise.resolve(ok('started'));
      },
      abort: () => {
        aborted = true;
        setTimeout(() => {
          handlers.onEvent({ type: 'turn_settled', aborted });
        }, 1);
        return Promise.resolve(ok(undefined));
      },
      history: () => Promise.resolve(ok([])),
      lastAnswer: () => {
        tally.end();
        return Promise.resolve(ok(answer));
      },
      turnUsage: () => Promise.resolve(ok(null)),
      stop: () => Promise.resolve(),
    };
    return harness;
  };
}

export function findingsAnswer(findings: { id: string; class: string }[]): string {
  const full = findings.map((finding) => ({ ...finding, file: 'src/a.ts', line: 1, title: `Problem ${finding.id}`, wrong: 'it is wrong', expected: 'it is right', why: 'the brief' }));
  const block = { tinysddReview: 1, verdict: full.length === 0 ? 'clean' : 'findings', summary: full.length === 0 ? 'Nothing found.' : 'Problems found.', findings: full };
  return `I read the files.\n\n\`\`\`json\n${JSON.stringify(block)}\n\`\`\`\n`;
}
