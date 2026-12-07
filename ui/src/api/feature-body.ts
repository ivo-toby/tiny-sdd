import { fail, ok, type Result } from '../result.js';
import type { FeatureFromFileBody, InterviewAnswerBody } from './interview-contract.js';
import { objectOf } from './action-body.js';

const MAX_SHORT = 100;
const MAX_REASON = 2000;
const MAX_TEXT = 8000;
const MAX_QUOTE = 4000;
const MAX_PATH = 500;
const SHA = /^[a-f0-9]{64}$/u;

function need(what: string): Result<never> {
  return fail('INVALID_BODY', what);
}

function text(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && !value.includes('\0') && value.trim() !== '' && value.length <= max ? value : undefined;
}

function flag(body: Record<string, unknown>, key: string): Result<boolean | undefined> {
  const value = body[key];
  return value === undefined || typeof value === 'boolean' ? ok(value) : need(`"${key}" is true or false.`);
}

function optionalText(body: Record<string, unknown>, key: string, max: number): Result<string | undefined> {
  const value = body[key];
  if (value === undefined || value === null) {
    return ok(undefined);
  }
  const clean = text(value, max);
  return clean === undefined ? need(`"${key}" is text of at most ${String(max)} characters.`) : ok(clean);
}

export interface RunBody {
  readonly instruction?: string | undefined;
  readonly note?: string | undefined;
  readonly reviewOnly?: boolean | undefined;
  readonly reopen?: boolean | undefined;
}

/** `start` and `rounds`: every field optional. */
export function parseRunBody(raw: unknown): Result<RunBody> {
  const body = objectOf(raw, ['instruction', 'note', 'reviewOnly', 'reopen'], true);
  if (!body.ok) {
    return body;
  }
  const instruction = optionalText(body.value, 'instruction', MAX_TEXT);
  const note = optionalText(body.value, 'note', MAX_TEXT);
  const reviewOnly = flag(body.value, 'reviewOnly');
  const reopen = flag(body.value, 'reopen');
  if (!instruction.ok) {
    return instruction;
  }
  if (!note.ok) {
    return note;
  }
  if (!reviewOnly.ok) {
    return reviewOnly;
  }
  if (!reopen.ok) {
    return reopen;
  }
  return ok({ instruction: instruction.value, note: note.value, reviewOnly: reviewOnly.value, reopen: reopen.value });
}

export function parseApprove(raw: unknown): Result<{ readonly by: string; readonly digest: string }> {
  const body = objectOf(raw, ['by', 'digest']);
  if (!body.ok) {
    return body;
  }
  const by = text(body.value['by'], MAX_SHORT);
  const digest = body.value['digest'];
  if (by === undefined) {
    return need('Send "by": who is approving, at most 100 characters.');
  }
  return typeof digest === 'string' && SHA.test(digest) ? ok({ by: by.trim(), digest }) : need('Send "digest": the 64-character digest of the document as it was shown.');
}

export function parseSkip(raw: unknown): Result<{ readonly by: string; readonly reason: string }> {
  const body = objectOf(raw, ['by', 'reason']);
  if (!body.ok) {
    return body;
  }
  const by = text(body.value['by'], MAX_SHORT);
  const reason = text(body.value['reason'], MAX_REASON);
  if (by === undefined || reason === undefined) {
    return need('Send "by" (at most 100 characters) and "reason" (at most 2000): who skips the design and why.');
  }
  return ok({ by: by.trim(), reason: reason.trim() });
}

export function parseCreate(raw: unknown): Result<{ readonly id: string; readonly title: string }> {
  const body = objectOf(raw, ['id', 'title']);
  if (!body.ok) {
    return body;
  }
  const id = text(body.value['id'], MAX_SHORT);
  const title = text(body.value['title'], MAX_PATH);
  return id === undefined || title === undefined ? need('Send "id" (lowercase letters, digits, "-" and "_") and "title" (at most 500 characters).') : ok({ id, title: title.trim() });
}

