import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compactNumber, inboxLead, navCounts, statusFacts, tokenText } from './shell-model.js';
import { launch, metrics, task, view } from './test-fixtures.js';

describe('compactNumber', () => {
  it('shortens thousands and millions', () => {
    assert.equal(compactNumber(0), '0');
    assert.equal(compactNumber(950), '950');
    assert.equal(compactNumber(4100), '4.1k');
    assert.equal(compactNumber(4000), '4k');
    assert.equal(compactNumber(412_000), '412k');
    assert.equal(compactNumber(1_240_000), '1.2M');
  });
});

describe('tokenText', () => {
  it('sums both sources and never counts UNKNOWN as zero', () => {
    assert.equal(tokenText(view()), null);
    const known = { f: { frontier: metrics(1, 1, 300_000), local: metrics(1, 1, 112_000) } };
    assert.equal(tokenText(view({ usage: known })), '412k');
    const partial = { f: { frontier: metrics(1, 1, 'UNKNOWN', { totalTokens: 5000 }), local: metrics(1, 1, 1000) } };
    assert.equal(tokenText(view({ usage: partial })), '6k+');
    const none = { f: { frontier: metrics(1, 1, 'UNKNOWN'), local: metrics(1, 1, 'UNKNOWN') } };
    assert.equal(tokenText(view({ usage: none })), 'unknown');
  });
});

const PROJECT = view({
  tasks: [task('a', { status: 'accepted', feature: 'f1' }), task('b', { status: 'pending_approval', feature: 'f1' }), task('c', { status: 'ready', feature: 'f2' })],
  launches: [launch('c', { state: 'running' }), launch('a', { state: 'finished', outcome: 'completed' })],
});

describe('navCounts', () => {
  it('counts what waits, accepted over total, and live runs', () => {
    const counts = navCounts(PROJECT);
    assert.deepEqual(counts.inbox, { text: '1', tone: 'turn' });
    assert.deepEqual(counts.tasks, { text: '1/3', tone: 'quiet' });
    assert.deepEqual(counts.runs, { text: '1 live', tone: 'live' });
    assert.equal(counts.usage, null);
  });

  it('leaves out what is empty or not loaded', () => {
    const counts = navCounts(view());
    assert.deepEqual(Object.values(counts), [null, null, null, null, null]);
  });

  it('counts the features quietly and adds the documents that wait for the operator to the inbox in amber', () => {
    const waiting = [{ feature: 'a', title: 'A', doc: 'brief' as const, kind: 'approve' as const, text: 'clean' }, { feature: 'a', title: 'A', doc: 'brief' as const, kind: 'proposal' as const, text: 'proposal' }, { feature: 'b', title: null, doc: null, kind: 'register' as const, text: 'register' }];
    const index = ['a', 'b'].map((id) => ({ id, title: null, valid: true, stage: 'brief', accepted: false, waits: { who: 'operator' as const, step: 'approve' as const, doc: 'brief' as const, text: '' } }));
    const counts = navCounts(view({ documentLoop: { support: null, waiting, readAt: null, features: index, interviews: [] } }));
    assert.deepEqual(counts.features, { text: '2', tone: 'quiet' });
    assert.deepEqual(counts.inbox, { text: '3', tone: 'turn' });
    assert.equal(inboxLead(view({ documentLoop: { support: null, waiting: waiting.slice(0, 1), readAt: null, features: [], interviews: [] } })), 'One text waits for you to read.');
  });

  it('shows the number of runs when none is live', () => {
    const idle = view({ launches: [launch('a', { state: 'finished' })] });
    assert.deepEqual(navCounts(idle).runs, { text: '1', tone: 'quiet' });
  });
});

describe('the inbox lead', () => {
  it('says how far the parts are and where the rest are', () => {
    assert.equal(inboxLead(view()), 'Nothing waits for you.');
    assert.equal(inboxLead(PROJECT), '1 of 3 parts are done. One part waits for your go. One part is being built.');
  });

  it('counts a document that waits beside the parts', () => {
    const waiting = [{ feature: 'a', title: 'A', doc: 'brief' as const, kind: 'approve' as const, text: 'clean' }];
    assert.equal(inboxLead(view({ tasks: [task('a', { status: 'accepted' })], documentLoop: { support: null, waiting, readAt: null, features: [], interviews: [] } })), '1 of 1 part is done. One text waits for you to read.');
  });

  it('uses the plural for several parts and leaves retired parts out of the count', () => {
    const tasks = [task('a', { status: 'pending_approval' }), task('b', { status: 'pending_approval' }), task('c', { status: 'closed' })];
    assert.equal(inboxLead(view({ tasks })), '0 of 2 parts are done. Two parts wait for your go.');
  });
});

describe('statusFacts', () => {
  it('names the feature, the review loop and the tokens', () => {
    const facts = statusFacts('demo', view({ tasks: [task('a')], review: { settings: { enabled: true, threshold: 'P2', maxRounds: 3, operatorSet: true, autoAccept: { requested: false }, reviewer: null, problem: null, armedAt: null }, loops: {} } }));
    assert.deepEqual(facts, { project: 'demo', path: '/work/demo', feature: 'feature feat', review: 'review loop on · ≥ P2 · max 3', autoAccept: 'auto-accept off', tokens: null });
  });

  it('says less when the daemon sent less', () => {
    assert.deepEqual(statusFacts('demo', PROJECT), { project: 'demo', path: '/work/demo', feature: '2 features', review: null, autoAccept: null, tokens: null });
  });
});
