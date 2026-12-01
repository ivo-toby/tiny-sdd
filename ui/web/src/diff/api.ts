import type { DiffFeatureData, DiffLinesData, DiffRunData } from '../../../src/diff/contract.js';
import { call, GET, hasKeys, narrow, projectUrl, type Reply } from '../api.js';
import type { DiffSubject, ScopeName } from './paths.js';

function isFile(value: unknown): boolean {
  return hasKeys(value, ['path', 'status', 'scope', 'hidden', 'hunks']) && Array.isArray(value['hunks']);
}

function isSet(value: unknown): boolean {
  return value === null || (hasKeys(value, ['files', 'omittedFiles', 'added', 'removed']) && Array.isArray(value['files']) && value['files'].every(isFile));
}

export function isRunDiff(value: unknown): value is DiffRunData {
  return hasKeys(value, ['runId', 'scope', 'chain', 'notes', 'set', 'unavailable', 'limits']) && Array.isArray(value['chain']) && Array.isArray(value['notes']) && isSet(value['set']);
}

export function isFeatureDiff(value: unknown): value is DiffFeatureData {
  return hasKeys(value, ['feature', 'groups', 'skipped', 'overlaps']) && Array.isArray(value['groups']) && value['groups'].every((group: unknown) => hasKeys(group, ['taskId', 'data']) && isRunDiff(group['data']));
}

function isLines(value: unknown): value is DiffLinesData {
  return hasKeys(value, ['path', 'from', 'lines', 'eof']) && Array.isArray(value['lines']);
}

function subjectUrl(projectId: string, subject: DiffSubject): string {
  const base = projectUrl(projectId);
  const id = encodeURIComponent(subject.id);
  if (subject.kind === 'run') {
    return `${base}/runs/${id}/diff`;
  }
  return subject.kind === 'task' ? `${base}/tasks/${id}/diff` : `${base}/features/${id}/diff`;
}

export async function getRunOrTaskDiff(projectId: string, subject: DiffSubject, scope: ScopeName): Promise<Reply<DiffRunData>> {
  return narrow(await call(`${subjectUrl(projectId, subject)}?scope=${scope}`, GET), isRunDiff, 'the changes');
}

export async function getFeatureDiff(projectId: string, feature: string): Promise<Reply<DiffFeatureData>> {
  return narrow(await call(subjectUrl(projectId, { kind: 'feature', id: feature }), GET), isFeatureDiff, 'the changes of the feature');
}

export interface LinesAsk {
  readonly runId: string;
  readonly path: string;
  readonly from: number;
  readonly count: number;
}

export async function getLines(projectId: string, ask: LinesAsk): Promise<Reply<DiffLinesData>> {
  const { runId, path, from, count } = ask;
  const query = new URLSearchParams({ path, from: String(from), count: String(count) });
  return narrow(await call(`${projectUrl(projectId)}/runs/${encodeURIComponent(runId)}/lines?${query.toString()}`, GET), isLines, 'the lines');
}

