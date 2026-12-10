import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { isRecord } from '../result.js';
import { makeTempDir } from '../testing.js';
import { REAL_CLI } from '../tinysdd/stub-binary.js';
import { bearer, errorCode, eventually, json, sameOrigin, send, startHarness, type Harness, type Reply } from './harness.js';

const BASE = '/api/projects/alpha';
const LAUNCH = 'launch-00000000-0000-4000-8000-000000000001';
const PASSTHROUGH = Object.fromEntries(['config show', 'models', 'worker', 'worker set', 'worker set --help', 'worker remove', 'worker default'].map((key) => [key, REAL_CLI]));

function profile(id: string, route: string, status: string): { id: string } & Record<string, unknown> {
  return { schemaVersion: 1, id, status, model: { route, contextWindow: 64000, parallel: 2 }, runtime: { thinking: 'medium', reasoning: true }, limits: { timeoutMs: 600000 }, responseBudget: { maxTokens: 16384 }, instructions: '', benchmarks: [] };
}

function cli(h: Harness, ...args: string[]): void {
  execFileSync(process.execPath, [REAL_CLI, '--json', '--project', h.projectPath('alpha'), ...args], { stdio: 'ignore' });
}

interface CallOptions {
  readonly body?: unknown;
  readonly headers?: Record<string, string>;
}

