import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FeaturesData, FeatureSummary } from '../../src/api/feature-contract.js';
import { boardBlocks, boardLead, featureTitle, type BoardInput } from './feature-board.js';
import { findFeature, legacyNames } from './feature-lookup.js';
import { featureParts } from './feature-parts.js';
import { currentStepOf, isReached, phaseOf, stepStatuses } from './feature-steps.js';
import { task, view } from './test-fixtures.js';

const DOCS = { brief: { state: 'approved', digest: null, loop: null }, design: { state: 'missing', digest: null, loop: null }, slices: { state: 'missing', digest: null, loop: null } } as const;

function feature(overrides: Partial<FeatureSummary> = {}): FeatureSummary {
  return {
    id: 'notify',
    title: 'Notify me',
    valid: true,
    error: null,
    stage: 'brief',
    next: null,
    accepted: false,
    documents: DOCS,
    waits: { who: 'nobody', step: 'run_tasks', doc: null, text: '' },
    models: { writer: null, reviewer: null },
    rounds: { doc: 'brief', used: 0, max: 3 },
    findings: { aboveThreshold: 0, belowThreshold: 0, belowOpen: 0 },
    openQuestions: { threads: 0, decisions: 0, total: 0 },
    createdAt: null,
    usage: null,
    ...overrides,
  };
}

function input(features: readonly FeatureSummary[], overrides: Partial<BoardInput> = {}): BoardInput {
  return { projectId: 'alpha', features, interviews: [], view: view(), waiting: [], loose: null, ...overrides };
}

function listOf(items: readonly FeatureSummary[]): FeaturesData {
  const support = { ok: true, binary: { path: 'tinysdd', version: '1' }, missing: [], message: '' };
  const settings = { writer: null, reviewer: null, threshold: 'P2', maxRounds: 3, maxQuestions: 5, problem: null } as const;
  return { support, settings, features: items, interviews: [] };
}

describe('the steps of a feature', () => {
  it('maps the stage of the CLI to the step on the page and to its phase', () => {
    assert.equal(currentStepOf(feature({ stage: 'idea' })), 'brief');
    assert.equal(currentStepOf(feature({ stage: 'slices' })), 'slices');
    assert.equal(currentStepOf(feature({ stage: 'build' })), 'build');
    assert.equal(currentStepOf(feature({ accepted: true, stage: 'accepted' })), 'accepted');
    assert.equal(currentStepOf(feature({ stage: 'future' })), null);
    assert.equal(phaseOf('slices'), 'product');
    assert.equal(phaseOf('build'), 'build');
  });

  it('opens a step that is reached and no step after the current one', () => {
    assert.ok(isReached('idea', 'design'));
    assert.ok(isReached('design', 'design'));
    assert.ok(!isReached('slices', 'design'));
  });

  it('gives every step a state and no line to a step that is not reached', () => {
    const parts = featureParts(view(), 'notify');
    const statuses = stepStatuses({ summary: feature(), detail: null, parts });
    const legacy = stepStatuses({ summary: feature({ stage: 'build' }), detail: null, parts, legacy: true });
    assert.deepEqual(legacy.slice(0, 4).map((status) => [status.line, status.reached]), Array.from({ length: 4 }, () => ['made outside this page', false]));
    assert.equal(statuses.length, 6);
    assert.deepEqual(statuses.map((status) => status.reached), [true, true, false, false, false, false]);
    assert.equal(statuses[3]?.line, '');
    assert.equal(statuses[1]?.line, 'approved');
  });
});

describe('the board', () => {
  it('puts a feature in the lane of its step and keeps product and build apart', () => {
    const blocks = boardBlocks(input([feature(), feature({ id: 'b', title: 'B', stage: 'build' }), feature({ id: 'c', title: 'C', accepted: true, stage: 'accepted' })]));
    assert.deepEqual(blocks.map((block) => block.phase), ['product', 'build']);
    assert.deepEqual(blocks[0]?.lanes.map((lane) => lane.cards.length), [0, 1, 0, 0]);
    assert.deepEqual(blocks[1]?.lanes.map((lane) => lane.cards.length), [1, 1]);
  });

  it('shows the newest feature of a lane first, and one without a known time last', () => {
    const blocks = boardBlocks(input([feature({ id: 'old', title: 'Old', createdAt: '2026-11-01T10:00:00.000Z' }), feature({ id: 'unknown', title: 'Unknown' }), feature({ id: 'new', title: 'New', createdAt: '2026-12-08T10:00:00.000Z' })]));
    assert.deepEqual(blocks[0]?.lanes[1]?.cards.map((card) => card.title), ['New', 'Old', 'Unknown']);
  });

  it('adds a card without a feature to the building lane only when something belongs to none', () => {
    const none = boardBlocks(input([]));
    assert.ok(none.every((block) => block.lanes.every((lane) => lane.cards.length === 0)));
    const loose = boardBlocks(input([], { view: view({ tasks: [task('a', { status: 'ready' })] }), loose: { parts: 1, conversations: 0 } }));
    assert.equal(loose[1]?.lanes[0]?.cards[0]?.title, 'Without a feature');
  });

  it('counts the features in a sentence', () => {
    assert.equal(boardLead(input([])), 'No feature yet. Start with an idea below.');
    assert.match(boardLead(input([feature(), feature({ id: 'b', stage: 'build' })])), /^2 features: 1 in the product phase, 1 being built\. Nothing waits for you\.$/);
  });

  it('says what waits so that it adds up, naming the parts without a feature on their own', () => {
    const waiting = view({ tasks: [task('a', { status: 'pending_approval', feature: null })] });
    const looseOnly = boardLead(input([feature()], { view: waiting, loose: { parts: 1, conversations: 0 } }));
    assert.equal(looseOnly, '1 feature: 1 in the product phase. The parts without a feature wait for you.');
    const both = boardLead(input([feature({ waits: { who: 'operator', step: 'approve', doc: 'brief', text: '' } })], { view: waiting, loose: { parts: 1, conversations: 0 } }));
    assert.equal(both, '1 feature: 1 in the product phase. 1 feature waits for you, and so do the parts without a feature.');
  });

  it('names a feature by its title, else by its id', () => {
    assert.equal(featureTitle({ id: 'x', title: null }), 'x');
    assert.equal(featureTitle({ id: 'x', title: ' ' }), 'x');
    assert.equal(featureTitle({ id: 'x', title: 'X' }), 'X');
  });
});

describe('features that only the tasks know', () => {
  it('lists a name from the tasks that the list does not have, and finds it once the list is read', () => {
    const project = view({ tasks: [task('a', { feature: 'old' }), task('b', { feature: 'notify' }), task('c', { feature: null })] });
    assert.deepEqual(legacyNames(project, new Set(['notify'])), ['old']);
    assert.equal(findFeature('old', listOf([]), project)?.legacy, true);
    assert.equal(findFeature('old', null, project), null);
    assert.equal(findFeature('old', null, project, true)?.legacy, true);
    assert.equal(findFeature('nothing', listOf([]), project), null);
  });
});
