import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { loadConfig } from '../config.js';
import { createConversationManager } from '../conversations/manager.js';
import { makeRig } from '../review/engine-rig.js';
import { makeTempDir } from '../testing.js';
import { createLiveSettings } from './live-settings.js';

function liveFrom(extra: Record<string, unknown>): ReturnType<typeof createLiveSettings> {
  const dir = makeTempDir();
  const file = join(dir, 'config.json');
  writeFileSync(file, JSON.stringify({ host: '127.0.0.1', port: 4817, dataDir: join(dir, 'd'), accessKey: 'e'.repeat(64), ...extra }));
  const loaded = loadConfig({ configFile: file, defaultDataDir: dir });
  assert.ok(loaded.ok && loaded.value !== undefined);
  return createLiveSettings(loaded.value);
}

describe('live settings', () => {
  it('reports the values the process started with, and the new ones after apply', () => {
    const live = liveFrom({ controller: { provider: 'a', model: 'b' }, review: { enabled: false } });
    assert.equal(live.controller()?.model, 'b');
    live.apply({ controller: { provider: 'a', model: 'c' }, review: { enabled: true } });
    assert.equal(live.controller()?.model, 'c');
    assert.equal(live.reviewConfig.review.enabled, true);
    assert.deepEqual(live.reviewConfig.reviewer, {});
    assert.equal(live.startup()['port'], '4817');
  });

  it('a conversation manager reads the controller from its source at each create', () => {
    const root = makeTempDir();
    const skill = join(root, 'skill');
    mkdirSync(skill);
    writeFileSync(join(skill, 'SKILL.md'), '# skill');
    const live = liveFrom({});
    const manager = createConversationManager({ dataDir: join(root, 'data'), controller: undefined, controllerSource: live.controller, promptFile: '/unused' });
    const project = { id: 'alpha', path: root };
    const before = manager.create(project);
    assert.ok(!before.ok);
    assert.equal(before.error.code, 'CONTROLLER_NOT_CONFIGURED');
    live.apply({ controller: { provider: 'anthropic', model: 'claude-x', skillPath: skill } });
    const after = manager.create(project);
    assert.ok(after.ok, after.ok ? '' : after.error.message);
  });

  it('the review engine reads review and reviewer from its config at each look', () => {
    const live = liveFrom({ review: { enabled: false } });
    const rig = makeRig({ config: live.reviewConfig });
    const off = rig.engine.snapshotData('alpha')?.settings;
    assert.ok(off !== undefined);
    assert.equal(off.enabled, false);
    assert.equal(off.reviewer, null);
    live.apply({ reviewer: { provider: 'openai', model: 'gpt-x' }, review: { enabled: true, threshold: 'P0', operator: 'ivo' } });
    const on = rig.engine.snapshotData('alpha')?.settings;
    assert.ok(on !== undefined);
    assert.equal(on.enabled, true);
    assert.equal(on.threshold, 'P0');
    assert.deepEqual(on.reviewer, { provider: 'openai', model: 'gpt-x' });
    assert.equal(on.operatorSet, true);
  });
});