function call(h: Harness, method: string, path: string, options: CallOptions = {}): Promise<Reply> {
  const { body, headers = { ...bearer(), ...sameOrigin(h) } } = options;
  return send(h, { method, path: `${BASE}${path}`, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

function dataOf(reply: Reply): Record<string, unknown> {
  const body = json(reply);
  const value = isRecord(body) ? body['data'] : undefined;
  assert.ok(isRecord(value), reply.text);
  return value;
}

function cliCode(reply: Reply): unknown {
  const body = json(reply);
  const error = isRecord(body) ? body['error'] : undefined;
  const inner = isRecord(error) ? error['cli'] : undefined;
  return isRecord(inner) ? inner['code'] : undefined;
}

function configOnDisk(h: Harness): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(join(h.projectPath('alpha'), '.tinysdd', 'config.json'), 'utf8'));
  assert.ok(isRecord(parsed));
  return parsed;
}

function workersOf(reply: Reply): Record<string, unknown>[] {
  const top = dataOf(reply)['workers'];
  const list = isRecord(top) ? top['workers'] : top;
  assert.ok(Array.isArray(list));
  return list.filter(isRecord);
}

describe('worker routes with the real CLI', () => {
  let h: Harness;
  const saved: Record<string, string | undefined> = {};

  before(async () => {
    const registry = makeTempDir();
    const bundled = join(registry, 'bundled');
    mkdirSync(bundled, { recursive: true });
    for (const entry of [profile('gemma-v1', 'titan/gemma', 'baseline'), profile('qwen-v1', 'titan/qwen', 'proposed'), profile('twin-a-v1', 'titan/twin', 'baseline'), profile('twin-b-v1', 'titan/twin', 'baseline')]) {
      writeFileSync(join(bundled, `${entry.id}.json`), JSON.stringify(entry));
    }
    for (const [key, value] of [['TINYSDD_CONFIG_DIR', join(registry, 'config')], ['TINYSDD_BUNDLED_PROFILES_DIR', bundled]] as const) {
      saved[key] = process.env[key];
      process.env[key] = value;
    }
    h = await startHarness({ projects: [{ name: 'alpha', initialised: false }] });
    h.stub.set({ passthrough: PASSTHROUGH });
    cli(h, 'init', '--worker', 'coder', '--provider', 'homelab', '--model', 'titan/gemma');
    cli(h, 'worker', 'set', '--worker', 'second', '--provider', 'homelab', '--model', 'titan/qwen');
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

  it('needs a session, and every change needs the same Origin, JSON and a small body', async () => {
    const changes: [string, string, unknown][] = [['PUT', '/workers/coder', { model: 'x' }], ['POST', '/workers/second/remove', {}], ['POST', '/default-worker', { worker: 'second' }]];
    for (const [method, path, body] of changes) {
      assert.equal((await call(h, method, path, { body, headers: sameOrigin(h) })).status, 401, `${path} without a session`);
      assert.equal((await call(h, method, path, { body, headers: { ...bearer(), 'content-type': 'application/json' } })).status, 403, `${path} without Origin`);
      assert.equal((await call(h, method, path, { body, headers: { ...bearer(), origin: 'http://evil.example', 'content-type': 'application/json' } })).status, 403, `${path} with a foreign Origin`);
      assert.equal((await call(h, method, path, { body, headers: { ...bearer(), origin: sameOrigin(h)['origin'] ?? '', 'content-type': 'text/plain' } })).status, 415, `${path} as text`);
    }
    assert.equal((await send(h, { path: `${BASE}/workers` })).status, 401);
    assert.equal((await call(h, 'POST', '/workers/coder', { body: {} })).status, 405);
    assert.equal((await call(h, 'GET', '/default-worker', { headers: bearer() })).status, 405);
    assert.equal(configOnDisk(h)['defaultWorker'], 'coder', 'nothing changed');
  });

  it('lists the workers with their profile state, the default, and the CLI support', async () => {
    const reply = await call(h, 'GET', '/workers', { headers: bearer() });
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(dataOf(reply)['support'], { ok: true, message: null, missing: [], limits: true, limitsMessage: null });
    assert.equal(dataOf(reply)['defaultWorker'], 'coder');
    const coder = workersOf(reply).find((worker) => worker['name'] === 'coder');
    const second = workersOf(reply).find((worker) => worker['name'] === 'second');
    assert.deepEqual(coder?.['profile'], { id: 'gemma-v1', status: 'baseline', state: 'measured' });
    assert.deepEqual(second?.['profile'], { id: 'qwen-v1', status: 'proposed', state: 'proposed' });
    assert.equal(coder['isDefault'], true);
    assert.equal(second['source'], 'config.json');
  });

  it('shows what worker set would find for a model: one profile, several, or none', async () => {
    const one = dataOf(await call(h, 'GET', '/workers/profiles?model=titan%2Fgemma', { headers: bearer() }));
    assert.deepEqual(one['candidates'], [{ id: 'gemma-v1', status: 'baseline', state: 'measured', pass1: null }]);
    const several = dataOf(await call(h, 'GET', '/workers/profiles?model=titan%2Ftwin', { headers: bearer() }));
    assert.equal(Array.isArray(several['candidates']) ? several['candidates'].length : 0, 2);
    assert.deepEqual(dataOf(await call(h, 'GET', '/workers/profiles?model=titan%2Fnone', { headers: bearer() }))['candidates'], []);
    assert.equal(errorCode(await call(h, 'GET', '/workers/profiles', { headers: bearer() })), 'INVALID_QUERY');
    assert.equal(errorCode(await call(h, 'GET', '/workers/profiles?model=--x', { headers: bearer() })), 'INVALID_QUERY');
  });

  it('refuses a body the daemon can see is wrong, before the CLI runs', async () => {
    const before = h.stub.calls().length;
    for (const body of [{}, { nope: 1 }, { model: '' }, { model: 'a b' }, { model: '-x' }, { model: 4 }, [], 'text']) {
      const reply = await call(h, 'PUT', '/workers/coder', { body });
      assert.equal(reply.status, 400, JSON.stringify(body));
      assert.equal(errorCode(reply), 'INVALID_BODY');
    }
    assert.equal(errorCode(await call(h, 'PUT', '/workers/Bad%20Name', { body: { model: 'x' } })), 'INVALID_BODY');
    assert.equal(errorCode(await call(h, 'POST', '/default-worker', { body: { worker: '../x' } })), 'INVALID_BODY');
    assert.equal(h.stub.calls().slice(before).filter((args) => args.includes('set')).length, 0, 'no worker set ran');
  });

  it('changes the model through worker set and answers with the change and the workers', async () => {
    const reply = await call(h, 'PUT', '/workers/coder', { body: { model: 'titan/qwen' } });
    assert.equal(reply.status, 200, reply.text);
    const data = dataOf(reply);
    const change = data['change'];
    assert.ok(isRecord(change));
    assert.equal(change['changed'], true);
    assert.deepEqual(change['profile'], { selectedBy: 'route', id: 'qwen-v1', status: 'proposed', state: 'proposed', previous: 'gemma-v1' });
    const coder = workersOf(reply).find((worker) => worker['name'] === 'coder');
    assert.equal(coder?.['model'], 'titan/qwen');
    const workers = configOnDisk(h)['workers'];
    assert.ok(isRecord(workers) && isRecord(workers['coder']));
    assert.equal(workers['coder']['model'], 'titan/qwen');
  });

  it('shows the CLI refusal as printed: several profiles, a foreign profile, no new fields', async () => {
    const ambiguous = await call(h, 'PUT', '/workers/coder', { body: { model: 'titan/twin' } });
    assert.equal(ambiguous.status, 422);
    assert.equal(cliCode(ambiguous), 'PROFILE_MATCH_AMBIGUOUS');
    assert.match(reply(ambiguous), /twin-a-v1, twin-b-v1/u);
    const picked = await call(h, 'PUT', '/workers/coder', { body: { model: 'titan/twin', profile: 'twin-b-v1' } });
    assert.equal(picked.status, 200, picked.text);
    const foreign = await call(h, 'PUT', '/workers/coder', { body: { profile: 'gemma-v1' } });
    assert.equal(cliCode(foreign), 'PROFILE_ROUTE_MISMATCH');
    assert.equal(cliCode(await call(h, 'PUT', '/workers/ghost', { body: { model: 'x' } })), 'INVALID_ARGUMENT');
  });

  it('sets and removes the run limits through worker set, in milliseconds, and reports where each comes from', async () => {
    const limitsOf = (reply: Reply, name: string): unknown => workersOf(reply).find((worker) => worker['name'] === name)?.['limits'];
    const before = limitsOf(await call(h, 'GET', '/workers', { headers: bearer() }), 'second');
    assert.deepEqual(before, { timeoutMs: { value: 600000, source: 'profile' }, maxToolCalls: { value: 100, source: 'default' } });
    const set = await call(h, 'PUT', '/workers/second', { body: { timeoutMs: 1_800_000, maxToolCalls: 250 } });
    assert.equal(set.status, 200, set.text);
    assert.deepEqual(limitsOf(set, 'second'), { timeoutMs: { value: 1_800_000, source: 'worker' }, maxToolCalls: { value: 250, source: 'worker' } });
    const workers = configOnDisk(h)['workers'];
    assert.ok(isRecord(workers) && isRecord(workers['second']));
    assert.deepEqual(workers['second']['limits'], { timeoutMs: 1_800_000, maxToolCalls: 250 });
    const cleared = await call(h, 'PUT', '/workers/second', { body: { timeoutMs: null, maxToolCalls: null } });
    assert.equal(cleared.status, 200, cleared.text);
    assert.deepEqual(limitsOf(cleared, 'second'), before);
    const after = configOnDisk(h)['workers'];
    assert.ok(isRecord(after) && isRecord(after['second']));
    assert.equal(Object.hasOwn(after['second'], 'limits'), false);
  });

  it('refuses a limit the daemon can see is wrong, and shows the CLI refusal for one it cannot', async () => {
    for (const body of [{ timeoutMs: 0 }, { timeoutMs: 1.5 }, { maxToolCalls: '10' }, { maxToolCalls: -1 }]) {
      const refused = await call(h, 'PUT', '/workers/second', { body });
      assert.equal(errorCode(refused), 'INVALID_BODY', JSON.stringify(body));
    }
    const tooLong = await call(h, 'PUT', '/workers/second', { body: { timeoutMs: 3_600_001 } });
    assert.equal(tooLong.status, 422);
    assert.equal(cliCode(tooLong), 'INVALID_ARGUMENT');
    assert.match(reply(tooLong), /--timeout-ms must be a whole number from 1 to 3600000/u);
  });

  it('refuses a change and a removal while a launch of that worker runs, and says so in the list', async () => {
    const directory = join(h.projectPath('alpha'), '.tinysdd', 'launches', LAUNCH);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'request.json'), JSON.stringify({ schemaVersion: 1, id: LAUNCH, taskId: 'one', worker: 'second', requestedAt: new Date().toISOString(), status: 'running', pid: process.pid }));
    await eventually(async () => workersOf(await call(h, 'GET', '/workers', { headers: bearer() })).some((worker) => Array.isArray(worker['launches']) && worker['launches'].length > 0));
    const listed = workersOf(await call(h, 'GET', '/workers', { headers: bearer() })).find((worker) => worker['name'] === 'second');
    assert.deepEqual(listed?.['launches'], [{ id: LAUNCH, task: 'one' }]);
    const change = await call(h, 'PUT', '/workers/second', { body: { model: 'titan/gemma' } });
    assert.equal(cliCode(change), 'WORKER_LAUNCH_RUNNING');
    assert.match(reply(change), new RegExp(LAUNCH, 'u'));
    assert.equal(cliCode(await call(h, 'POST', '/workers/second/remove', { body: {} })), 'WORKER_LAUNCH_RUNNING');
    writeFileSync(join(directory, 'result.json'), JSON.stringify({ outcome: 'completed' }));
    assert.equal((await call(h, 'PUT', '/workers/second', { body: { model: 'titan/gemma' } })).status, 200);
  });

  it('chooses the default and removes a worker, with the CLI refusing the default first', async () => {
    assert.equal(cliCode(await call(h, 'POST', '/workers/coder/remove', { body: {} })), 'WORKER_IS_DEFAULT');
    const chosen = await call(h, 'POST', '/default-worker', { body: { worker: 'second' } });
    assert.equal(chosen.status, 200, chosen.text);
    assert.equal(dataOf(chosen)['worker'], 'second');
    assert.equal(configOnDisk(h)['defaultWorker'], 'second');
    assert.equal(cliCode(await call(h, 'POST', '/default-worker', { body: { worker: 'ghost' } })), 'WORKER_NOT_FOUND');
    const removed = await call(h, 'POST', '/workers/coder/remove', { body: {} });
    assert.equal(removed.status, 200, removed.text);
    assert.deepEqual(workersOf(removed).map((worker) => worker['name']), ['second']);
    assert.equal(cliCode(await call(h, 'POST', '/workers/coder/remove', { body: {} })), 'WORKER_NOT_FOUND');
  });

  it('adds a worker with a new name', async () => {
    const reply = await call(h, 'PUT', '/workers/third', { body: { provider: 'homelab', model: 'titan/none' } });
    assert.equal(reply.status, 200, reply.text);
    const added = workersOf(reply).find((worker) => worker['name'] === 'third');
    assert.equal(added?.['profile'], null);
    const change = dataOf(reply)['change'];
    assert.ok(isRecord(change));
    assert.equal(change['created'], true);
    assert.equal(isRecord(change['profile']) ? change['profile']['state'] : '', 'absent');
  });
});

function reply(value: Reply): string {
  const body = json(value);
  const error = isRecord(body) ? body['error'] : undefined;
  return isRecord(error) && typeof error['message'] === 'string' ? error['message'] : '';
}

describe('worker routes with a CLI that has no worker set', () => {
  let h: Harness;

  before(async () => {
    h = await startHarness();
    h.stub.set({ replay: { worker: 'handmade-worker-help-old.json' } });
  });
  after(async () => {
    await h.close();
  });

  it('keeps the workers readable and says what to upgrade', async () => {
    const reply = await call(h, 'GET', '/workers', { headers: bearer() });
    assert.equal(reply.status, 200, reply.text);
    const support = dataOf(reply)['support'];
    assert.ok(isRecord(support));
    assert.equal(support['ok'], false);
    assert.deepEqual(support['missing'], ['set', 'remove', 'default']);
    assert.match(String(support['message']), /has no `worker set, worker remove, worker default`.*upgrade the CLI/u);
    assert.deepEqual(workersOf(reply).map((worker) => worker['name']), ['qwen', 'glm']);
  });

  it('refuses every change with TINYSDD_WORKER_UNSUPPORTED and runs no worker command', async () => {
    for (const [method, path, body] of [['PUT', '/workers/qwen', { model: 'x' }], ['POST', '/workers/glm/remove', {}], ['POST', '/default-worker', { worker: 'glm' }]] as const) {
      const refused = await call(h, method, path, { body });
      assert.equal(refused.status, 409, path);
      assert.equal(errorCode(refused), 'TINYSDD_WORKER_UNSUPPORTED');
    }
    const asked = h.stub.calls().filter((args) => args.some((word) => ['set', 'remove', 'default'].includes(word)));
    assert.deepEqual(asked, []);
  });
});

describe('worker routes with a CLI whose worker set has no run limit flags', () => {
  let h: Harness;

  before(async () => {
    h = await startHarness();
    h.stub.set({ replay: { 'worker set --help': 'handmade-worker-set-help-old.json' } });
  });
  after(async () => {
    await h.close();
  });

  it('lists the workers with their limits and says the limits cannot be changed', async () => {
    const reply = await call(h, 'GET', '/workers', { headers: bearer() });
    assert.equal(reply.status, 200, reply.text);
    const support = dataOf(reply)['support'];
    assert.ok(isRecord(support));
    assert.equal(support['ok'], true);
    assert.equal(support['limits'], false);
    assert.match(String(support['limitsMessage']), /no --timeout-ms and --max-tool-calls/u);
    const qwen = workersOf(reply).find((worker) => worker['name'] === 'qwen');
    assert.deepEqual(qwen?.['limits'], { timeoutMs: { value: 600000, source: 'default' }, maxToolCalls: { value: null, source: 'default' } });
  });

  it('refuses a limit with TINYSDD_WORKER_UNSUPPORTED and runs no worker set', async () => {
    const refused = await call(h, 'PUT', '/workers/qwen', { body: { timeoutMs: 900_000 } });
    assert.equal(refused.status, 409);
    assert.equal(errorCode(refused), 'TINYSDD_WORKER_UNSUPPORTED');
    assert.deepEqual(h.stub.calls().filter((args) => args.includes('set') && !args.includes('--help')), []);
  });
});
