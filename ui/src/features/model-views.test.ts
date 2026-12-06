import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ChangeDocument, ChangeListEntry, ChangeStatus, DocState } from '../tinysdd/change-types.js';
import { blockingOf, findingCounts, isCompleted, newRound, usedRounds, validatorFinding, withReview, withRound, withWriter } from './model.js';
import { actionsOf, refuse, waitsOf } from './views.js';
import type { StoredDocLoop, StoredFeature, StoredRound } from './store.js';

const NOW = '2026-12-01T10:00:00.000Z';

function finding(id: string, severity: 'P0' | 'P1' | 'P2' | 'P3' | 'P4'): StoredRound['review']['findings'][number] {
  return { id, severity, file: null, line: null, title: id, wrong: 'w', expected: 'e', why: 'y' };
}

function reviewed(n: number, ...items: ReturnType<typeof finding>[]): StoredRound {
  const round = newRound(n, NOW, 'w/m', 'r/m');
  return { ...round, writer: { ...round.writer, state: 'done' }, validation: { ok: true, code: null, message: null }, review: { ...round.review, state: 'done', findings: items, verdict: items.length === 0 ? 'clean' : 'findings' } };
}

function loopOf(rounds: StoredRound[], extra: Partial<StoredDocLoop> = {}): StoredDocLoop {
  return { doc: 'brief', state: 'clean', threshold: 'P2', maxRounds: 3, runStart: 0, instruction: null, note: null, reason: null, rounds, queued: [], createdAt: NOW, updatedAt: NOW, ...extra };
}

function document(doc: ChangeDocument['doc'], state: DocState, extra: Partial<ChangeDocument> = {}): ChangeDocument {
  const files = state === 'missing' ? [] : [{ path: `changes/x/${doc}.md`, bytes: 1, sha256: 's' }];
  return { doc, state, digest: state === 'missing' ? null : 'd'.repeat(64), files, approval: null, skip: null, approvable: state === 'draft' ? { ok: true } : null, ...extra };
}

function status(brief: DocState, design: DocState, slices: DocState): ChangeStatus {
  return { id: 'x', title: 'X', stage: 'brief', next: 'n', documents: { brief: document('brief', brief), design: document('design', design), slices: document('slices', slices) }, registration: { expected: [], registered: [], complete: false }, acceptance: null };
}

const OK = { ok: true } as const;

describe('rounds and findings', () => {
  it('counts only completed rounds of the current run, so a failed round costs nothing', () => {
    const failed = { ...newRound(2, NOW, 'w', 'r'), review: { ...newRound(2, NOW, 'w', 'r').review, state: 'failed' as const } };
    assert.equal(usedRounds(loopOf([reviewed(1, finding('F', 'P1')), failed])), 1);
    assert.equal(usedRounds(loopOf([reviewed(1), reviewed(2)], { runStart: 1 })), 1);
    assert.equal(isCompleted(failed), false);
  });

  it('turns a validator refusal into a finding at P0 that blocks, and skips the reviewer', () => {
    const round = { ...newRound(1, NOW, 'w', 'r'), validation: { ok: false, code: 'CHANGE_DOC_INVALID', message: 'bad' }, review: { ...newRound(1, NOW, 'w', 'r').review, state: 'skipped' as const } };
    assert.equal(isCompleted(round), true);
    assert.equal(validatorFinding(round)?.severity, 'P0');
    assert.equal(blockingOf(round, 'P2').length, 1);
    assert.deepEqual(findingCounts(loopOf([round])), { aboveThreshold: 1, belowThreshold: 0, belowOpen: 0 });
  });

  it('splits the newest judged round at the threshold, and counts undecided findings below it', () => {
    const round = { ...reviewed(1, finding('A', 'P1'), finding('B', 'P3'), finding('C', 'P4')), decisions: { B: 'left' as const } };
    assert.deepEqual(findingCounts(loopOf([round])), { aboveThreshold: 1, belowThreshold: 2, belowOpen: 1 });
    assert.equal(findingCounts(loopOf([])), null);
  });

  it('updates only the newest round', () => {
    const loop = loopOf([reviewed(1), newRound(2, NOW, 'w', 'r')]);
    const next = withReview(withWriter(withRound(loop, { validation: null }), { attempts: 4 }), { attempts: 5 });
    assert.equal(next.rounds[0]?.writer.attempts, 0);
    assert.equal(next.rounds[1]?.writer.attempts, 4);
    assert.equal(next.rounds[1].review.attempts, 5);
  });
});

