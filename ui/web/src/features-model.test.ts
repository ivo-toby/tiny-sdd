import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FeatureSnapshotData, FeatureSummary } from '../../src/api/feature-contract.js';
import { badgeOf, cardActions, factsOf, featuresNavCount, shortDigest, stageStrip, turnCount, waitingFeatures } from './features-model.js';

const NO_DOCS = { brief: { state: 'missing', digest: null, loop: null }, design: { state: 'missing', digest: null, loop: null }, slices: { state: 'missing', digest: null, loop: null } } as const;

function feature(overrides: Partial<FeatureSummary> = {}): FeatureSummary {
  return {
    id: 'notify',
    title: 'Notify',
    valid: true,
    error: null,
    stage: 'brief',
    next: null,
    accepted: false,
    documents: NO_DOCS,
    waits: { who: 'operator', step: 'approve', doc: 'brief', text: 'The brief is clean.' },
    models: { writer: 'a/w', reviewer: 'b/r' },
    rounds: { doc: 'brief', used: 2, max: 3 },
    findings: { aboveThreshold: 0, belowThreshold: 1, belowOpen: 1 },
    openQuestions: { threads: 1, decisions: 0, total: 1 },
    createdAt: null,
    usage: null,
    ...overrides,
  };
}

describe('stageStrip', () => {
  it('marks what is done, where the feature stands and by whom, and what is left', () => {
    assert.deepEqual(stageStrip(feature()).map((item) => item.tone), ['done', 'turn', 'todo', 'todo', 'todo', 'todo']);
    const writing = feature({ waits: { who: 'writer', step: 'writing', doc: 'design', text: '' }, stage: 'design' });
    assert.deepEqual(stageStrip(writing).map((item) => item.tone), ['done', 'done', 'live', 'todo', 'todo', 'todo']);
    assert.deepEqual(stageStrip(feature({ accepted: true, stage: 'accepted' })).map((item) => item.tone), ['done', 'done', 'done', 'done', 'done', 'done']);
    assert.ok(stageStrip(feature({ stage: 'future' })).every((item) => item.tone === 'todo'));
  });

  it('says when the design was skipped', () => {
    const skipped = feature({ documents: { ...NO_DOCS, design: { state: 'skipped', digest: null, loop: null } } });
    assert.deepEqual(stageStrip(skipped).filter((item) => item.skipped).map((item) => item.name), ['design']);
  });
});

describe('cardActions', () => {
  it('offers the next step from what the daemon says, and approval only inside the document', () => {
    assert.deepEqual(cardActions(feature({ waits: { who: 'operator', step: 'start', doc: 'brief', text: '' } })).map((action) => action.label), ['Write the brief']);
    const clean = cardActions(feature({ documents: { ...NO_DOCS, brief: { state: 'draft', digest: 'a'.repeat(64), loop: 'clean' } } }));
    assert.deepEqual(clean.map((action) => [action.kind, action.label]), [['doc', 'Read the brief']]);
    assert.equal(clean.some((action) => action.label.toLowerCase().includes('approve')), false);
  });

  it('adds skip for the design, register for the slices and the tasks at the end', () => {
    const design = cardActions(feature({ waits: { who: 'operator', step: 'approve', doc: 'design', text: '' } }));
    assert.deepEqual(design.map((action) => action.kind), ['doc', 'skip']);
    const register = cardActions(feature({ waits: { who: 'operator', step: 'register', doc: 'slices', text: '' } }));
    assert.deepEqual(register.map((action) => action.label), ['Register tasks', 'Read the slices']);
    assert.deepEqual(cardActions(feature({ waits: { who: 'nobody', step: 'run_tasks', doc: null, text: '' } })).map((action) => action.label), ['Open tasks']);
  });

  it('shows links to the documents that exist, and nothing for an invalid change', () => {
    const live = cardActions(feature({ waits: { who: 'reviewer', step: 'reviewing', doc: 'design', text: '' }, documents: { brief: { state: 'approved', digest: 'b', loop: 'clean' }, design: { state: 'draft', digest: 'c', loop: 'reviewing' }, slices: NO_DOCS.slices } }));
    assert.deepEqual(live.map((action) => action.label), ['Follow the reviewer', 'Brief']);
    assert.deepEqual(cardActions(feature({ valid: false, waits: { who: 'nobody', step: 'invalid', doc: null, text: '' } })), []);
  });
});

describe('badges, counts and facts', () => {
  it('names whose turn it is', () => {
    assert.deepEqual(badgeOf(feature()), { text: 'YOUR TURN', tone: 'turn' });
    assert.deepEqual(badgeOf(feature({ waits: { who: 'writer', step: 'writing', doc: 'brief', text: '' } })), { text: 'WRITING', tone: 'live' });
    assert.deepEqual(badgeOf(feature({ valid: false })), { text: 'INVALID', tone: 'bad' });
    assert.deepEqual(badgeOf(feature({ accepted: true })), { text: 'ACCEPTED', tone: 'ok' });
  });

  it('counts the features that wait, from the list and from the snapshot', () => {
    assert.equal(turnCount([feature(), feature({ waits: { who: 'writer', step: 'writing', doc: 'brief', text: '' } }), feature({ valid: false })]), 1);
    const loop: FeatureSnapshotData = { support: null, readAt: null, waiting: [{ feature: 'a', title: null, doc: 'brief', kind: 'approve', text: '' }, { feature: 'a', title: null, doc: 'brief', kind: 'proposal', text: '' }, { feature: 'b', title: null, doc: null, kind: 'register', text: '' }], features: [], interviews: [] };
    assert.equal(waitingFeatures(loop), 2);
    assert.deepEqual(featuresNavCount(loop), { text: '2 yours', tone: 'turn' });
    assert.equal(featuresNavCount({ ...loop, waiting: [] }), null);
    assert.equal(featuresNavCount(undefined), null);
  });

  it('words the facts line', () => {
    assert.deepEqual(factsOf(feature(), 'P2'), { writer: 'a/w', reviewer: 'b/r', rounds: '2 / 3', findings: '0 ≥ P2 · 1 below, 1 open', questions: 1 });
    assert.equal(factsOf(feature({ rounds: null, findings: null }), 'P2').rounds, null);
    assert.equal(shortDigest('4c1e9a77'), '4c1e9a');
    assert.equal(shortDigest(null), 'no digest');
  });
});
