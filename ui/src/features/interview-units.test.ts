import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { asks, finishes } from './engine-rig.js';
import { parseInterviewTurn } from './interview-answer.js';
import { baseId, slugOf, uniqueId } from './interview-create.js';
import { titleFromSentence } from './interview-model.js';
import { buildBriefInstruction, DELEGATED_TEXT } from './interview-prompt.js';
import { deleteInterview, interviewSessionFile, loadInterviews, newInterview, saveInterview } from './interview-store.js';

const FENCE = '```';
const block = (value: unknown): string => `Text.\n\n${FENCE}json\n${JSON.stringify(value)}\n${FENCE}\n`;

describe('the interview reply parser', () => {
  it('reads a question with its options and an optional estimate, and a done block', () => {
    assert.deepEqual(parseInterviewTurn(asks('Who?', ['A', 'B'], 4)), { kind: 'question', question: 'Who?', options: ['A', 'B'], estimate: 4 });
    assert.deepEqual(parseInterviewTurn(asks('Who?', ['A', 'B'])), { kind: 'question', question: 'Who?', options: ['A', 'B'], estimate: null });
    const done = parseInterviewTurn(finishes({ open: ['What if?'] }));
    assert.equal(done?.kind, 'done');
  });

  it('shows everything that does not parse as a plain question, whole', () => {
    for (const reply of [
      'What now?',
      block({ tinysddInterview: 1, status: 'question', question: 'Q', options: ['only one'] }),
      block({ tinysddInterview: 1, status: 'question', question: 'Q', options: ['a', 'a'] }),
      block({ tinysddInterview: 1, status: 'question', question: 'Q', options: ['a', 'b', 'c', 'd', 'e'] }),
      block({ tinysddInterview: 2, status: 'question', question: 'Q', options: ['a', 'b'] }),
      block({ tinysddInterview: 1, status: 'question', question: 'Q', options: ['a', 'b'], surprise: true }),
      block({ tinysddInterview: 1, status: 'done' }),
    ]) {
      assert.deepEqual(parseInterviewTurn(reply), { kind: 'plain', text: reply.trim() });
    }
  });

  it('treats an empty reply as no turn at all', () => {
    assert.equal(parseInterviewTurn('  \n'), undefined);
  });
});

describe('ids and titles', () => {
  it('makes a slug, prefers the proposed id and makes it unique', () => {
    assert.equal(slugOf('Notify me on Telegram!'), 'notify-me-on-telegram');
    assert.equal(baseId('Broker Recut', 'x'), 'broker-recut');
    assert.equal(baseId(null, 'Notify me'), 'notify-me');
    assert.equal(baseId(null, '???'), baseId(null, '!!!'));
    assert.equal(uniqueId('a', new Set(['a', 'a-2'])), 'a-3');
    assert.equal(uniqueId('a', new Set()), 'a');
  });

  it('cuts a long sentence at a word', () => {
    assert.equal(titleFromSentence('  short   one '), 'short one');
    const long = titleFromSentence(`${'word '.repeat(40)}end`);
    assert.ok(long.length <= 81 && long.endsWith('…'));
  });
});

describe('the writer instruction', () => {
  it('lists every answer, the decisions left to the writer and the open questions', () => {
    const interview = newInterview({ id: 'i-000000000001', projectId: 'alpha', sentence: 'The idea', model: null, now: 'now' });
    const questions = [
      { n: 1, text: 'Who?', options: ['A'], structured: true, estimate: null, askedAt: 'x', answer: { kind: 'option' as const, text: 'Me', at: 'x' } },
      { n: 2, text: 'How?', options: [], structured: false, estimate: null, askedAt: 'x', answer: { kind: 'delegated' as const, text: DELEGATED_TEXT, at: 'x' } },
    ];
    const text = buildBriefInstruction({ ...interview, questions }, { reason: 'enough', title: null, id: null, summary: null, open: ['Is it safe?'] });
    for (const part of ['The idea', 'Q1: Who?', 'A1: Me', 'Q2: How?', 'Decisions left to the writer', 'Open questions', 'Is it safe?', 'Enough, write the brief']) {
      assert.ok(text.includes(part), part);
    }
  });
});

describe('the interview store', () => {
  it('saves, loads, skips a damaged file and deletes with the sessions', () => {
    const dir = makeTempDir();
    const interview = newInterview({ id: 'i-0123456789ab', projectId: 'alpha', sentence: 'S', model: 'm', now: 'now' });
    assert.equal(saveInterview(dir, interview).ok, true);
    const folder = join(dir, 'features', 'alpha', 'interviews');
    writeFileSync(join(folder, 'i-ffffffffffff.json'), '{broken');
    const loaded = loadInterviews(dir, 'alpha');
    assert.ok(loaded.ok);
    assert.deepEqual(loaded.value.interviews, [interview]);
    assert.deepEqual(loaded.value.skipped, ['i-ffffffffffff.json']);
    const session = interviewSessionFile(dir, 'alpha', interview.id, 't1');
    mkdirSync(join(session, '..'), { recursive: true });
    writeFileSync(session, '');
    assert.equal(deleteInterview(dir, 'alpha', interview.id).ok, true);
    assert.deepEqual(readdirSync(folder), ['i-ffffffffffff.json']);
    assert.deepEqual(readdirSync(join(session, '..')), []);
  });

  it('answers an empty folder with no interviews', () => {
    const loaded = loadInterviews(makeTempDir(), 'alpha');
    assert.ok(loaded.ok);
    assert.deepEqual(loaded.value.interviews, []);
  });
});
