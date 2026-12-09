import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { validateConfig } from '../config.js';
import { FakeProject } from '../review/engine-fixtures.js';
import { parseReviewerConfig, parseReviewerOverride, resolveReviewer } from '../review/settings.js';
import { parseRegistry } from '../projects/registry.js';
import { resolveFeatureSettings, sameModel } from '../features/settings.js';
import type { FeatureDeps } from '../features/ports.js';
import { createAgentHarnessFactory } from './harness-factory.js';
import type { ControllerHarness, HarnessFactory, HarnessSettings, HarnessStartOptions } from './harness.js';
import { parseControllerConfig, parseControllerOverride, resolveController } from './settings.js';

const BASE = { host: '127.0.0.1', port: 0, dataDir: '/tmp/d', accessKey: 'k'.repeat(32) };

describe('the agent field', () => {
  it('is pi unless set, for the controller and for both reviewers', () => {
    const controller = resolveController({ provider: 'p', model: 'm' }, undefined);
    assert.ok(controller.ok && controller.value.agent === 'pi');
    const reviewer = resolveReviewer({ provider: 'p', model: 'm' }, {});
    assert.ok(reviewer.ok && reviewer.value.agent === 'pi');
  });

  it('reads pi or claude in the daemon config and refuses anything else with CONFIG_INVALID, naming the key', () => {
    for (const section of ['controller', 'reviewer', 'documentReviewer']) {
      const good = validateConfig({ ...BASE, [section]: { agent: 'claude', model: 'opus' } }, 'c.json');
      assert.ok(good.ok, section);
      const bad = validateConfig({ ...BASE, [section]: { agent: 'gemini' } }, 'c.json');
      assert.ok(!bad.ok && bad.error.code === 'CONFIG_INVALID', section);
      assert.match(bad.error.message, new RegExp(`"${section}\\.agent"`, 'u'));
    }
  });

  it('is an override a project may hold, validated the same way', () => {
    assert.deepEqual(parseControllerOverride({ agent: 'claude', model: 'opus' }), { agent: 'claude', model: 'opus' });
    assert.ok(parseControllerOverride({ agent: 'x' }) instanceof Error);
    assert.deepEqual(parseReviewerOverride({ agent: 'claude' }), { agent: 'claude', provider: undefined, model: undefined, thinking: undefined });
    assert.ok(parseReviewerOverride({ agent: 1 }) instanceof Error);
    const registry = parseRegistry({ schemaVersion: 1, projects: [{ id: 'a', path: '/tmp/a', name: 'a', addedAt: '2026-12-01T00:00:00.000Z', controller: { agent: 'claude', model: 'opus' }, documentReviewer: { agent: 'claude' } }] }, 'p.json');
    assert.ok(registry.ok);
    assert.deepEqual(registry.value.projects[0]?.controller, { agent: 'claude', model: 'opus' });
    const bad = parseRegistry({ schemaVersion: 1, projects: [{ id: 'a', path: '/tmp/a', name: 'a', addedAt: 'x', controller: { agent: 'nope' } }] }, 'p.json');
    assert.ok(!bad.ok);
  });

  it('needs no provider for Claude, and a model only', () => {
    const ready = resolveController({ agent: 'claude', model: 'opus' }, undefined);
    assert.ok(ready.ok && ready.value.agent === 'claude' && ready.value.provider === 'claude' && ready.value.model === 'opus');
    const missing = resolveController({ agent: 'claude' }, undefined);
    assert.ok(!missing.ok && missing.error.code === 'CONTROLLER_NOT_CONFIGURED');
    assert.doesNotMatch(missing.error.message, /controller\.provider/u);
    const reviewer = resolveReviewer({ agent: 'claude' }, {}, 'documentReviewer');
    assert.ok(!reviewer.ok && reviewer.error.code === 'DOCUMENT_REVIEWER_NOT_CONFIGURED');
    assert.doesNotMatch(reviewer.error.message, /documentReviewer\.provider/u);
  });

  it('lets a project switch the agent and keeps the daemon value for the others', () => {
    const config = parseControllerConfig({ provider: 'p', model: 'm' });
    assert.ok(config !== undefined && !(config instanceof Error));
    const switched = resolveController(config, { agent: 'claude', model: 'opus' });
    assert.ok(switched.ok && switched.value.agent === 'claude' && switched.value.model === 'opus');
    const same = resolveController(config, undefined);
    assert.ok(same.ok && same.value.agent === 'pi' && same.value.provider === 'p');
  });

  it('parses the reviewer keys for both agents', () => {
    assert.deepEqual(parseReviewerConfig({ agent: 'claude', model: 'opus' }), { agent: 'claude', provider: undefined, model: 'opus', thinking: undefined, piBin: undefined, envPassthrough: undefined, timeoutMinutes: undefined });
  });
});

