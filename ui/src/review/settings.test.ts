import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { validateConfig } from '../config.js';
import { fail } from '../result.js';
import {
  delegatedLabel,
  loopReadiness,
  parseReviewConfig,
  parseReviewerConfig,
  parseReviewerOverride,
  resolveReview,
  resolveReviewer,
} from './settings.js';

function value<T>(parsed: T | undefined | Error): T {
  assert.ok(parsed !== undefined && !(parsed instanceof Error), 'expected a parsed value');
  return parsed;
}

function refusal(result: { readonly ok: boolean; readonly error?: { readonly code: string; readonly message: string } }): { code: string; message: string } {
  return result.ok || result.error === undefined ? { code: 'accepted', message: '' } : result.error;
}

function message(parsed: unknown): string {
  return parsed instanceof Error ? parsed.message : 'no error';
}

describe('review settings', () => {
  it('defaults: off, P2, 3 rounds, no auto-accept, no operator', () => {
    assert.deepEqual(resolveReview({}, {}), { enabled: false, threshold: 'P2', maxRounds: 3, maxQuestions: 8, autoAccept: false, operator: undefined });
  });

  it('merges a project override over the daemon config, key by key', () => {
    const config = { enabled: true, threshold: 'P1' as const, maxRounds: 5, operator: 'ivo' };
    assert.deepEqual(resolveReview(config, { threshold: 'P3', autoAccept: true }), { enabled: true, threshold: 'P3', maxRounds: 5, maxQuestions: 8, autoAccept: true, operator: 'ivo' });
    assert.equal(resolveReview(config, { enabled: false }).enabled, false);
  });

  it('refuses unknown keys and wrong values, naming the key', () => {
    assert.match(message(parseReviewConfig({ enabled: 'yes' })), /"review.enabled" must be true or false/u);
    assert.match(message(parseReviewConfig({ threshold: 'P5' })), /"review.threshold" must be P0, P1, P2, P3, P4/u);
    assert.match(message(parseReviewConfig({ maxRounds: 0 })), /"review.maxRounds"/u);
    assert.match(message(parseReviewConfig({ maxRounds: 11 })), /"review.maxRounds"/u);
    assert.match(message(parseReviewConfig({ operator: '' })), /"review.operator"/u);
    assert.match(message(parseReviewConfig({ operator: '--by' })), /"review.operator"/u);
    assert.match(message(parseReviewConfig({ bogus: 1 })), /unknown key "review.bogus"/u);
    assert.match(message(parseReviewConfig([])), /must be an object/u);
    assert.equal(parseReviewConfig(undefined), undefined);
  });

  it('reads a full review block', () => {
    assert.deepEqual(value(parseReviewConfig({ enabled: true, threshold: 'P0', maxRounds: 2, autoAccept: true, operator: ' ivo ' })), { enabled: true, threshold: 'P0', maxRounds: 2, maxQuestions: undefined, autoAccept: true, operator: 'ivo' });
  });
});

describe('reviewer settings', () => {
  it('has no default model: both keys are named in the refusal', () => {
    const none = refusal(resolveReviewer({}, {}));
    assert.equal(none.code, 'REVIEWER_NOT_CONFIGURED');
    assert.match(none.message, /"reviewer.provider" and "reviewer.model"/u);
    assert.match(refusal(resolveReviewer({ provider: 'anthropic' }, {})).message, /no "reviewer.model"\./u);
  });

  it('merges the project override over the config and fills the defaults', () => {
    const reviewer = resolveReviewer({ provider: 'a', model: 'm1', envPassthrough: ['KEY'] }, { model: 'm2', thinking: 'high' });
    assert.deepEqual(reviewer.ok && reviewer.value, { agent: 'pi', piBin: 'pi', provider: 'a', model: 'm2', thinking: 'high', envPassthrough: ['KEY'], timeoutMinutes: 30 });
  });

  it('refuses bad values: flag-like names, bad thinking level, bad env names, time limits', () => {
    assert.match(message(parseReviewerConfig({ provider: '-x' })), /"reviewer.provider"/u);
    assert.match(message(parseReviewerConfig({ thinking: 'loud' })), /"reviewer.thinking"/u);
    assert.match(message(parseReviewerConfig({ envPassthrough: ['A B'] })), /"reviewer.envPassthrough"/u);
    assert.match(message(parseReviewerConfig({ timeoutMinutes: 241 })), /"reviewer.timeoutMinutes"/u);
    assert.match(message(parseReviewerConfig({ extra: 1 })), /unknown key "reviewer.extra"/u);
  });

  it('lets a project override only provider, model and thinking', () => {
    assert.match(message(parseReviewerOverride({ piBin: '/bin/sh' })), /unknown key "reviewer.piBin"/u);
    assert.deepEqual(value(parseReviewerOverride({ provider: 'p', model: 'm' })), { agent: undefined, provider: 'p', model: 'm', thinking: undefined });
  });
});

describe('loop readiness', () => {
  const reviewer = resolveReviewer({ provider: 'p', model: 'm' }, {});

  it('needs an operator and names the key', () => {
    const ready = refusal(loopReadiness(resolveReview({ enabled: true }, {}), reviewer));
    assert.equal(ready.code, 'REVIEW_OPERATOR_MISSING');
    assert.match(ready.message, /"review.operator"/u);
  });

  it('passes the reviewer refusal on', () => {
    assert.equal(refusal(loopReadiness(resolveReview({ operator: 'ivo' }, {}), fail('REVIEWER_NOT_CONFIGURED', 'x'))).code, 'REVIEWER_NOT_CONFIGURED');
  });

  it('is ready with both, and the label names the operator', () => {
    const ready = loopReadiness(resolveReview({ operator: 'ivo' }, {}), reviewer);
    assert.equal(ready.ok && ready.value.operator, 'ivo');
    assert.equal(delegatedLabel('ivo'), 'tiny-sdd-ui review loop, delegated by ivo');
  });
});

describe('the daemon config', () => {
  const base = { accessKey: 'a'.repeat(64), host: '127.0.0.1', port: 4817, dataDir: '/tmp/x' };

  it('takes reviewer and review', () => {
    const config = validateConfig({ ...base, reviewer: { provider: 'p', model: 'm' }, review: { enabled: true, operator: 'ivo' } }, 'config.json');
    assert.equal(config.ok && config.value.reviewer?.model, 'm');
    assert.equal(config.ok && config.value.review?.operator, 'ivo');
  });

  it('refuses a bad review block with CONFIG_INVALID', () => {
    const config = refusal(validateConfig({ ...base, review: { threshold: 'X' } }, 'config.json'));
    assert.equal(config.code, 'CONFIG_INVALID');
    assert.match(config.message, /"review.threshold"/u);
  });
});
