import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { isRecord } from '../result.js';
import { bearer, errorCode, json, sameOrigin, send, startHarness, type Harness, type Reply } from './harness.js';

const LAUNCH = 'launch-11111111-1111-1111-1111-111111111111';
const RUN = 'worker-2026-12-01T10-00-05-000Z-abcd1234';
const WRITING = new Set(['task approve', 'task apply', 'task verify', 'task review', 'worker start', 'worker stop', 'feature accept']);

interface Case {
  readonly name: string;
  readonly path: string;
  readonly body: object;
  /** The CLI arguments after `--json --project PATH`. */
  readonly args: readonly string[];
}

const CASES: readonly Case[] = [
  { name: 'approve', path: 'tasks/alpha/approve', body: { by: 'ivo', reason: 'brief matches' }, args: ['task', 'approve', '--id=alpha', '--by=ivo', '--reason=brief matches'] },
  { name: 'start', path: 'tasks/alpha/start', body: { worker: 'qwen' }, args: ['worker', 'start', '--task=alpha', '--worker=qwen'] },
  { name: 'stop', path: `launches/${LAUNCH}/stop`, body: {}, args: ['worker', 'stop', `--id=${LAUNCH}`, '--wait-ms=15000'] },
  { name: 'apply', path: 'tasks/alpha/apply', body: { runId: RUN, by: 'ivo' }, args: ['task', 'apply', '--id=alpha', `--run=${RUN}`, '--by=ivo'] },
  { name: 'verify', path: 'tasks/alpha/verify', body: { runId: RUN }, args: ['task', 'verify', '--id=alpha', `--run=${RUN}`] },
  { name: 'review', path: 'tasks/alpha/review', body: { verdict: 'revision', evidence: 'docs/reviews/alpha.md', by: 'ivo' }, args: ['task', 'review', '--id=alpha', '--verdict=revision', '--evidence=docs/reviews/alpha.md', '--by=ivo'] },
  { name: 'accept', path: 'features/feat-one/accept', body: { by: 'ivo', reason: 'all accepted' }, args: ['feature', 'accept', '--feature=feat-one', '--by=ivo', '--reason=all accepted'] },
];

function post(h: Harness, path: string, body: unknown, project = 'alpha'): Promise<Reply> {
  return send(h, { method: 'POST', path: `/api/projects/${project}/${path}`, headers: { ...bearer(), ...sameOrigin(h) }, body: JSON.stringify(body) });
}

function writes(h: Harness): string[][] {
  return h.stub.calls().map((call) => call.slice(3)).filter((call) => WRITING.has(`${call[0] ?? ''} ${call[1] ?? ''}`));
}

function dataOf(reply: Reply): Record<string, unknown> {
  const body = json(reply);
  const value = isRecord(body) ? body['data'] : undefined;
  assert.ok(isRecord(value), reply.text);
  return value;
}

