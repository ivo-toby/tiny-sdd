import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseInit, parseModels } from './parse-setup.js';
import { fixtureData } from './stub-binary.js';

describe('parseModels', () => {
  it('keeps profiles that name a route and drops those without one or in conflict', () => {
    const parsed = parseModels(fixtureData('handmade-models.json'));
    assert.ok(parsed.ok);
    assert.deepEqual(
      parsed.value.profiles.map((profile) => profile.id),
      ['titan-flint-ud-q3-256k-v1', 'titan-gemma4-26b-a4b-2x64k-lim-v1', 'titan-gemma4-26b-a4b-2x64k-v1'],
    );
    assert.deepEqual(parsed.value.profiles[0], {
      id: 'titan-flint-ud-q3-256k-v1',
      route: 'titan/llamacpp/flint-ud-q3-256k',
      status: 'baseline',
      contextWindow: 256000,
      pass1: 0.697,
    });
    assert.match(parsed.value.warnings[0] ?? '', /no profile registry installed/);
  });

  it('reads missing optional facts as null and rejects output without a profile list', () => {
    const parsed = parseModels({ profiles: [{ id: 'a', route: 'r' }] });
    assert.deepEqual(parsed.ok && parsed.value, { profiles: [{ id: 'a', route: 'r', status: null, contextWindow: null, pass1: null }], warnings: [] });
    for (const bad of [undefined, {}, { profiles: 'x' }, []]) {
      const result = parseModels(bad);
      assert.ok(!result.ok);
      assert.equal(result.error.code, 'TINYSDD_INVALID_OUTPUT');
    }
  });
});

describe('parseInit', () => {
  it('reads whether the config was written and the selected profile', () => {
    assert.deepEqual(parseInit({ configCreated: true, profile: { id: 'p-v1', selectedBy: 'argument' } }), { ok: true, value: { configCreated: true, profile: 'p-v1' } });
    assert.deepEqual(parseInit({ configCreated: false }), { ok: true, value: { configCreated: false, profile: null } });
  });

  it('rejects output that is not an init result', () => {
    for (const bad of [null, {}, { configCreated: 'yes' }]) {
      assert.ok(!parseInit(bad).ok);
    }
  });
});
