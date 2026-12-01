import type { ReviewStartData, ReviewStopData, TaskReviewData } from '../../src/api/review-contract.js';
import { call, GET, hasKeys, narrow, post, projectUrl, type Reply } from './api.js';

function isTaskReview(value: unknown): value is TaskReviewData {
  return hasKeys(value, ['settings', 'loop', 'reports']) && hasKeys(value['settings'], ['enabled', 'threshold', 'maxRounds']) && hasKeys(value['reports'], []);
}

function isStopped(value: unknown): value is ReviewStopData {
  return hasKeys(value, ['stopped']);
}

function isStarted(value: unknown): value is ReviewStartData {
  return hasKeys(value, ['loop']);
}

function loopUrl(projectId: string, taskId: string): string {
  return `${projectUrl(projectId)}/tasks/${encodeURIComponent(taskId)}/review-loop`;
}

export async function getTaskReview(projectId: string, taskId: string): Promise<Reply<TaskReviewData>> {
  return narrow(await call(loopUrl(projectId, taskId), GET), isTaskReview, 'the review of the task');
}

export async function stopReview(projectId: string, taskId: string): Promise<Reply<ReviewStopData>> {
  return narrow(await call(`${loopUrl(projectId, taskId)}/stop`, post({})), isStopped, 'the stop result');
}

export async function startReview(projectId: string, taskId: string, runId: string): Promise<Reply<ReviewStartData>> {
  return narrow(await call(`${loopUrl(projectId, taskId)}/start`, post({ runId })), isStarted, 'the review start');
}

/** The stream of one round's reviewer; `after` is the last frame the page has. */
export function reviewStreamUrl(projectId: string, taskId: string, round: number, after: number): string {
  return `${loopUrl(projectId, taskId)}/rounds/${String(round)}/stream${after > 0 ? `?after=${String(after)}` : ''}`;
}
