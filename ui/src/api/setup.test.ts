import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { isRecord } from '../result.js';
import { makeProjectDir } from '../projects/fixtures.js';
import { makeTempDir } from '../testing.js';
import { REAL_CLI } from '../tinysdd/stub-binary.js';
import { bearer, eventually, errorCode, json, sameOrigin, send, startHarness, type Harness, type Reply } from './harness.js';

const ROUTES = ['inspect', 'options', 'create', 'init', 'register'] as const;

function post(h: Harness, route: string, body: object): Promise<Reply> {
  return send(h, { method: 'POST', path: `/api/setup/${route}`, headers: { ...bearer(), ...sameOrigin(h) }, body: JSON.stringify(body) });
}

function dataOf(reply: Reply): Record<string, unknown> {
  const body = json(reply);
  const value = isRecord(body) ? body['data'] : undefined;
  assert.ok(isRecord(value), reply.text);
  return value;
}

async function stateOf(h: Harness, path: string): Promise<unknown> {
  const reply = await post(h, 'inspect', { path });
  assert.equal(reply.status, 200, reply.text);
  return dataOf(reply)['state'];
}

describe('setup endpoints', () => {
  let h: Harness;
  let area: string;

  before(async () => {
    h = await startHarness({ projects: [{ name: 'alpha' }, { name: 'bare', initialised: false }] });
    area = join(h.root, 'area');
    mkdirSync(area);
    h.stub.set({ passthrough: { init: REAL_CLI } });
  });
  after(async () => {
    await h.close();
  });

  it('needs a session, the same Origin, JSON and a small body on every route', async () => {
    for (const route of ROUTES) {
      const path = `/api/setup/${route}`;
      const body = JSON.stringify({ path: area });
      const headers = { ...bearer(), ...sameOrigin(h) };
      assert.equal((await send(h, { method: 'POST', path, headers: sameOrigin(h), body })).status, 401, `${route} without a session`);
      assert.equal((await send(h, { method: 'POST', path, headers: { ...bearer(), 'content-type': 'application/json' }, body })).status, 403, `${route} without Origin`);
      assert.equal((await send(h, { method: 'POST', path, headers: { ...bearer(), origin: 'http://evil.example', 'content-type': 'application/json' }, body })).status, 403, `${route} with a foreign Origin`);
      assert.equal((await send(h, { method: 'POST', path, headers: { ...bearer(), origin: sameOrigin(h)['origin'] ?? '', 'content-type': 'text/plain' }, body })).status, 415, `${route} as text`);
      assert.equal((await send(h, { method: 'POST', path, headers, body: JSON.stringify({ path: 'x'.repeat(70_000) }) })).status, 413, `${route} too large`);
      assert.equal((await send(h, { path, headers: bearer() })).status, 405, `${route} by GET`);
    }
  });

  it('inspects what a path is and changes nothing', async () => {
    const file = join(area, 'a-file');
    writeFileSync(file, 'x');
    const noGit = makeProjectDir(area, 'no-git', { git: false, initialised: false });
    const bare = makeProjectDir(area, 'git-only', { initialised: false });
    const ready = makeProjectDir(area, 'ready');
    const before = readFileSync(join(h.dataDir, 'projects.json'), 'utf8');
    assert.equal(await stateOf(h, join(area, 'not-yet', 'deeper')), 'missing');
    assert.equal(await stateOf(h, file), 'not_a_directory');
    assert.equal(await stateOf(h, join(file, 'inside')), 'not_a_directory');
    assert.equal(await stateOf(h, noGit), 'no_git');
    assert.equal(await stateOf(h, bare), 'not_initialised');
    assert.equal(await stateOf(h, ready), 'ready');
    assert.equal(await stateOf(h, h.projectPath('alpha')), 'registered');
    assert.equal(existsSync(join(area, 'not-yet')), false);
    assert.equal(readFileSync(join(h.dataDir, 'projects.json'), 'utf8'), before);
    const registered = dataOf(await post(h, 'inspect', { path: h.projectPath('alpha') }));
    assert.equal(registered['projectId'], 'alpha');
  });

  it('keeps the real state of a registered project that needs repair, with its id', async () => {
    const broken = dataOf(await post(h, 'inspect', { path: h.projectPath('bare') }));
    assert.equal(broken['state'], 'not_initialised');
    assert.equal(broken['projectId'], 'bare');
  });

  it('reports a config the CLI refuses with the CLI code, and a path outside the roots as a state', async () => {
    const broken = makeProjectDir(area, 'broken');
    h.stub.set({ mode: 'error', errorCode: 'CONFIG_MALFORMED' });
    const reply = await post(h, 'inspect', { path: broken });
    h.stub.set({ mode: 'replay' });
    const found = dataOf(reply);
    assert.equal(found['state'], 'config_invalid');
    assert.equal(found['code'], 'CONFIG_MALFORMED');
    assert.match(String(found['message']), /check again/);
    const outside = dataOf(await post(h, 'inspect', { path: '/etc' }));
    assert.equal(outside['state'], 'outside_roots');
    assert.match(String(outside['message']), /projectRoots/);
  });

  it('refuses a path that climbs out of the roots or goes through a link out, before any file system change', async () => {
    const elsewhere = makeTempDir();
    const outside = join(elsewhere, 'victim');
    symlinkSync(elsewhere, join(area, 'link-out'));
    for (const path of [join(area, '..', '..', 'escaped'), outside, join(area, 'link-out', 'new-dir')]) {
      for (const route of ['create', 'init', 'register', 'options']) {
        const body = route === 'create' ? { path, createDirectory: true, gitInit: true } : { path };
        const reply = await post(h, route, body);
        assert.equal(reply.status, 403, `${route} ${path}: ${reply.text}`);
        assert.equal(errorCode(reply), 'PATH_OUTSIDE_ROOTS');
      }
    }
    assert.equal(existsSync(join(elsewhere, 'new-dir')), false);
    assert.equal(existsSync(join(h.root, '..', 'escaped')), false);
  });

  it('creates nothing unless the request says so, then makes the folder and the repository', async () => {
    const target = join(area, 'brand', 'new');
    const none = await post(h, 'create', { path: target });
    assert.equal(none.status, 400);
    assert.equal(errorCode(none), 'INVALID_BODY');
    assert.equal(existsSync(target), false);
    const withoutDirectory = await post(h, 'create', { path: target, gitInit: true });
    assert.equal(errorCode(withoutDirectory), 'PROJECT_PATH_MISSING');
    assert.equal(existsSync(target), false);
    const made = await post(h, 'create', { path: target, createDirectory: true, gitInit: true });
    assert.equal(made.status, 200, made.text);
    assert.equal(dataOf(made)['state'], 'not_initialised');
    assert.ok(existsSync(join(target, '.git')));
    assert.equal(existsSync(join(target, '.tinysdd')), false, 'the daemon itself writes nothing in .tinysdd');
    assert.equal((await post(h, 'create', { path: target, createDirectory: true, gitInit: true })).status, 200, 'repeating it is harmless');
  });

  it('turns a folder that is not a work tree into one with gitInit alone', async () => {
    const folder = makeProjectDir(area, 'plain', { git: false, initialised: false });
    const reply = await post(h, 'create', { path: folder, gitInit: true });
    assert.equal(dataOf(reply)['state'], 'not_initialised');
    assert.equal((await post(h, 'create', { path: join(area, 'a-file'), gitInit: true })).status, 409);
  });

  it('serves the options the CLI reports and refuses a folder that does not exist', async () => {
    const reply = await post(h, 'options', { path: area });
    const profiles = dataOf(reply)['profiles'];
    assert.ok(Array.isArray(profiles));
    assert.equal(profiles.length, 3);
    assert.equal(errorCode(await post(h, 'options', { path: join(area, 'nope') })), 'PROJECT_PATH_MISSING');
  });

  it('initialises a folder through the CLI with the chosen worker and returns the new state', async () => {
    const folder = makeProjectDir(area, 'to-init', { initialised: false });
    const worker = { name: 'coder', provider: 'titan', model: 'titan/llamacpp/flint-ud-q3-256k', profile: 'titan-flint-ud-q3-256k-v1' };
    const reply = await post(h, 'init', { path: folder, worker });
    assert.equal(reply.status, 200, reply.text);
    const done = dataOf(reply);
    assert.equal(done['configCreated'], true);
    assert.equal(done['profile'], 'titan-flint-ud-q3-256k-v1');
    assert.ok(isRecord(done['inspection']) && done['inspection']['state'] === 'ready');
    const config: unknown = JSON.parse(readFileSync(join(folder, '.tinysdd', 'config.json'), 'utf8'));
    assert.ok(isRecord(config) && config['defaultWorker'] === 'coder');
    const call = h.stub.calls().filter((args) => args.includes('init')).at(-1);
    assert.deepEqual(call?.slice(3), ['init', '--worker', 'coder', '--provider', 'titan', '--model', worker.model, '--profile', worker.profile]);
  });

  it('refuses init for a folder that is already initialised instead of ignoring the choice', async () => {
    const reply = await post(h, 'init', { path: makeProjectDir(area, 'was-ready') });
    assert.equal(reply.status, 409);
    assert.equal(errorCode(reply), 'PROJECT_ALREADY_INITIALISED');
  });

  it('returns the CLI code and message when init fails', async () => {
    const folder = makeProjectDir(area, 'cli-fails', { initialised: false });
    h.stub.set({ mode: 'error', errorCode: 'PROFILE_MATCH_AMBIGUOUS' });
    const reply = await post(h, 'init', { path: folder, worker: { name: 'w', provider: 'p', model: 'm' } });
    h.stub.set({ mode: 'replay' });
    assert.equal(reply.status, 422);
    const body = json(reply);
    const error = isRecord(body) ? body['error'] : undefined;
    assert.ok(isRecord(error) && isRecord(error['cli']));
    assert.equal(error['cli']['code'], 'PROFILE_MATCH_AMBIGUOUS');
    assert.equal(error['cli']['message'], 'stub says PROFILE_MATCH_AMBIGUOUS');
  });

  it('rejects a malformed worker before the CLI runs', async () => {
    const folder = makeProjectDir(area, 'bad-worker', { initialised: false });
    const calls = h.stub.calls().length;
    for (const worker of [{ name: '--profile', provider: 'p', model: 'm' }, { name: 'w', provider: 'p' }, 'coder', { name: 'w', provider: 'p', model: 'm', profile: '-x' }]) {
      assert.equal(errorCode(await post(h, 'init', { path: folder, worker })), 'INVALID_BODY');
    }
    for (const body of [{}, { path: folder, projectId: 'alpha' }]) {
      assert.equal(errorCode(await post(h, 'init', body)), 'INVALID_BODY');
    }
    assert.equal(h.stub.calls().length, calls);
  });

  it('repairs a registered project that is not initialised, by its id', async () => {
    assert.equal(h.hub.get('bare')?.available, false);
    const reply = await post(h, 'init', { projectId: 'bare' });
    assert.equal(reply.status, 200, reply.text);
    await eventually(() => h.hub.get('bare')?.available === true);
    assert.equal(errorCode(await post(h, 'init', { projectId: 'nobody' })), 'PROJECT_NOT_FOUND');
  });

  it('registers a ready project and the daemon follows it at once', async () => {
    const folder = makeProjectDir(area, 'to-register');
    const reply = await post(h, 'register', { path: folder, name: 'Fresh app' });
    assert.equal(reply.status, 200, reply.text);
    const project = dataOf(reply)['project'];
    assert.ok(isRecord(project));
    assert.equal(project['id'], 'fresh-app');
    assert.equal(h.hub.get('fresh-app')?.available, true);
    assert.equal(errorCode(await post(h, 'register', { path: folder })), 'PROJECT_ALREADY_REGISTERED');
    assert.equal(await stateOf(h, folder), 'registered');
  });

  it('refuses to register what is not ready, with the reason', async () => {
    const reply = await post(h, 'register', { path: makeProjectDir(area, 'not-ready', { initialised: false }) });
    assert.equal(reply.status, 409);
    assert.equal(errorCode(reply), 'PROJECT_NOT_INITIALISED');
  });
});
