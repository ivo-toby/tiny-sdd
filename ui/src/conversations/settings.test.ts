import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { checkSkillPath, controllerEnv, defaultSkillPath, parseControllerConfig, parseControllerOverride, resolveController } from './settings.js';

describe('parseControllerConfig', () => {
  it('reads every key and leaves the absent ones out', () => {
    const parsed = parseControllerConfig({ piBin: 'pi', provider: 'p', model: 'm', thinking: 'high', skillPath: '/s', envPassthrough: ['A_B'], idleMinutes: 3, maxProcesses: 2 });
    assert.deepEqual(parsed, { piBin: 'pi', provider: 'p', model: 'm', thinking: 'high', skillPath: '/s', envPassthrough: ['A_B'], idleMinutes: 3, maxProcesses: 2 });
    assert.deepEqual(parseControllerConfig({}), {});
    assert.equal(parseControllerConfig(undefined), undefined);
  });

  it('names the key that is wrong', () => {
    const problem = (value: unknown): string => {
      const parsed = parseControllerConfig(value);
      return parsed instanceof Error ? parsed.message : 'accepted';
    };
    assert.match(problem('x'), /"controller" must be an object/u);
    assert.match(problem({ nope: 1 }), /unknown key "controller.nope"/u);
    assert.match(problem({ provider: '--model' }), /"controller.provider".*does not start with "-"/u);
    assert.match(problem({ model: 'a\nb' }), /"controller.model"/u);
    assert.match(problem({ thinking: 'wild' }), /"controller.thinking" must be one of/u);
    assert.match(problem({ envPassthrough: ['OK', 'bad name'] }), /"controller.envPassthrough"/u);
    assert.match(problem({ mcpServers: ['ok-1', 'bad name'] }), /"controller.mcpServers"/u);
    assert.deepEqual(parseControllerConfig({ mcpServers: ['searxng'] }), { mcpServers: ['searxng'] });
    assert.match(problem({ skillPath: 'relative/path' }), /"controller.skillPath" must be an absolute path/u);
    assert.match(problem({ idleMinutes: 0 }), /"controller.idleMinutes"/u);
  });
});

describe('parseControllerOverride', () => {
  it('accepts provider, model and thinking only', () => {
    assert.deepEqual(parseControllerOverride({ provider: 'p', model: 'm' }), { provider: 'p', model: 'm' });
    assert.ok(parseControllerOverride({ piBin: 'x' }) instanceof Error);
    assert.equal(parseControllerOverride(undefined), undefined);
  });
});

describe('resolveController', () => {
  it('refuses without provider and model and names the config keys', () => {
    const none = resolveController(undefined, undefined);
    assert.ok(!none.ok);
    assert.equal(none.error.code, 'CONTROLLER_NOT_CONFIGURED');
    assert.match(none.error.message, /"controller.provider" and "controller.model"/u);
    const half = resolveController({ provider: 'p' }, undefined);
    assert.ok(!half.ok);
    assert.match(half.error.message, /no "controller.model"\./u);
  });

  it('lets the project override win and has defaults for the rest', () => {
    const resolved = resolveController({ provider: 'p', model: 'm', thinking: 'low' }, { model: 'other', thinking: 'high' }, '/home/x');
    assert.ok(resolved.ok);
    assert.deepEqual(resolved.value, { agent: 'pi', piBin: 'pi', provider: 'p', model: 'other', thinking: 'high', skillPath: '/home/x/.agents/tinysdd/skills/tinysdd', envPassthrough: [], mcpServers: [] });
    assert.equal(defaultSkillPath('/h'), '/h/.agents/tinysdd/skills/tinysdd');
  });

  it('accepts a project that brings both itself', () => {
    assert.ok(resolveController(undefined, { provider: 'p', model: 'm' }).ok);
  });
});

describe('checkSkillPath', () => {
  it('needs a SKILL.md and says which key to change', () => {
    const root = makeTempDir();
    const missing = checkSkillPath(join(root, 'none'), false);
    assert.ok(!missing.ok);
    assert.equal(missing.error.code, 'CONTROLLER_SKILL_MISSING');
    assert.match(missing.error.message, /tinysdd setup/u);
    const custom = checkSkillPath(join(root, 'none'), true);
    assert.ok(!custom.ok);
    assert.match(custom.error.message, /"controller.skillPath"/u);
    mkdirSync(join(root, 'skill'));
    writeFileSync(join(root, 'skill', 'SKILL.md'), 'x');
    assert.ok(checkSkillPath(join(root, 'skill'), true).ok);
  });
});

describe('controllerEnv', () => {
  it('passes PATH, HOME, PI_CODING_AGENT_DIR and the named variables that exist, nothing else', () => {
    const env = controllerEnv({ PATH: '/bin', HOME: '/h', PI_CODING_AGENT_DIR: '/pi', SECRET: 'no', OPENAI_API_KEY: 'k', ABSENT_IN_ENV: undefined }, ['OPENAI_API_KEY', 'NOT_SET', 'ABSENT_IN_ENV']);
    assert.deepEqual(env, { PATH: '/bin', HOME: '/h', PI_CODING_AGENT_DIR: '/pi', OPENAI_API_KEY: 'k' });
  });

  it('leaves PI_CODING_AGENT_DIR out when the daemon has none', () => {
    assert.deepEqual(controllerEnv({ PATH: '/bin', HOME: '/h' }, []), { PATH: '/bin', HOME: '/h' });
  });
});