describe('action routes', () => {
  let h: Harness;

  before(async () => {
    h = await startHarness({ projects: [{ name: 'alpha' }, { name: 'bare', initialised: false }] });
  });
  after(async () => {
    await h.close();
  });

  it('needs a session, the same Origin, JSON and a small body, and is POST only', async () => {
    for (const { name, path, body } of CASES) {
      const url = `/api/projects/alpha/${path}`;
      const text = JSON.stringify(body);
      const headers = { ...bearer(), ...sameOrigin(h) };
      assert.equal((await send(h, { method: 'POST', path: url, headers: sameOrigin(h), body: text })).status, 401, `${name} without a session`);
      assert.equal((await send(h, { method: 'POST', path: url, headers: { ...bearer(), 'content-type': 'application/json' }, body: text })).status, 403, `${name} without Origin`);
      assert.equal((await send(h, { method: 'POST', path: url, headers: { ...bearer(), origin: 'http://evil.example', 'content-type': 'application/json' }, body: text })).status, 403, `${name} with a foreign Origin`);
      assert.equal((await send(h, { method: 'POST', path: url, headers: { ...bearer(), origin: sameOrigin(h)['origin'] ?? '', 'content-type': 'text/plain' }, body: text })).status, 415, `${name} as text`);
      assert.equal((await send(h, { method: 'POST', path: url, headers: { ...headers, host: 'evil.example' }, body: text })).status, 421, `${name} with a foreign Host`);
      assert.equal((await send(h, { method: 'POST', path: url, headers, body: JSON.stringify({ by: 'x'.repeat(70_000) }) })).status, 413, `${name} too large`);
      assert.equal((await send(h, { path: url, headers: bearer() })).status, 405, `${name} by GET`);
    }
    assert.deepEqual(writes(h), [], 'a refused request never reached the CLI');
  });

  it('runs the CLI command and answers with what ran', async () => {
    for (const item of CASES) {
      const before = h.stub.calls().length;
      const reply = await post(h, item.path, item.body);
      assert.equal(reply.status, 200, `${item.name}: ${reply.text}`);
      const sent = h.stub.calls().slice(before).find((call) => call[3] === item.args[0] && call[4] === item.args[1]);
      assert.ok(sent, item.name);
      assert.deepEqual(sent.slice(3), [...item.args], item.name);
      assert.deepEqual(sent.slice(0, 3), ['--json', '--project', h.projectPath('alpha')]);
    }
  });

  it('tells the page the launch a start created, with the CLI warnings, and nothing else of the CLI output', async () => {
    const data = dataOf(await post(h, 'tasks/alpha/start', {}));
    assert.deepEqual(data, {
      action: 'start',
      taskId: 'alpha',
      launchId: 'launch-22222222-2222-2222-2222-222222222222',
      warnings: ['run_checks unavailable: no sandbox', 'profile has no benchmark'],
    });
    assert.deepEqual(dataOf(await post(h, 'launches/' + LAUNCH + '/stop', undefined)), { action: 'stop', taskId: null, launchId: LAUNCH, warnings: [] });
  });

  it('answers ok for a verification whose checks failed: the result is in the snapshot, not an error', async () => {
    h.stub.set({ replay: { 'task verify': 'handmade-verify-failed.json' } });
    const reply = await post(h, 'tasks/alpha/verify', { runId: RUN });
    h.stub.set({ replay: { 'task verify': 'handmade-verify-passed.json' } });
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(dataOf(reply), { action: 'verify', taskId: 'alpha', launchId: null, warnings: [] });
  });

  it('passes a CLI refusal through with its own code and message', async () => {
    h.stub.set({ mode: 'error', errorCode: 'APPROVAL_STALE' });
    for (const item of CASES) {
      const reply = await post(h, item.path, item.body);
      assert.equal(reply.status, 422, item.name);
      assert.equal(errorCode(reply), 'TINYSDD_ERROR');
      const body = json(reply);
      const error = isRecord(body) ? body['error'] : undefined;
      assert.ok(isRecord(error));
      assert.deepEqual(error['cli'], { code: 'APPROVAL_STALE', message: 'stub says APPROVAL_STALE' }, 'only code and message travel, never details');
    }
    h.stub.set({ mode: 'replay' });
  });

  it('refuses bad input before it reaches the CLI', async () => {
    const writesBefore = writes(h).length;
    const bad: [string, unknown][] = [
      ['tasks/alpha/approve', {}],
      ['tasks/alpha/approve', { by: 'ivo' }],
      ['tasks/alpha/approve', { reason: 'ok' }],
      ['tasks/alpha/approve', { by: '  ', reason: 'ok' }],
      ['tasks/alpha/approve', { by: 'ivo', reason: 'ok', extra: 1 }],
      ['tasks/alpha/approve', { by: 7, reason: 'ok' }],
      ['tasks/alpha/approve', { by: 'iv\0o', reason: 'ok' }],
      ['tasks/alpha/approve', { by: 'ivo', reason: 'x'.repeat(2001) }],
      ['tasks/alpha/approve', [1]],
      ['tasks/alpha/approve', 'text'],
      ['tasks/--flag/approve', { by: 'ivo', reason: 'ok' }],
      ['tasks/a%20b/approve', { by: 'ivo', reason: 'ok' }],
      ['tasks/alpha/start', { worker: '--evil' }],
      ['tasks/alpha/start', { worker: 5 }],
      ['tasks/alpha/start', { profile: 'x' }],
      ['launches/launch-1/stop', {}],
      [`launches/${LAUNCH}/stop`, { wait: 1 }],
      ['tasks/alpha/apply', { by: 'ivo' }],
      ['tasks/alpha/verify', {}],
      ['tasks/alpha/verify', { runId: '../x' }],
      ['tasks/alpha/verify', { runId: RUN, by: 'ivo' }],
      ['tasks/--flag/verify', { runId: RUN }],
      ['tasks/alpha/apply', { runId: 'not-a-run', by: 'ivo' }],
      ['tasks/alpha/apply', { runId: RUN }],
      ['tasks/alpha/review', { verdict: 'accepted', by: 'ivo' }],
      ['tasks/alpha/review', { verdict: 'maybe', evidence: 'e.md', by: 'ivo' }],
      ['tasks/alpha/review', { verdict: 'accepted', evidence: 'e.md' }],
      ['features/--x/accept', { by: 'ivo', reason: 'ok' }],
      ['features/feat-one/accept', { by: 'ivo' }],
    ];
    for (const [path, body] of bad) {
      const reply = await post(h, path, body);
      assert.deepEqual([reply.status, errorCode(reply)], [400, 'INVALID_BODY'], `${path} ${JSON.stringify(body)}`);
    }
    const none = await send(h, { method: 'POST', path: '/api/projects/alpha/tasks/alpha/approve', headers: { ...bearer(), ...sameOrigin(h) } });
    assert.equal(errorCode(none), 'INVALID_BODY', 'approve needs a body');
    const broken = await send(h, { method: 'POST', path: '/api/projects/alpha/tasks/alpha/approve', headers: { ...bearer(), ...sameOrigin(h) }, body: '{nope' });
    assert.equal(errorCode(broken), 'INVALID_BODY');
    assert.deepEqual(writes(h).slice(writesBefore), [], 'no command was run');
  });

  it('keeps text that looks like a flag as the value of its own flag', async () => {
    const reply = await post(h, 'tasks/alpha/approve', { by: 'ivo', reason: '--by someone else' });
    assert.equal(reply.status, 200);
    const sent = h.stub.calls().filter((call) => call[3] === 'task' && call[4] === 'approve').at(-1);
    assert.deepEqual(sent?.slice(3), ['task', 'approve', '--id=alpha', '--by=ivo', '--reason=--by someone else']);
  });

  it('answers 404 for an unknown project and 409 for an unavailable one', async () => {
    const unknown = await post(h, 'tasks/alpha/approve', { by: 'ivo', reason: 'ok' }, 'nobody');
    assert.deepEqual([unknown.status, errorCode(unknown)], [404, 'PROJECT_NOT_FOUND']);
    const bare = await post(h, 'tasks/alpha/approve', { by: 'ivo', reason: 'ok' }, 'bare');
    assert.deepEqual([bare.status, errorCode(bare)], [409, 'PROJECT_UNAVAILABLE']);
  });

  it('reads the snapshot again after an action, so the page does not wait for the file watcher', async () => {
    const before = h.stub.calls().filter((call) => call[3] === 'next').length;
    await post(h, 'tasks/alpha/approve', { by: 'ivo', reason: 'ok' });
    assert.ok(h.stub.calls().filter((call) => call[3] === 'next').length > before);
  });
});
