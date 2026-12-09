import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FakeProject } from '../review/engine-fixtures.js';
import type { FeatureDeps } from './ports.js';
import { modelName, resolveFeatureSettings, sameModel, settingsView, writerAgent, WRITER_TIMEOUT_MINUTES } from './settings.js';

function deps(config: Partial<FeatureDeps['config']> & { controller?: FeatureDeps['config']['controller'] } = {}, extra: Partial<FeatureDeps> = {}): FeatureDeps {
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
    config: { controller: () => ({ provider: 'wp', model: 'wm', skillPath: '/skill' }), documentReviewer: { provider: 'rp', model: 'rm' }, review: {}, ...config },
    now: () => new Date(0),
    announce: () => undefined,
    skipSkillCheck: true,
    ...extra,
  };
}

function project(extra: Record<string, unknown> = {}): FakeProject {
  return new FakeProject({ id: 'a', name: 'a', path: '/p', addedAt: 'x', ...extra }, '/p');
}

describe('settings of the document loop', () => {
  it('uses the controller to write and documentReviewer to review, with the review limits of the project', () => {
    const resolved = resolveFeatureSettings(deps(), project({ review: { maxRounds: 5, threshold: 'P1' } }));
    assert.equal(resolved.problem, null);
    const view = settingsView(resolved);
    assert.deepEqual([view.writer, view.reviewer, view.threshold, view.maxRounds], [{ provider: 'wp', model: 'wm' }, { provider: 'rp', model: 'rm' }, 'P1', 5]);
  });

  it('has no fallback from documentReviewer to reviewer, and names the missing key', () => {
    const resolved = resolveFeatureSettings(deps({ documentReviewer: {} }), project());
    assert.equal(resolved.problem?.code, 'DOCUMENT_REVIEWER_NOT_CONFIGURED');
    assert.match(resolved.problem.message, /documentReviewer/u);
    assert.equal(settingsView(resolved).problem?.code, 'DOCUMENT_REVIEWER_NOT_CONFIGURED');
  });

  it('gives the reviewer the variables of the writer when it names none of its own', () => {
    const controller = (): ReturnType<FeatureDeps['config']['controller']> => ({ provider: 'wp', model: 'wm', skillPath: '/skill', envPassthrough: ['GATEWAY_KEY'] });
    const inherited = resolveFeatureSettings(deps({ controller }), project());
    assert.ok(inherited.reviewer.ok);
    assert.deepEqual(inherited.reviewer.value.envPassthrough, ['GATEWAY_KEY']);
    const own = resolveFeatureSettings(deps({ controller, documentReviewer: { provider: 'rp', model: 'rm', envPassthrough: ['OTHER_KEY'] } }), project());
    assert.ok(own.reviewer.ok);
    assert.deepEqual(own.reviewer.value.envPassthrough, ['OTHER_KEY']);
  });

  it('names a missing controller', () => {
    assert.equal(resolveFeatureSettings(deps({ controller: () => undefined }), project()).problem?.code, 'CONTROLLER_NOT_CONFIGURED');
  });

  it('refuses the same provider and model for writer and reviewer whatever the thinking level, and a project override that makes them equal', () => {
    const same = resolveFeatureSettings(deps({ documentReviewer: { provider: 'wp', model: 'wm', thinking: 'low' } }), project());
    assert.equal(same.problem?.code, 'FEATURE_SAME_MODEL');
    const overridden = resolveFeatureSettings(deps(), project({ documentReviewer: { provider: 'wp', model: 'wm' } }));
    assert.equal(overridden.problem?.code, 'FEATURE_SAME_MODEL');
    assert.equal(resolveFeatureSettings(deps(), project()).problem, null);
  });

  it('checks the skill folder unless a test skips it', () => {
    const resolved = resolveFeatureSettings(deps({}, { skipSkillCheck: false, home: '/nonexistent-home' }), project());
    assert.equal(resolved.problem?.code, 'CONTROLLER_SKILL_MISSING');
  });

  it('gives the writer its own time limit and the controller model name', () => {
    const resolved = resolveFeatureSettings(deps(), project());
    assert.ok(resolved.controller.ok && resolved.reviewer.ok);
    const writer = writerAgent(resolved.controller.value);
    assert.equal(writer.timeoutMinutes, WRITER_TIMEOUT_MINUTES);
    assert.equal(modelName(writer), 'wp/wm');
    assert.equal(sameModel(resolved.controller.value, resolved.reviewer.value), false);
  });
});
