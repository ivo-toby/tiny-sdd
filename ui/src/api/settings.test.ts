import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { loadConfig } from '../config.js';
import { isRecord } from '../result.js';
import { createLiveSettings, type LiveSettings } from '../settings/live-settings.js';
import { createSettingsService } from '../settings/service.js';
import { bearer, errorCode, json, sameOrigin, send, startHarness, type Harness, type Reply } from './harness.js';

const ACCESS_KEY = 'f00dfeed'.repeat(8);
const ENV_NAME = 'SETTINGS_TEST_HOLDER';
const ENV_VALUE = 'env-secret-must-not-leak';
const FILE_MODE = 0o640;
const HTTP_OK = 200;
const HTTP_BAD = 400;
const BASE_CONFIG = {
  controller: { provider: 'anthropic', model: 'claude-a', piBin: '/opt/pi', envPassthrough: [ENV_NAME], idleMinutes: 20 },
  futureKey: { keep: 'me' },
};

interface Rig {
  readonly h: Harness;
  readonly configFile: string;
  readonly live: LiveSettings;
}

async function rig(): Promise<Rig> {
  const holder: { configFile: string; live: LiveSettings | undefined } = { configFile: '', live: undefined };
  const h = await startHarness({
    projects: [{ name: 'alpha' }, { name: 'beta' }],
    replay: { 'config show': 'config-show.json' },
    settings: ({ hub, dataDir, root }) => {
      const configFile = join(root, 'cfg', 'config.json');
      mkdirSync(dirname(configFile), { recursive: true });
      writeFileSync(configFile, JSON.stringify({ host: '127.0.0.1', port: 4817, dataDir, accessKey: ACCESS_KEY, controller: BASE_CONFIG.controller }, null, 2), { mode: FILE_MODE });
      chmodSync(configFile, FILE_MODE);
      const loaded = loadConfig({ configFile, defaultDataDir: dataDir });
      assert.ok(loaded.ok && loaded.value !== undefined);
      const live = createLiveSettings(loaded.value);
      writeFileSync(configFile, JSON.stringify({ host: '127.0.0.1', port: 4817, dataDir, accessKey: ACCESS_KEY, ...BASE_CONFIG }, null, 2));
      holder.configFile = configFile;
      holder.live = live;
      return createSettingsService({ configFile, dataDir, live, hub });
    },
  });
  assert.ok(holder.live !== undefined);
  return { h, configFile: holder.configFile, live: holder.live };
}

function get(h: Harness, path: string, headers: Record<string, string> = bearer()): Promise<Reply> {
  return send(h, { path, headers });
}