function deps(config: Partial<FeatureDeps['config']>): FeatureDeps {
  return {
    dataDir: '/data',
    client: { changeList: () => Promise.reject(new Error('unused')), changeStatus: () => Promise.reject(new Error('unused')), changeNew: () => Promise.reject(new Error('unused')), changeApprove: () => Promise.reject(new Error('unused')), changeSkip: () => Promise.reject(new Error('unused')), changeRegister: () => Promise.reject(new Error('unused')), usageRecord: () => Promise.reject(new Error('unused')) },
    support: { check: () => Promise.reject(new Error('unused')), last: () => null },
    projects: { list: () => [], get: () => undefined },
    factory: () => {
      throw new Error('unused');
    },
    writerPromptFile: '/w',
    reviewerPromptFile: '/r',
    interviewPromptFile: '/i',
    env: {},
    config: { controller: () => ({ provider: 'p', model: 'm', skillPath: '/skill' }), documentReviewer: { provider: 'p', model: 'm' }, review: {}, ...config },
    now: () => new Date(0),
    announce: () => undefined,
    skipSkillCheck: true,
  };
}

describe('writer and reviewer must differ in agent, provider or model', () => {
  const project = (): FakeProject => new FakeProject({ id: 'a', name: 'a', path: '/p', addedAt: 'x' }, '/p');

  it('refuses the same agent, provider and model', () => {
    assert.equal(resolveFeatureSettings(deps({}), project()).problem?.code, 'FEATURE_SAME_MODEL');
    const claude = deps({ controller: () => ({ agent: 'claude', model: 'opus', skillPath: '/skill' }), documentReviewer: { agent: 'claude', model: 'opus' } });
    assert.equal(resolveFeatureSettings(claude, project()).problem?.code, 'FEATURE_SAME_MODEL');
  });

  it('accepts the same model name on two agents, and different models on one agent', () => {
    const mixed = deps({ controller: () => ({ agent: 'claude', model: 'm', skillPath: '/skill' }), documentReviewer: { provider: 'p', model: 'm' } });
    const resolved = resolveFeatureSettings(mixed, project());
    assert.equal(resolved.problem, null);
    assert.ok(resolved.controller.ok && resolved.reviewer.ok && !sameModel(resolved.controller.value, resolved.reviewer.value));
    const two = deps({ controller: () => ({ agent: 'claude', model: 'opus', skillPath: '/skill' }), documentReviewer: { agent: 'claude', model: 'sonnet' } });
    assert.equal(resolveFeatureSettings(two, project()).problem, null);
  });
});

describe('the factory of every role', () => {
  function recording(label: string, used: string[]): HarnessFactory {
    return () => {
      used.push(label);
      const harness: ControllerHarness = {
        alive: false,
        start: () => Promise.reject(new Error('unused')),
        send: () => Promise.reject(new Error('unused')),
        clearQueue: () => Promise.reject(new Error('unused')),
        abort: () => Promise.reject(new Error('unused')),
        history: () => Promise.reject(new Error('unused')),
        lastAnswer: () => Promise.reject(new Error('unused')),
        turnUsage: () => Promise.reject(new Error('unused')),
        stop: () => Promise.resolve(),
      };
      return harness;
    };
  }

  function startWith(agent: HarnessSettings['agent']): HarnessStartOptions {
    return { cwd: '/p', sessionFile: '/s', promptFile: '/prompt', env: {}, settings: { ...(agent === undefined ? {} : { agent }), piBin: 'pi', provider: 'p', model: 'm', thinking: undefined, skillPath: undefined } };
  }

  it('picks the harness by the agent of the settings, Pi when there is none', () => {
    const used: string[] = [];
    const factory = createAgentHarnessFactory({ pi: recording('pi', used), claude: recording('claude', used) });
    const handlers = { onEvent: () => undefined, onExit: () => undefined };
    factory(startWith('claude'), handlers);
    factory(startWith('pi'), handlers);
    factory(startWith(undefined), handlers);
    assert.deepEqual(used, ['claude', 'pi', 'pi']);
  });
});
