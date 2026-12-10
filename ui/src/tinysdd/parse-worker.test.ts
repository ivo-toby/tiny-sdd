import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseChangeHelp } from './parse-change.js';
import { parseFlagHelp, parseRouteProfiles, parseSelectedProfile, parseWorkerAck, parseWorkerChange, parseWorkerConfig, stateOfStatus } from './parse-worker.js';
import { fixtureData } from './stub-binary.js';

describe('stateOfStatus', () => {
  it('calls a profile measured only for the statuses that have a baseline run', () => {
    for (const status of ['baseline', 'tested-improved', 'tested-inconclusive']) {
      assert.equal(stateOfStatus(status), 'measured');
    }
    for (const status of ['proposed', 'something-new', null]) {
      assert.equal(stateOfStatus(status), 'proposed', String(status));
    }
  });
});

describe('parseWorkerConfig', () => {
  it('reads the workers, the default and where each is defined', () => {
    const parsed = parseWorkerConfig({
      config: { defaultWorker: 'a', workers: { a: { type: 'pi', provider: 'p', model: 'm', profile: 'x-v1' }, b: { type: 'opencode', provider: 'p', model: 'n', opencodeConfig: '/x/oc.json' } } },
      provenance: { workers: { b: { source: 'config.local.json', limitSources: { timeoutMs: 'worker', maxToolCalls: 'profile' } } } },
    });
    const none = { timeoutMs: { value: null, source: 'default' }, maxToolCalls: { value: null, source: 'default' } };
    assert.deepEqual(parsed.ok && parsed.value, {
      defaultWorker: 'a',
      workers: [
        { name: 'a', type: 'pi', provider: 'p', model: 'm', opencodeConfig: null, profileRef: 'x-v1', limits: none, source: 'config.json' },
        { name: 'b', type: 'opencode', provider: 'p', model: 'n', opencodeConfig: '/x/oc.json', profileRef: null, limits: { timeoutMs: { value: null, source: 'worker' }, maxToolCalls: { value: null, source: 'profile' } }, source: 'config.local.json' },
      ],
    });
  });

  it('reads the effective limits and where each comes from; a CLI that names no source gets default', () => {
    const parsed = parseWorkerConfig({
      config: { workers: { a: { type: 'pi', provider: 'p', model: 'm', limits: { timeoutMs: 1_800_000, maxToolCalls: 250, maxCheckRuns: 12 } }, b: { type: 'pi', provider: 'p', model: 'm', limits: { timeoutMs: 600_000, maxToolCalls: 100 } } } },
      provenance: { workers: { a: { source: 'config.json', limitSources: { timeoutMs: 'worker', maxToolCalls: 'worker', maxCheckRuns: 'default' } }, b: { source: 'config.json' } } },
    });
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.value.workers.map((worker) => worker.limits), [
      { timeoutMs: { value: 1_800_000, source: 'worker' }, maxToolCalls: { value: 250, source: 'worker' } },
      { timeoutMs: { value: 600_000, source: 'default' }, maxToolCalls: { value: 100, source: 'default' } },
    ]);
  });

  it('reads the recorded config show, which has no provenance, and rejects output without workers', () => {
    const parsed = parseWorkerConfig(fixtureData('config-show.json'));
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.value.workers.map((worker) => worker.name), ['qwen', 'glm']);
    assert.equal(parsed.value.defaultWorker, 'qwen');
    for (const bad of [undefined, {}, { config: {} }, { config: { workers: [] } }]) {
      assert.ok(!parseWorkerConfig(bad).ok);
    }
  });
});

describe('parseSelectedProfile', () => {
  it('reads the profile id and status, and null for a worker without one', () => {
    assert.deepEqual(parseSelectedProfile({ profile: { id: 'p-v1', status: 'baseline' } }), { ok: true, value: { id: 'p-v1', status: 'baseline', state: 'measured' } });
    assert.deepEqual(parseSelectedProfile({ profile: { id: 'p-v1' } }), { ok: true, value: { id: 'p-v1', status: null, state: 'proposed' } });
    assert.deepEqual(parseSelectedProfile({ worker: {} }), { ok: true, value: null });
    assert.ok(!parseSelectedProfile({ profile: { status: 'baseline' } }).ok);
  });
});

describe('parseRouteProfiles', () => {
  it('keeps selectable profiles with their state and newest pass@1, and the warnings', () => {
    const parsed = parseRouteProfiles({ profiles: [{ id: 'a', status: 'baseline', headline: { pass1: 0.7 } }, { id: 'b', status: 'proposed', headline: null }, { id: 'c', conflict: true }], warnings: ['w', 3] });
    assert.deepEqual(parsed.ok && parsed.value, {
      candidates: [
        { id: 'a', status: 'baseline', state: 'measured', pass1: 0.7 },
        { id: 'b', status: 'proposed', state: 'proposed', pass1: null },
      ],
      warnings: ['w'],
    });
    assert.ok(!parseRouteProfiles({}).ok);
  });
});

describe('parseWorkerChange and parseWorkerAck', () => {
  it('reads what worker set did, with the CLI as the one that says measured', () => {
    const profile = { selectedBy: 'route', id: 'p-v1', status: 'baseline', measured: true, location: 'user', path: '/x' };
    assert.deepEqual(parseWorkerChange({ worker: 'coder', created: false, changed: true, profile: { ...profile, previous: 'old-v1' }, warnings: ['careful'] }), {
      ok: true,
      value: { worker: 'coder', created: false, changed: true, profile: { selectedBy: 'route', id: 'p-v1', status: 'baseline', state: 'measured', previous: 'old-v1' }, warnings: ['careful'] },
    });
    const none = parseWorkerChange({ worker: 'coder', created: true, changed: true, profile: { selectedBy: 'none', status: null, measured: false } });
    assert.deepEqual(none.ok && none.value.profile, { selectedBy: 'none', id: null, status: null, state: 'absent', previous: null });
    assert.ok(!parseWorkerChange({ worker: 'coder' }).ok);
    assert.deepEqual(parseWorkerAck({ worker: 'coder', removed: true }), { ok: true, value: 'coder' });
    assert.ok(!parseWorkerAck({}).ok);
  });
});

describe('parseFlagHelp', () => {
  it('lists the flags of the recorded worker set help, with the limit flags only in the new one', () => {
    const old = parseFlagHelp(fixtureData('handmade-worker-set-help-old.json'));
    const current = parseFlagHelp(fixtureData('handmade-worker-set-help-new.json'));
    assert.ok(old.ok && current.ok);
    assert.deepEqual(old.value, ['--worker', '--provider', '--model', '--profile', '--type', '--opencode-config']);
    assert.deepEqual(current.value.slice(-2), ['--timeout-ms', '--max-tool-calls']);
    assert.ok(!parseFlagHelp({}).ok);
  });
});

describe('the worker help fixtures', () => {
  it('list set, remove and default only in the new one', () => {
    const old = parseChangeHelp(fixtureData('handmade-worker-help-old.json'));
    const current = parseChangeHelp(fixtureData('handmade-worker-help-new.json'));
    assert.ok(old.ok && current.ok);
    for (const name of ['set', 'remove', 'default']) {
      assert.equal(old.value.includes(name), false);
      assert.equal(current.value.includes(name), true);
    }
  });
});
