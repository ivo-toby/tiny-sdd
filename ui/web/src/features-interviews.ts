import type { InterviewAnswerBody } from '../../src/api/interview-contract.js';
import * as featuresApi from './features-api.js';
import { act, refuse } from './features-controller.js';
import { features } from './features-store.js';

/** The key of every busy label of one interview: its buttons lock together while a call of it is out. */
export function interviewBusy(interviewId: string): string {
  return `iv:${interviewId}`;
}

/** The interview of a sentence: refused before anything is stored when the writer cannot run. True when it started. */
export async function startInterview(sentence: string): Promise<boolean> {
  const { projectId } = features.list;
  if (projectId === null || sentence.trim() === '') {
    return refuse('Write the idea in a sentence first.');
  }
  return act('interview-start', () => featuresApi.startInterview(projectId, sentence.trim()));
}

export function answerInterview(interviewId: string, label: string, body: InterviewAnswerBody): Promise<boolean> {
  const { projectId } = features.list;
  return projectId === null ? Promise.resolve(false) : act(`${interviewBusy(interviewId)}:${label}`, () => featuresApi.answerInterview(projectId, interviewId, body));
}

export function interviewStep(interviewId: string, step: 'enough' | 'retry' | 'discard'): Promise<boolean> {
  const { projectId } = features.list;
  return projectId === null ? Promise.resolve(false) : act(`${interviewBusy(interviewId)}:${step}`, () => featuresApi.interviewStep(projectId, interviewId, step));
}

/** "I have a brief already": a feature from a file of the project. True when it was made. */
export async function createFromFile(title: string, file: string): Promise<boolean> {
  const { projectId } = features.list;
  if (projectId === null || title.trim() === '' || file.trim() === '') {
    return refuse('Give the brief a title and name the file of the project that holds it.');
  }
  return act('from-file', () => featuresApi.createFromFile(projectId, title.trim(), file.trim()), { success: 'The feature is made and the file is its brief. Read it, then send it to review or approve it.' });
}
