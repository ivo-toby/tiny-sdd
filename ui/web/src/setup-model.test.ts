import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SetupInspection, SetupState } from '../../src/api/contract.js';
import { defaultProvider, describeFailure, profileLabel, stepOf, toneOf } from './setup-model.js';

function inspection(state: SetupState): SetupInspection {
  return { path: '/w/app', state, message: 'm', code: null, projectId: null, suggestedName: 'app' };
}

describe('setup model', () => {
  it('takes the provider from the first part of the route', () => {
    assert.equal(defaultProvider('titan/llamacpp/flint'), 'titan');
    assert.equal(defaultProvider('single'), 'single');
    assert.equal(defaultProvider(''), '');
  });

  it('labels a profile with the facts it has', () => {
    assert.equal(profileLabel({ id: 'p-v1', route: 'a/b', status: 'baseline', contextWindow: null, pass1: 0.697 }), 'p-v1 (baseline, pass@1 70%)');
    assert.equal(profileLabel({ id: 'p-v1', route: 'a/b', status: null, contextWindow: null, pass1: null }), 'p-v1');
    assert.equal(profileLabel({ id: 'p-v1', route: 'a/b', status: 'baseline', contextWindow: null, pass1: null }), 'p-v1 (baseline)');
  });

  it('shows the CLI message and code when the CLI refused, else our message', () => {
    const base = { code: 'TINYSDD_ERROR', message: 'tinysdd failed with X: y', retryAfter: null };
    assert.equal(describeFailure({ ...base, cli: { code: 'PROFILE_MATCH_AMBIGUOUS', message: '2 profiles match' } }), '2 profiles match (PROFILE_MATCH_AMBIGUOUS)');
    assert.equal(describeFailure({ code: 'NETWORK', message: 'The daemon cannot be reached.', retryAfter: null }), 'The daemon cannot be reached.');
  });

  it('places every state on a step and gives it a tone', () => {
    const states: readonly SetupState[] = ['outside_roots', 'missing', 'not_a_directory', 'registered', 'no_git', 'not_initialised', 'config_invalid', 'ready'];
    assert.equal(stepOf(null), 0);
    assert.deepEqual(states.map((state) => stepOf(inspection(state))), [1, 2, 1, 3, 2, 2, 1, 3]);
    assert.deepEqual(states.map(toneOf), ['bad', 'neutral', 'bad', 'ok', 'neutral', 'neutral', 'bad', 'ok']);
  });
});
