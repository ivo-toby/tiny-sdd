import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseReviewOutput, type Finding } from '../review/findings.js';
import { asksRound, blockingOf, newRound, smallOpenOf } from './model.js';
import { confirmsOf } from './review-step.js';
import type { StoredDocLoop, StoredRound } from './store.js';

const finding = (id: string, severity: Finding['severity'], about?: Finding['about']): Finding => ({ id, severity, file: null, line: null, title: id, wrong: 'w', expected: 'e', why: 'y', ...(about === undefined ? {} : { about }) });

function reviewed(n: number, findings: readonly Finding[], extra: Partial<StoredRound['review']> = {}): StoredRound {
  const round = newRound(n, '2026-01-01T00:00:00.000Z', 'w/m', 'r/m');
  return { ...round, writer: { ...round.writer, state: 'done', changed: [`f${String(n)}.md`] }, validation: { ok: true, code: null, message: null }, review: { ...round.review, state: 'done', verdict: 'findings', findings, ...extra } };
}

function loopOf(rounds: readonly StoredRound[]): StoredDocLoop {
  return { doc: 'slices', state: 'reviewing', threshold: 'P2', maxRounds: 3, runStart: 0, instruction: null, note: null, reason: null, rounds, queued: [], createdAt: '', updatedAt: '' };
}

describe('a confirming check', () => {
  it('lets a new serious finding be reported without asking for another round', () => {
    const round = reviewed(2, [finding('F1', 'P2', 'new'), finding('F2', 'P2', 'earlier'), finding('F3', 'P1', 'fix'), finding('F4', 'P2')], { confirms: 1 });
    assert.deepEqual(blockingOf(round, 'P2').map((item) => item.id), ['F2', 'F3', 'F4']);
    assert.deepEqual(smallOpenOf(round, 'P2').map((item) => item.id), ['F1']);
  });

  it('changes nothing in a full check, whatever a finding says of itself', () => {
    const round = reviewed(1, [finding('F1', 'P2', 'new')]);
    assert.equal(asksRound(finding('F1', 'P2', 'new'), round, 'P2'), true);
  });

  it('is what a check after a writer turn is, once an earlier check is done; a check of the text as it is reads afresh', () => {
    const first = reviewed(1, []);
    const refused = { ...reviewed(2, []), review: { ...reviewed(2, []).review, state: 'skipped' as const } };
    const third = reviewed(3, []);
    assert.equal(confirmsOf(loopOf([first]), first), undefined);
    assert.deepEqual(confirmsOf(loopOf([first, refused, third]), third), { round: 1, changed: ['f2.md', 'f3.md'] });
    const asIs = { ...third, writer: { ...third.writer, state: 'skipped' as const } };
    assert.equal(confirmsOf(loopOf([first, asIs]), asIs), undefined);
  });

  it('reads "about" from the review block and refuses a value it does not know', () => {
    const block = (about: string): string => `x\n\`\`\`json\n${JSON.stringify({ tinysddReview: 1, verdict: 'findings', summary: 's', findings: [{ id: 'F1', class: 'P2', file: null, line: null, title: 't', wrong: 'w', expected: 'e', why: 'y', about }] })}\n\`\`\``;
    const good = parseReviewOutput(block('new'));
    assert.ok(good.ok);
    assert.equal(good.value.findings[0]?.about, 'new');
    assert.ok(!parseReviewOutput(block('other')).ok);
  });
});
