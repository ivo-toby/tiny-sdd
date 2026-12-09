import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { isRecord } from '../result.js';
import { makeTempDir } from '../testing.js';
import { REAL_CLI } from '../tinysdd/stub-binary.js';
import { bearer, errorCode, eventually, json, sameOrigin, send, startHarness, type Harness, type Reply } from './harness.js';

const BASE = '/api/projects/alpha';
const PASSTHROUGH = Object.fromEntries(['config show', 'models', 'worker', 'worker set', 'worker remove', 'worker default'].map((key) => [key, REAL_CLI]));
const FAKE_KEY = 'sk-fake-oc-0000-never-leave-this-file';
const FAKE_HEADER = 'x-fake-oc-header-9999';
const FAKE_URL = 'http://fake-oc-host.invalid:1234/v1';

const CONFIG_FILE = `{
  // OpenCode's own file: comments are allowed
  "provider": {
    "lab": {
      "npm": "@ai-sdk/openai-compatible",
      "options": { "baseURL": "${FAKE_URL}", "apiKey": "${FAKE_KEY}", "headers": { "x-token": "${FAKE_HEADER}" } },
      "models": { "qwen3-coder": { "name": "Qwen", "limit": { "context": 1 } }, "gemma4": {} }
    },
    "other-sdk": { "npm": "@ai-sdk/anthropic", "models": { "claude": {} } }
  },
  "providers": {
    "native": { "package": "@ai-sdk/openai-compatible", "settings": { "apiKey": "${FAKE_KEY}" }, "models": { "tiny": {} } }
  }
}`;

interface Options {
  readonly body?: unknown;
  readonly headers?: Record<string, string>;
}