function put(h: Harness, path: string, body: unknown, headers: Record<string, string> = { ...bearer(), ...sameOrigin(h) }): Promise<Reply> {
  return send(h, { method: 'PUT', path, headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
}

function data(reply: Reply): Record<string, unknown> {
  const body = json(reply);
  const value = isRecord(body) ? body['data'] : undefined;
  assert.ok(isRecord(value), reply.text);
  return value;
}

function jsonFile(file: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  assert.ok(isRecord(parsed));
  return parsed;
}

const fileOf = jsonFile;

function entriesOf(registry: Record<string, unknown>): Record<string, unknown>[] {
  const list = registry['projects'];
  assert.ok(Array.isArray(list));
  return list.filter(isRecord);
}

describe('global settings routes', () => {
  let r: Rig;
  before(async () => {
    process.env[ENV_NAME] = ENV_VALUE;
    r = await rig();
  });
  afterEach(() => {
    writeFileSync(r.configFile, JSON.stringify({ host: '127.0.0.1', port: 4817, dataDir: r.h.dataDir, accessKey: ACCESS_KEY, ...BASE_CONFIG }, null, 2));
  });
  after(async () => {
    Reflect.deleteProperty(process.env, ENV_NAME);
    await r.h.close();
  });

  it('needs a session on both methods', async () => {
    assert.equal(errorCode(await get(r.h, '/api/settings', {})), 'UNAUTHENTICATED');
    assert.equal(errorCode(await put(r.h, '/api/settings', { port: 5000 }, sameOrigin(r.h))), 'UNAUTHENTICATED');
    assert.equal(fileOf(r.configFile)['port'], 4817);
  });

  it('refuses a write with a foreign or missing Origin, or a foreign Host', async () => {
    const foreign = await put(r.h, '/api/settings', { port: 5000 }, { ...bearer(), origin: 'http://evil.example', 'content-type': 'application/json' });
    assert.equal(errorCode(foreign), 'ORIGIN_NOT_ALLOWED');
    const missing = await put(r.h, '/api/settings', { port: 5000 }, { ...bearer(), 'content-type': 'application/json' });
    assert.equal(errorCode(missing), 'ORIGIN_NOT_ALLOWED');
    const host = await put(r.h, '/api/settings', { port: 5000 }, { ...bearer(), ...sameOrigin(r.h), host: 'evil.example' });
    assert.equal(errorCode(host), 'HOST_NOT_ALLOWED');
    assert.equal(fileOf(r.configFile)['port'], 4817);
  });

  it('reads the settings with their apply mode, and never the access key or an environment value', async () => {
    const reply = await get(r.h, '/api/settings');
    assert.equal(reply.status, HTTP_OK);
    assert.ok(!reply.text.includes(ACCESS_KEY), 'access key leaked');
    assert.ok(!reply.text.includes(ENV_VALUE), 'environment value leaked');
    assert.ok(!reply.text.includes('futureKey'));
    assert.ok(!reply.text.includes('accessKey'));
    const settings = data(reply);
    assert.equal(settings['host'], '127.0.0.1');
    assert.equal(settings['port'], 4817);
    assert.equal(settings['projectRoots'], null);
    assert.deepEqual(settings['controller'], BASE_CONFIG.controller);
    assert.deepEqual(settings['reviewer'], {});
    const apply = settings['apply'];
    assert.ok(isRecord(apply));
    assert.equal(apply['controller.model'], 'live');
    assert.equal(apply['reviewer.provider'], 'live');
    assert.equal(apply['documentReviewer.model'], 'live');
    assert.deepEqual(settings['documentReviewer'], {});
    assert.equal(apply['review.threshold'], 'live');
    assert.equal(apply['host'], 'restart');
    assert.equal(apply['port'], 'restart');
    assert.equal(apply['projectRoots'], 'restart');
    assert.equal(apply['controller.maxProcesses'], 'restart');
    assert.deepEqual(settings['restartPending'], []);
  });

  const invalid: readonly (readonly [string, unknown, string])[] = [
    ['controller not an object', { controller: 'x' }, 'SETTINGS_CONTROLLER_INVALID'],
    ['controller thinking', { controller: { thinking: 'bogus' } }, 'SETTINGS_CONTROLLER_INVALID'],
    ['controller unknown key', { controller: { colour: 'red' } }, 'SETTINGS_CONTROLLER_INVALID'],
    ['controller env name', { controller: { envPassthrough: ['not a name'] } }, 'SETTINGS_CONTROLLER_INVALID'],
    ['controller relative skillPath', { controller: { skillPath: 'rel/path' } }, 'SETTINGS_CONTROLLER_INVALID'],
    ['controller flag-like model', { controller: { model: '--evil' } }, 'SETTINGS_CONTROLLER_INVALID'],
    ['reviewer timeout', { reviewer: { timeoutMinutes: 0 } }, 'SETTINGS_REVIEWER_INVALID'],
    ['reviewer not an object', { reviewer: [] }, 'SETTINGS_REVIEWER_INVALID'],
    ['document reviewer timeout', { documentReviewer: { timeoutMinutes: 0 } }, 'SETTINGS_DOCUMENT_REVIEWER_INVALID'],
    ['document reviewer unknown key', { documentReviewer: { colour: 'red' } }, 'SETTINGS_DOCUMENT_REVIEWER_INVALID'],
    ['review threshold', { review: { threshold: 'P9' } }, 'SETTINGS_REVIEW_INVALID'],
    ['review rounds', { review: { maxRounds: 99 } }, 'SETTINGS_REVIEW_INVALID'],
    ['review enabled', { review: { enabled: 'yes' } }, 'SETTINGS_REVIEW_INVALID'],
    ['review operator', { review: { operator: '-x' } }, 'SETTINGS_REVIEW_INVALID'],
    ['projectRoots relative', { projectRoots: ['relative'] }, 'SETTINGS_PROJECT_ROOTS_INVALID'],
    ['projectRoots empty', { projectRoots: [] }, 'SETTINGS_PROJECT_ROOTS_INVALID'],
    ['projectRoots not a list', { projectRoots: '/home' }, 'SETTINGS_PROJECT_ROOTS_INVALID'],
    ['host empty', { host: '' }, 'SETTINGS_HOST_INVALID'],
    ['host number', { host: 5 }, 'SETTINGS_HOST_INVALID'],
    ['host null', { host: null }, 'SETTINGS_HOST_INVALID'],
    ['host on every interface without allowedHosts', { host: '0.0.0.0' }, 'SETTINGS_HOST_INVALID'],
    ['port negative', { port: -1 }, 'SETTINGS_PORT_INVALID'],
    ['port too large', { port: 70000 }, 'SETTINGS_PORT_INVALID'],
    ['port fraction', { port: 1.5 }, 'SETTINGS_PORT_INVALID'],
    ['port text', { port: '80' }, 'SETTINGS_PORT_INVALID'],
    ['access key', { accessKey: 'b'.repeat(40) }, 'SETTINGS_UNKNOWN_FIELD'],
    ['data directory', { dataDir: '/tmp/x' }, 'SETTINGS_UNKNOWN_FIELD'],
    ['empty patch', {}, 'INVALID_BODY'],
    ['array body', [], 'INVALID_BODY'],
  ];
  for (const [name, body, code] of invalid) {
    it(`refuses ${name} with ${code} and leaves the file alone`, async () => {
      const before = readFileSync(r.configFile, 'utf8');
      const reply = await put(r.h, '/api/settings', body);
      assert.equal(errorCode(reply), code, reply.text);
      assert.equal(reply.status, HTTP_BAD);
      assert.equal(readFileSync(r.configFile, 'utf8'), before);
      assert.ok(!reply.text.includes(ACCESS_KEY));
    });
  }

  it('refuses a body that is not JSON', async () => {
    const reply = await put(r.h, '/api/settings', '{nope');
    assert.equal(errorCode(reply), 'INVALID_BODY');
  });

  it('validates every field before it writes any', async () => {
    const before = readFileSync(r.configFile, 'utf8');
    const reply = await put(r.h, '/api/settings', { review: { enabled: true }, port: 99_999 });
    assert.equal(errorCode(reply), 'SETTINGS_PORT_INVALID');
    assert.equal(readFileSync(r.configFile, 'utf8'), before);
  });

  it('merges sections key by key, keeps the access key, unknown keys and the file mode, and leaves no temp file', async () => {
    const reply = await put(r.h, '/api/settings', {
      controller: { model: 'claude-b', thinking: 'high' },
      reviewer: { provider: 'openai', model: 'gpt-x' },
      review: { enabled: true, threshold: 'P1', maxRounds: 4, operator: 'ivo', autoAccept: true },
      projectRoots: [r.h.root],
      port: 5000,
    });
    assert.equal(reply.status, HTTP_OK, reply.text);
    assert.ok(!reply.text.includes(ACCESS_KEY));
    assert.ok(!reply.text.includes(ENV_VALUE));
    const file = fileOf(r.configFile);
    assert.equal(file['accessKey'], ACCESS_KEY);
    assert.deepEqual(file['futureKey'], { keep: 'me' });
    assert.equal(file['port'], 5000);
    assert.equal(file['host'], '127.0.0.1');
    assert.deepEqual(file['projectRoots'], [r.h.root]);
    assert.deepEqual(file['controller'], { ...BASE_CONFIG.controller, model: 'claude-b', thinking: 'high' });
    assert.deepEqual(file['reviewer'], { provider: 'openai', model: 'gpt-x' });
    assert.deepEqual(file['review'], { enabled: true, threshold: 'P1', maxRounds: 4, operator: 'ivo', autoAccept: true });
    assert.equal(statSync(r.configFile).mode & 0o777, FILE_MODE);
    assert.deepEqual(readdirSync(dirname(r.configFile)), ['config.json']);
    const answer = data(reply);
    assert.deepEqual(answer['restartPending'], ['port', 'projectRoots']);
    assert.deepEqual(answer['review'], file['review']);
  });

  it('removes a key set to null and a section set to null', async () => {
    const reply = await put(r.h, '/api/settings', { controller: { thinking: null, model: null }, review: null, projectRoots: null });
    assert.equal(reply.status, HTTP_OK, reply.text);
    const file = fileOf(r.configFile);
    assert.deepEqual(file['controller'], { provider: 'anthropic', piBin: '/opt/pi', envPassthrough: [ENV_NAME], idleMinutes: 20 });
    assert.ok(!('review' in file));
    assert.ok(!('projectRoots' in file));
    assert.deepEqual(data(reply)['review'], {});
  });

  it('saves the reviewer for specs and plans, applies it live and names its own key in a refusal', async () => {
    const reply = await put(r.h, '/api/settings', { documentReviewer: { provider: 'openai', model: 'gpt-doc', thinking: 'high', envPassthrough: [ENV_NAME] } });
    assert.equal(reply.status, HTTP_OK, reply.text);
    assert.deepEqual(data(reply)['documentReviewer'], { provider: 'openai', model: 'gpt-doc', thinking: 'high', envPassthrough: [ENV_NAME] });
    assert.equal(r.live.documentConfig.documentReviewer.model, 'gpt-doc');
    assert.ok(!reply.text.includes(ENV_VALUE));
    assert.deepEqual(fileOf(r.configFile)['documentReviewer'], { provider: 'openai', model: 'gpt-doc', thinking: 'high', envPassthrough: [ENV_NAME] });
    const refused = await put(r.h, '/api/settings', { documentReviewer: { thinking: 'bogus' } });
    assert.equal(errorCode(refused), 'SETTINGS_DOCUMENT_REVIEWER_INVALID');
    assert.match(refused.text, /documentReviewer\.thinking/u);
    await put(r.h, '/api/settings', { documentReviewer: null });
    assert.equal(r.live.documentConfig.documentReviewer.model, undefined);
  });

  it('applies controller, reviewer and review live, and port only after a restart', async () => {
    assert.notEqual(r.live.controller()?.model, 'claude-c');
    const reply = await put(r.h, '/api/settings', { controller: { model: 'claude-c' }, reviewer: { provider: 'p', model: 'm' }, review: { enabled: true }, port: 6000 });
    assert.equal(reply.status, HTTP_OK, reply.text);
    assert.equal(r.live.controller()?.model, 'claude-c');
    assert.equal(r.live.reviewConfig.reviewer.model, 'm');
    assert.equal(r.live.reviewConfig.review.enabled, true);
    assert.deepEqual(data(reply)['restartPending'], ['port']);
    const again = await put(r.h, '/api/settings', { port: 4817 });
    assert.deepEqual(data(again)['restartPending'], []);
  });
});

describe('project settings routes', () => {
  let r: Rig;
  before(async () => {
    r = await rig();
    const file = join(r.h.dataDir, 'projects.json');
    const registry = jsonFile(file);
    writeFileSync(file, JSON.stringify({ ...registry, projects: entriesOf(registry).map((entry) => ({ ...entry, note: `keep-${String(entry['id'])}` })), extra: true }));
    await r.h.hub.reload();
  });
  after(async () => {
    await r.h.close();
  });

  it('needs a session, the Origin check on write, and a known project', async () => {
    assert.equal(errorCode(await get(r.h, '/api/projects/alpha/settings', {})), 'UNAUTHENTICATED');
    assert.equal(errorCode(await put(r.h, '/api/projects/alpha/settings', { review: { enabled: true } }, sameOrigin(r.h))), 'UNAUTHENTICATED');
    assert.equal(errorCode(await put(r.h, '/api/projects/alpha/settings', { review: { enabled: true } }, { ...bearer(), origin: 'http://evil.example', 'content-type': 'application/json' })), 'ORIGIN_NOT_ALLOWED');
    assert.equal(errorCode(await get(r.h, '/api/projects/nope/settings')), 'PROJECT_NOT_FOUND');
    assert.equal(errorCode(await put(r.h, '/api/projects/nope/settings', { review: { enabled: true } })), 'PROJECT_NOT_FOUND');
  });

  it('reads no overrides, the effective defaults and the worker, without secrets', async () => {
    const reply = await get(r.h, '/api/projects/alpha/settings');
    assert.equal(reply.status, HTTP_OK, reply.text);
    assert.ok(!reply.text.includes(ACCESS_KEY));
    const view = data(reply);
    assert.deepEqual(view['overrides'], { controller: null, reviewer: null, review: null, documentReviewer: null });
    assert.deepEqual(view['effective'], {
      controller: { agent: 'pi', provider: 'anthropic', model: 'claude-a', thinking: null },
      reviewer: { agent: 'pi', provider: null, model: null, thinking: null },
      documentReviewer: { agent: 'pi', provider: null, model: null, thinking: null },
      review: { enabled: false, threshold: 'P2', maxRounds: 3, maxQuestions: 8, autoAccept: false, operator: null },
    });
    assert.equal(view['available'], true);
    assert.deepEqual(view['workers'], [
      { name: 'qwen', provider: 'local', model: 'qwen3-coder-30b' },
      { name: 'glm', provider: 'zai', model: 'glm-4.6' },
    ]);
  });

  it('writes overrides, merges them over the default and leaves other projects and unknown keys alone', async () => {
    const reply = await put(r.h, '/api/projects/alpha/settings', { controller: { model: 'claude-z' }, review: { threshold: 'P1', enabled: true }, reviewer: { agent: 'pi', provider: 'openai', model: 'gpt-y' } });
    assert.equal(reply.status, HTTP_OK, reply.text);
    const view = data(reply);
    assert.deepEqual(view['overrides'], { controller: { model: 'claude-z' }, reviewer: { agent: 'pi', provider: 'openai', model: 'gpt-y' }, review: { threshold: 'P1', enabled: true }, documentReviewer: null });
    assert.deepEqual(view['effective'], {
      controller: { agent: 'pi', provider: 'anthropic', model: 'claude-z', thinking: null },
      reviewer: { agent: 'pi', provider: 'openai', model: 'gpt-y', thinking: null },
      documentReviewer: { agent: 'pi', provider: null, model: null, thinking: null },
      review: { enabled: true, threshold: 'P1', maxRounds: 3, maxQuestions: 8, autoAccept: false, operator: null },
    });
    const saved = jsonFile(join(r.h.dataDir, 'projects.json'));
    assert.equal(saved['extra'], true);
    const [alpha, beta] = entriesOf(saved);
    assert.ok(alpha !== undefined && beta !== undefined);
    assert.equal(alpha['note'], 'keep-alpha');
    assert.deepEqual(alpha['controller'], { model: 'claude-z' });
    assert.equal(beta['note'], 'keep-beta');
    assert.ok(!('controller' in beta));
    const other = data(await get(r.h, '/api/projects/beta/settings'));
    assert.deepEqual(other['overrides'], { controller: null, reviewer: null, review: null, documentReviewer: null });
    const ref = r.h.hub.get('alpha')?.ref;
    assert.deepEqual(ref?.controller, { model: 'claude-z' });
  });

  it('clears an override with null, per key or whole', async () => {
    const reply = await put(r.h, '/api/projects/alpha/settings', { controller: { model: null }, review: { threshold: null }, reviewer: null });
    assert.equal(reply.status, HTTP_OK, reply.text);
    assert.deepEqual(data(reply)['overrides'], { controller: null, reviewer: null, review: { enabled: true }, documentReviewer: null });
    const cleared = await put(r.h, '/api/projects/alpha/settings', { review: null });
    assert.deepEqual(data(cleared)['overrides'], { controller: null, reviewer: null, review: null, documentReviewer: null });
  });

  const invalid: readonly (readonly [string, unknown, string])[] = [
    ['controller thinking', { controller: { thinking: 'bogus' } }, 'SETTINGS_CONTROLLER_INVALID'],
    ['controller key a project cannot override', { controller: { piBin: '/x' } }, 'SETTINGS_CONTROLLER_INVALID'],
    ['reviewer key a project cannot override', { reviewer: { timeoutMinutes: 5 } }, 'SETTINGS_REVIEWER_INVALID'],
    ['document reviewer key a project cannot override', { documentReviewer: { piBin: 'x' } }, 'SETTINGS_DOCUMENT_REVIEWER_INVALID'],
    ['review rounds', { review: { maxRounds: 0 } }, 'SETTINGS_REVIEW_INVALID'],
    ['review not an object', { review: 'on' }, 'SETTINGS_REVIEW_INVALID'],
    ['unknown field', { host: 'x' }, 'SETTINGS_UNKNOWN_FIELD'],
    ['empty patch', {}, 'INVALID_BODY'],
  ];
  for (const [name, body, code] of invalid) {
    it(`refuses ${name} with ${code} and leaves the registry alone`, async () => {
      const file = join(r.h.dataDir, 'projects.json');
      const before = readFileSync(file, 'utf8');
      const reply = await put(r.h, '/api/projects/alpha/settings', body);
      assert.equal(errorCode(reply), code, reply.text);
      assert.equal(readFileSync(file, 'utf8'), before);
    });
  }
});
