import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { piAgentDir, readPiModels, stripJsonComments } from '../projects/pi-models.js';
import { isRecord } from '../result.js';
import { bearer, errorCode, json, sameOrigin, send, startHarness, type Harness } from './harness.js';

const FAKE_KEY = 'sk-fake-0000-never-leave-this-file';
const FAKE_HEADER = 'x-fake-header-value-9999';
const FAKE_URL = 'http://fake-host.invalid:1234/v1';

const MODELS_FILE = `{
  // Pi's own file: comments are allowed
  "providers": {
    "titan": {
      "baseUrl": "${FAKE_URL}",
      "apiKey": "${FAKE_KEY}",
      "headers": { "x-token": "${FAKE_HEADER}" },
      "models": [
        { "id": "qwen3-coder-30b", "name": "Qwen", "apiKey": "${FAKE_KEY}", "cost": { "input": 1 } },
        { "id": "gemma4-26b" },
        { "name": "no id" },
        { "id": "qwen3-coder-30b" }
      ]
    },
    /* block comment with "quotes" */
    "local": { "apiKey": "${FAKE_KEY}", "models": [{ "id": "tiny" }] },
    "empty": {}
  }
}`;

function dirWith(file: string | undefined): string {
  const dir = makeTempDir();
  if (file !== undefined) {
    writeFileSync(join(dir, 'models.json'), file);
  }
  return dir;
}

describe('pi models', () => {
  let h: Harness;
  let broken: Harness;
  before(async () => {
    h = await startHarness({ server: { piAgentDir: dirWith(MODELS_FILE) } });
    broken = await startHarness({ server: { piAgentDir: dirWith(`{ "providers": { "x": { "apiKey": "${FAKE_KEY}" `) } });
  });
  after(async () => {
    await h.close();
    await broken.close();
  });

  it('returns provider names and model ids and nothing else of the file', async () => {
    const reply = await send(h, { path: '/api/setup/pi-models', headers: bearer() });
    assert.equal(reply.status, 200, reply.text);
    const body = json(reply);
    const data = isRecord(body) ? body['data'] : undefined;
    assert.deepEqual(data, {
      providers: [
        { id: 'titan', models: ['qwen3-coder-30b', 'gemma4-26b'] },
        { id: 'local', models: ['tiny'] },
        { id: 'empty', models: [] },
      ],
    });
    for (const secret of [FAKE_KEY, FAKE_HEADER, FAKE_URL, 'apiKey', 'baseUrl', 'headers', 'cost']) {
      assert.ok(!reply.text.includes(secret), `the reply holds ${secret}`);
    }
  });

  it('needs a session and is read-only', async () => {
    assert.equal((await send(h, { path: '/api/setup/pi-models' })).status, 401);
    assert.equal((await send(h, { method: 'POST', path: '/api/setup/pi-models', headers: { ...bearer(), ...sameOrigin(h) }, body: '{}' })).status, 405);
  });

  it('answers a file it cannot parse with one sentence and no part of the file', async () => {
    const reply = await send(broken, { path: '/api/setup/pi-models', headers: bearer() });
    assert.equal(reply.status, 404);
    assert.equal(errorCode(reply), 'PI_MODELS_UNAVAILABLE');
    assert.ok(!reply.text.includes(FAKE_KEY));
    assert.ok(!reply.text.includes('providers'));
  });
});

describe('reading models.json', () => {
  it('reports a missing file, a wrong shape and an oversized file the same way', async () => {
    const missing = await readPiModels(dirWith(undefined));
    const shape = await readPiModels(dirWith('{"providers": []}'));
    const huge = await readPiModels(dirWith(`{"providers":{"a":{"models":[]}},"pad":"${'x'.repeat(5 * 1024 * 1024)}"}`));
    for (const result of [missing, shape, huge]) {
      assert.equal(result.ok, false);
      assert.equal(result.error.code, 'PI_MODELS_UNAVAILABLE');
    }
  });

  it('ignores models without an id, repeated ids and ids that are not text', async () => {
    const result = await readPiModels(dirWith('{"providers":{"p":{"models":[{"id":1},{"id":""},{"id":"a"},{"id":"a"},null,"b"]}}}'));
    assert.ok(result.ok);
    assert.deepEqual(result.value.providers, [{ id: 'p', models: ['a'] }]);
  });

  it('uses PI_CODING_AGENT_DIR, else the default folder', () => {
    assert.equal(piAgentDir({ PI_CODING_AGENT_DIR: '/x/pi' }), '/x/pi');
    assert.match(piAgentDir({}), /\.config\/pi\/agent$/u);
    assert.match(piAgentDir({ PI_CODING_AGENT_DIR: '' }), /\.config\/pi\/agent$/u);
  });

  it('strips comments but not slashes inside strings', () => {
    const text = '{"a": "http://x//y", /* c */ "b": 1 // tail\n}';
    assert.deepEqual(JSON.parse(stripJsonComments(text)), { a: 'http://x//y', b: 1 });
    assert.deepEqual(JSON.parse(stripJsonComments('{"q": "a\\"//b"}')), { q: 'a"//b' });
  });
});