function send2(h: Harness, method: string, path: string, options: Options = {}): Promise<Reply> {
  const { body, headers = { ...bearer(), ...sameOrigin(h) } } = options;
  return send(h, { method, path: `${BASE}${path}`, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

function dataOf(reply: Reply): Record<string, unknown> {
  const body = json(reply);
  const value = isRecord(body) ? body['data'] : undefined;
  assert.ok(isRecord(value), reply.text);
  return value;
}

function messageOf(reply: Reply): string {
  const body = json(reply);
  const error = isRecord(body) ? body['error'] : undefined;
  return isRecord(error) && typeof error['message'] === 'string' ? error['message'] : '';
}

function workerNamed(reply: Reply, name: string): Record<string, unknown> | undefined {
  const top = dataOf(reply)['workers'];
  const list = isRecord(top) ? top['workers'] : top;
  assert.ok(Array.isArray(list));
  return list.filter(isRecord).find((worker) => worker['name'] === name);
}

describe('OpenCode workers through the real CLI', () => {
  let h: Harness;
  let files: string;
  const saved: Record<string, string | undefined> = {};

  before(async () => {
    const registry = makeTempDir();
    const bundled = join(registry, 'bundled');
    mkdirSync(bundled, { recursive: true });
    files = makeTempDir();
    writeFileSync(join(files, 'opencode.json'), CONFIG_FILE);
    writeFileSync(join(files, 'broken.json'), `{ "provider": { "x": { "apiKey": "${FAKE_KEY}" `);
    writeFileSync(join(files, 'none.json'), '{ "provider": { "other": { "npm": "@ai-sdk/anthropic", "models": { "claude": {} } } } }');
    for (const [key, value] of [['TINYSDD_CONFIG_DIR', join(registry, 'config')], ['TINYSDD_BUNDLED_PROFILES_DIR', bundled]] as const) {
      saved[key] = process.env[key];
      process.env[key] = value;
    }
    h = await startHarness({ projects: [{ name: 'alpha', initialised: false }] });
    h.stub.set({ passthrough: PASSTHROUGH });
    execFileSync(process.execPath, [REAL_CLI, '--json', '--project', h.projectPath('alpha'), 'init', '--worker', 'coder', '--provider', 'homelab', '--model', 'titan/gemma'], { stdio: 'ignore' });
    await eventually(() => h.hub.get('alpha')?.available === true);
  });
  after(async () => {
    await h.close();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) {
        Reflect.deleteProperty(process.env, key);
      } else {
        process.env[key] = value;
      }
    }
  });

  it('lists the provider and model names of the file in both shapes, and nothing else of it', async () => {
    const reply = await send2(h, 'GET', `/workers/opencode-models?path=${encodeURIComponent(join(files, 'opencode.json'))}`, { headers: bearer() });
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(dataOf(reply), { providers: [{ id: 'native', models: ['tiny'] }, { id: 'lab', models: ['qwen3-coder', 'gemma4'] }], skipped: 1, unavailable: null });
    for (const secret of [FAKE_KEY, FAKE_HEADER, FAKE_URL, 'limit']) {
      assert.equal(reply.text.includes(secret), false, `${secret} must not be sent`);
    }
  });

  it('says in a plain sentence why a file cannot be listed, without a detail of the file', async () => {
    const ask = (path: string): Promise<Reply> => send2(h, 'GET', `/workers/opencode-models?path=${encodeURIComponent(path)}`, { headers: bearer() });
    const sentence = async (path: string): Promise<string> => {
      const reply = await ask(path);
      assert.equal(reply.status, 200, reply.text);
      const data = dataOf(reply);
      assert.deepEqual(data['providers'], []);
      const text = data['unavailable'];
      assert.equal(typeof text, 'string');
      return String(text);
    };
    assert.match(await sentence(join(files, 'missing.json')), /could not be read/u);
    const broken = await sentence(join(files, 'broken.json'));
    assert.match(broken, /not valid JSON/u);
    assert.equal(broken.includes(FAKE_KEY), false);
    assert.match(await sentence(join(files, 'none.json')), /no provider this worker can use/u);
    assert.match(await sentence(files), /could not be read/u);
    for (const bad of ['relative.json', '', '../x.json']) {
      const refused = await ask(bad);
      assert.equal(refused.status, 400, bad);
      assert.equal(errorCode(refused), 'INVALID_QUERY');
      assert.match(messageOf(refused), /absolute path/u);
    }
    assert.equal((await send2(h, 'GET', '/workers/opencode-models?path=%2Fx', { headers: {} })).status, 401);
  });

  it('makes an OpenCode worker, shows its type and file, and changes it to Pi and back', async () => {
    const file = join(files, 'opencode.json');
    const made = await send2(h, 'PUT', '/workers/oc', { body: { type: 'opencode', opencodeConfig: file, provider: 'lab', model: 'qwen3-coder' } });
    assert.equal(made.status, 200, made.text);
    const worker = workerNamed(made, 'oc');
    assert.equal(worker?.['type'], 'opencode');
    assert.equal(worker['opencodeConfig'], file);
    assert.equal(workerNamed(made, 'coder')?.['type'], 'pi');
    assert.equal(workerNamed(made, 'coder')?.['opencodeConfig'], null);
    const toPi = await send2(h, 'PUT', '/workers/oc', { body: { type: 'pi' } });
    assert.equal(toPi.status, 200, toPi.text);
    assert.equal(workerNamed(toPi, 'oc')?.['type'], 'pi');
    assert.equal(workerNamed(toPi, 'oc')?.['opencodeConfig'], null);
    const back = await send2(h, 'PUT', '/workers/oc', { body: { type: 'opencode' } });
    assert.equal(back.status, 422, back.text);
    assert.match(messageOf(back), /--opencode-config/u);
    const again = await send2(h, 'PUT', '/workers/oc', { body: { type: 'opencode', opencodeConfig: file } });
    assert.equal(workerNamed(again, 'oc')?.['type'], 'opencode');
  });

  it('refuses a bad type or path before the CLI runs, and shows the CLI refusal for a file on a Pi worker', async () => {
    const before = h.stub.calls().length;
    for (const body of [{ type: 'claude' }, { type: 4 }, { opencodeConfig: 'relative.json' }, { opencodeConfig: '' }, { opencodeConfig: '/a\u0001b' }]) {
      const refused = await send2(h, 'PUT', '/workers/coder', { body });
      assert.equal(refused.status, 400, JSON.stringify(body));
      assert.equal(errorCode(refused), 'INVALID_BODY');
    }
    assert.equal(h.stub.calls().slice(before).filter((args) => args.includes('set')).length, 0, 'no worker set ran');
    const piWithFile = await send2(h, 'PUT', '/workers/coder', { body: { opencodeConfig: join(files, 'opencode.json') } });
    assert.equal(piWithFile.status, 422, piWithFile.text);
    assert.match(messageOf(piWithFile), /only valid for an OpenCode worker/u);
  });
});
