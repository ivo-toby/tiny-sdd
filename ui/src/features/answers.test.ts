import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseProposalAnswer } from './answers.js';

const FENCE = '```';
const block = (value: unknown): string => `Prose first.\n\n${FENCE}json\n${typeof value === 'string' ? value : JSON.stringify(value)}\n${FENCE}\n`;
const GOOD = { tinysddProposal: 1, explanation: 'Because.', file: 'changes/x/proposal.md', old: 'a', new: 'b' };

function code(answer: string): string {
  const parsed = parseProposalAnswer(answer);
  return parsed.ok ? 'accepted' : parsed.error.code;
}

describe('the writer answer to a comment', () => {
  it('accepts a replacement and an answer without a change, and keeps the prose', () => {
    const replacement = parseProposalAnswer(block(GOOD));
    assert.ok(replacement.ok);
    assert.deepEqual(replacement.value.replacement, { file: 'changes/x/proposal.md', old: 'a', new: 'b' });
    assert.equal(replacement.value.prose.trim(), 'Prose first.');
    const note = parseProposalAnswer(block({ ...GOOD, file: null, old: null, new: null }));
    assert.ok(note.ok);
    assert.equal(note.value.replacement, null);
  });

  it('refuses anything else instead of guessing a change from prose', () => {
    assert.equal(code('no block here'), 'FEATURE_PROPOSAL_INVALID');
    assert.equal(code(block('{not json')), 'FEATURE_PROPOSAL_INVALID');
    assert.equal(code(block('[1]')), 'FEATURE_PROPOSAL_INVALID');
    assert.equal(code(block({ ...GOOD, extra: 1 })), 'FEATURE_PROPOSAL_INVALID');
    assert.equal(code(block({ ...GOOD, tinysddProposal: 2 })), 'FEATURE_PROPOSAL_INVALID');
    assert.equal(code(block({ ...GOOD, explanation: '  ' })), 'FEATURE_PROPOSAL_INVALID');
    assert.equal(code(block({ ...GOOD, old: '' })), 'FEATURE_PROPOSAL_INVALID');
    assert.equal(code(block({ ...GOOD, file: null })), 'FEATURE_PROPOSAL_INVALID');
    assert.equal(code(`${block(GOOD)}\ntrailing words`), 'FEATURE_PROPOSAL_INVALID');
  });
});