export function parseDecision(raw: unknown): Result<{ readonly decision: 'send' | 'leave'; readonly reopen?: boolean | undefined }> {
  const body = objectOf(raw, ['decision', 'reopen']);
  if (!body.ok) {
    return body;
  }
  const reopen = flag(body.value, 'reopen');
  const { decision } = body.value;
  if (!reopen.ok) {
    return reopen;
  }
  return decision === 'send' || decision === 'leave' ? ok({ decision, reopen: reopen.value }) : need('Send "decision": "send" (to the writer) or "leave".');
}

export function parseComment(raw: unknown): Result<{ readonly file: string; readonly quote: string; readonly text: string }> {
  const body = objectOf(raw, ['file', 'quote', 'text']);
  if (!body.ok) {
    return body;
  }
  const file = text(body.value['file'], MAX_PATH);
  const quote = text(body.value['quote'], MAX_QUOTE);
  const comment = text(body.value['text'], MAX_TEXT);
  return file === undefined || quote === undefined || comment === undefined ? need('Send "file" (a file of the document), "quote" (the text you comment on, at most 4000 characters) and "text" (your comment, at most 8000).') : ok({ file, quote, text: comment });
}

export function parseReply(raw: unknown): Result<string> {
  const body = objectOf(raw, ['text']);
  if (!body.ok) {
    return body;
  }
  const reply = text(body.value['text'], MAX_TEXT);
  return reply === undefined ? need('Send "text": your reply, at most 8000 characters.') : ok(reply);
}

const MAX_SENTENCE = 4000;
const MAX_ANSWER = 4000;
const MAX_QUESTION_NUMBER = 1000;

export function parseSentence(raw: unknown): Result<{ readonly sentence: string }> {
  const body = objectOf(raw, ['sentence']);
  if (!body.ok) {
    return body;
  }
  const sentence = text(body.value['sentence'], MAX_SENTENCE);
  return sentence === undefined ? need(`Send "sentence": the idea in a sentence, at most ${String(MAX_SENTENCE)} characters.`) : ok({ sentence: sentence.trim() });
}

/** `question` and exactly one of `option` (an index), `text` and `delegate: true`. */
export function parseInterviewAnswer(raw: unknown): Result<InterviewAnswerBody> {
  const body = objectOf(raw, ['question', 'option', 'text', 'delegate']);
  if (!body.ok) {
    return body;
  }
  const { question } = body.value;
  const given = ['option', 'text', 'delegate'].filter((key) => body.value[key] !== undefined);
  if (typeof question !== 'number' || !Number.isInteger(question) || question < 1 || question > MAX_QUESTION_NUMBER || given.length !== 1) {
    return need('Send "question" (its number) and exactly one of "option" (the index of a suggested answer), "text" and "delegate": true.');
  }
  const answer = interviewAnswerOf(body.value);
  return answer.ok ? ok({ question, ...answer.value }) : answer;
}

function interviewAnswerOf(body: Record<string, unknown>): Result<Omit<InterviewAnswerBody, 'question'>> {
  const { option, delegate } = body;
  if (delegate !== undefined) {
    return delegate === true ? ok({ delegate: true }) : need('"delegate" is true.');
  }
  if (option !== undefined) {
    return typeof option === 'number' && Number.isInteger(option) && option >= 0 ? ok({ option }) : need('"option" is the index of a suggested answer.');
  }
  const answer = text(body['text'], MAX_ANSWER);
  return answer === undefined ? need(`"text" is your answer, at most ${String(MAX_ANSWER)} characters.`) : ok({ text: answer });
}

export function parseFromFile(raw: unknown): Result<FeatureFromFileBody> {
  const body = objectOf(raw, ['title', 'file']);
  if (!body.ok) {
    return body;
  }
  const title = text(body.value['title'], MAX_PATH);
  const file = text(body.value['file'], MAX_PATH);
  return title === undefined || file === undefined ? need('Send "title" (at most 500 characters) and "file" (the path of the brief in the project).') : ok({ title: title.trim(), file: file.trim() });
}
