// The CLI arguments of the commands that change project state. Every value is passed as `--flag=value`, so a
// value can never be taken for another flag, whatever it contains.
import type { ActionName } from '../api/contract.js';

export type ReviewVerdict = 'accepted' | 'revision' | 'blocked';

export const REVIEW_VERDICTS: readonly ReviewVerdict[] = ['accepted', 'revision', 'blocked'];

/** `worker stop` waits this long for the launcher to finish; it stays below the client's timeout. */
export const STOP_WAIT_MS = 15_000;

export interface ApproveRequest {
  readonly taskId: string;
  readonly by: string;
  readonly reason: string;
}

export interface StartRequest {
  readonly taskId: string;
  /** Without one the CLI picks the task's worker or the default worker. */
  readonly worker?: string;
  /** The run this one builds on: a revision continues from its retained candidate. */
  readonly baseRun?: string;
}

export interface StopRequest {
  readonly launchId: string;
}

/** `go`: approve the task (unless it is approved and current) and start its worker. */
export interface GoRequest {
  readonly taskId: string;
  readonly by: string;
  readonly reason: string;
  readonly worker?: string;
}

/** `ok`: apply the run (unless it is applied) and record the accepted verdict; without `evidence` the newest review report is the evidence. */
export interface OkRequest {
  readonly taskId: string;
  readonly by: string;
  readonly runId?: string;
  readonly evidence?: string;
}

/** `send-back`: write the remark as a file under docs/reviews/<task>/, record a revision verdict with it as evidence, and start the worker on the run. */
export interface SendBackRequest {
  readonly taskId: string;
  readonly by: string;
  readonly remark: string;
  readonly runId: string;
  readonly worker?: string;
}

export interface ApplyRequest {
  readonly taskId: string;
  readonly runId: string;
  readonly by: string;
}

export interface VerifyRequest {
  readonly taskId: string;
  readonly runId: string;
}

export interface ReviewRequest {
  readonly taskId: string;
  readonly verdict: ReviewVerdict;
  /** Optional file of the project that holds the review notes; the daemon writes one when omitted. */
  readonly evidence?: string;
  readonly by: string;
}

export interface AcceptFeatureRequest {
  readonly feature: string;
  readonly by: string;
  readonly reason: string;
}

export function approveArgs(request: ApproveRequest): string[] {
  return ['task', 'approve', `--id=${request.taskId}`, `--by=${request.by}`, `--reason=${request.reason}`];
}

export function startArgs(request: StartRequest): string[] {
  return ['worker', 'start', `--task=${request.taskId}`, ...(request.worker === undefined ? [] : [`--worker=${request.worker}`]), ...(request.baseRun === undefined ? [] : [`--base-run=${request.baseRun}`])];
}

export function stopArgs(request: StopRequest): string[] {
  return ['worker', 'stop', `--id=${request.launchId}`, `--wait-ms=${String(STOP_WAIT_MS)}`];
}

export function applyArgs(request: ApplyRequest): string[] {
  return ['task', 'apply', `--id=${request.taskId}`, `--run=${request.runId}`, `--by=${request.by}`];
}

export function verifyArgs(request: VerifyRequest): string[] {
  return ['task', 'verify', `--id=${request.taskId}`, `--run=${request.runId}`];
}

export function reviewArgs(request: ReviewRequest): string[] {
  return ['task', 'review', `--id=${request.taskId}`, `--verdict=${request.verdict}`, ...(request.evidence === undefined ? [] : [`--evidence=${request.evidence}`]), `--by=${request.by}`];
}

export function acceptFeatureArgs(request: AcceptFeatureRequest): string[] {
  return ['feature', 'accept', `--feature=${request.feature}`, `--by=${request.by}`, `--reason=${request.reason}`];
}

/** What the page is told about a finished action. */
export interface ActionContext {
  readonly action: ActionName;
  readonly taskId: string | null;
  readonly launchId: string | null;
}
