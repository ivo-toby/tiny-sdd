import type { DocName, DocumentView, FeatureCreated, FeatureDetail, FeaturesData } from '../../src/api/feature-contract.js';
import type { InterviewAnswerBody, InterviewView } from '../../src/api/interview-contract.js';
import { call, GET, hasKeys, isRecord, narrow, post, projectUrl, type Reply } from './api.js';

function isFeatures(value: unknown): value is FeaturesData {
  return hasKeys(value, ['support', 'settings', 'features']) && Array.isArray(value['features']);
}

function isDocument(value: unknown): value is DocumentView {
  return hasKeys(value, ['feature', 'doc', 'state', 'files', 'actions', 'threads', 'below', 'settings', 'registration']) && Array.isArray(value['files']) && Array.isArray(value['threads']) && Array.isArray(value['below']);
}

function isDetail(value: unknown): value is FeatureDetail {
  return hasKeys(value, ['summary', 'documents', 'registration', 'decisions']) && hasKeys(value['summary'], ['id', 'waits']);
}

function isCreated(value: unknown): value is FeatureCreated {
  return hasKeys(value, ['id', 'title', 'stage']);
}

function featuresUrl(projectId: string): string {
  return `${projectUrl(projectId)}/features`;
}

/** A feature of a project, and one of its documents when `doc` is set. */
export interface FeatureTarget {
  readonly projectId: string;
  readonly feature: string;
  readonly doc: DocName | null;
}

function featureUrl(projectId: string, feature: string): string {
  return `${featuresUrl(projectId)}/${encodeURIComponent(feature)}`;
}

function docUrl(projectId: string, feature: string, doc: DocName): string {
  return `${featureUrl(projectId, feature)}/documents/${doc}`;
}

export async function getFeatures(projectId: string): Promise<Reply<FeaturesData>> {
  return narrow(await call(featuresUrl(projectId), GET), isFeatures, 'the features');
}

export async function getFeatureDetail(projectId: string, feature: string): Promise<Reply<FeatureDetail>> {
  return narrow(await call(featureUrl(projectId, feature), GET), isDetail, 'the feature');
}

export async function getDocument(projectId: string, feature: string, doc: DocName): Promise<Reply<DocumentView>> {
  return narrow(await call(docUrl(projectId, feature, doc), GET), isDocument, 'the document');
}

/** Every other call of the loop: the path under the document or the feature, and its body. The answers are not needed, the page reads the document again. */
export async function postFeature(at: FeatureTarget, path: string, body: object): Promise<Reply<Record<string, unknown>>> {
  const base = at.doc === null ? featureUrl(at.projectId, at.feature) : docUrl(at.projectId, at.feature, at.doc);
  return narrow(await call(`${base}/${path}`, post(body)), isRecord, 'the answer');
}

/** The stream of one round's writer or reviewer. */
export function roundStreamUrl(at: { readonly projectId: string; readonly feature: string; readonly doc: DocName }, round: number, after: number): string {
  return `${docUrl(at.projectId, at.feature, at.doc)}/rounds/${String(round)}/stream${after > 0 ? `?after=${String(after)}` : ''}`;
}

function isInterview(value: unknown): value is InterviewView {
  return hasKeys(value, ['id', 'sentence', 'phase', 'questions', 'maxQuestions']) && Array.isArray(value['questions']);
}

function interviewUrl(projectId: string, interview: string): string {
  return `${projectUrl(projectId)}/interviews/${encodeURIComponent(interview)}`;
}

export async function startInterview(projectId: string, sentence: string): Promise<Reply<InterviewView>> {
  return narrow(await call(`${projectUrl(projectId)}/interviews`, post({ sentence })), isInterview, 'the interview');
}

export async function answerInterview(projectId: string, interview: string, body: InterviewAnswerBody): Promise<Reply<InterviewView>> {
  return narrow(await call(`${interviewUrl(projectId, interview)}/answer`, post(body)), isInterview, 'the interview');
}

/** `enough`, `retry` and `discard`: no body, and the page reads the list again. */
export async function interviewStep(projectId: string, interview: string, step: 'enough' | 'retry' | 'discard'): Promise<Reply<Record<string, unknown>>> {
  return narrow(await call(`${interviewUrl(projectId, interview)}/${step}`, post({})), isRecord, 'the answer');
}

export async function createFromFile(projectId: string, title: string, file: string): Promise<Reply<FeatureCreated>> {
  return narrow(await call(`${featuresUrl(projectId)}/from-file`, post({ title, file })), isCreated, 'the new feature');
}