describe('what may be done, as the page shows it', () => {
  const problem = OK;

  it('starts a brief, and refuses the design and slices until the earlier document is settled', () => {
    assert.deepEqual(actionsOf({ status: status('missing', 'missing', 'missing'), doc: 'brief', loop: undefined, problem }).start, OK);
    assert.equal(actionsOf({ status: status('draft', 'missing', 'missing'), doc: 'design', loop: undefined, problem }).start.ok, false);
    assert.deepEqual(actionsOf({ status: status('approved', 'missing', 'missing'), doc: 'design', loop: undefined, problem }).start, OK);
    assert.equal(actionsOf({ status: status('approved', 'draft', 'missing'), doc: 'slices', loop: undefined, problem }).start.ok, false);
    assert.deepEqual(actionsOf({ status: status('approved', 'skipped', 'missing'), doc: 'slices', loop: undefined, problem }).start, OK);
  });

  it('keeps the setting problem in the way of every run, with its own code', () => {
    const blocked = refuse('FEATURE_SAME_MODEL', 'same');
    const actions = actionsOf({ status: status('missing', 'missing', 'missing'), doc: 'brief', loop: undefined, problem: blocked });
    assert.deepEqual(actions.start, blocked);
  });

  it('locks an approved document against writing unless the operator reopens it', () => {
    const approved = status('approved', 'missing', 'missing');
    const loop = loopOf([reviewed(1)]);
    assert.equal(actionsOf({ status: approved, doc: 'brief', loop, problem }).start.ok, false);
    assert.equal(actionsOf({ status: approved, doc: 'brief', loop, problem }).round.ok, false);
    assert.equal(actionsOf({ status: approved, doc: 'brief', loop, problem, reopen: true }).round.ok, true);
  });

  it('offers approve for a draft the CLI would accept, skip for the design only, and register for settled slices', () => {
    const draft = actionsOf({ status: status('draft', 'missing', 'missing'), doc: 'brief', loop: undefined, problem });
    assert.deepEqual(draft.approve, OK);
    assert.equal(draft.skip.ok, false);
    assert.equal(actionsOf({ status: status('approved', 'draft', 'missing'), doc: 'design', loop: undefined, problem }).skip.ok, true);
    assert.equal(actionsOf({ status: status('approved', 'approved', 'approved'), doc: 'slices', loop: undefined, problem }).register.ok, true);
    assert.equal(actionsOf({ status: status('approved', 'approved', 'draft'), doc: 'slices', loop: undefined, problem }).register.ok, false);
  });

  it('says a running document cannot be approved or started and can be stopped', () => {
    const running = loopOf([newRound(1, NOW, 'w', 'r')], { state: 'writing' });
    const actions = actionsOf({ status: status('draft', 'missing', 'missing'), doc: 'brief', loop: running, problem });
    assert.equal(actions.approve.ok, false);
    assert.equal(actions.start.ok, false);
    assert.deepEqual(actions.stop, OK);
  });
});

describe('which step waits for whom', () => {
  function entry(brief: DocState, design: DocState, slices: DocState, extra: Partial<ChangeListEntry> = {}): ChangeListEntry {
    const pick = (state: DocState): { state: DocState; digest: string | null } => ({ state, digest: null });
    return { id: 'x', title: 'X', valid: true, stage: 'brief', next: 'n', documents: { brief: pick(brief), design: pick(design), slices: pick(slices) }, accepted: false, error: null, ...extra };
  }

  function featureWith(loop: StoredDocLoop): StoredFeature {
    return { schemaVersion: 1, projectId: 'p', featureId: 'x', docs: { [loop.doc]: loop }, threads: [], versions: {}, updatedAt: NOW };
  }

  it('names the operator, the writer, the reviewer and nobody', () => {
    assert.deepEqual([waitsOf(entry('missing', 'missing', 'missing'), undefined).who, waitsOf(entry('missing', 'missing', 'missing'), undefined).step], ['operator', 'start']);
    assert.equal(waitsOf(entry('draft', 'missing', 'missing'), featureWith(loopOf([newRound(1, NOW, 'w', 'r')], { state: 'writing' }))).who, 'writer');
    assert.equal(waitsOf(entry('draft', 'missing', 'missing'), featureWith(loopOf([reviewed(1)], { state: 'reviewing' }))).who, 'reviewer');
    assert.equal(waitsOf(entry('draft', 'missing', 'missing'), featureWith(loopOf([reviewed(1)]))).step, 'approve');
    assert.equal(waitsOf(entry('draft', 'missing', 'missing'), featureWith(loopOf([reviewed(1, finding('A', 'P1'))], { state: 'limit' }))).step, 'limit');
    assert.equal(waitsOf(entry('approved', 'skipped', 'approved'), undefined).step, 'register');
    assert.equal(waitsOf(entry('approved', 'approved', 'approved', { stage: 'build' }), undefined).who, 'nobody');
    assert.equal(waitsOf(entry('approved', 'approved', 'approved', { stage: 'build', accepted: true }), undefined).step, 'accepted');
    assert.equal(waitsOf({ ...entry('missing', 'missing', 'missing'), valid: false, documents: null, error: { code: 'X', message: 'broken' } }, undefined).step, 'invalid');
  });
});
