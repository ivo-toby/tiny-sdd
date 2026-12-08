import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createFakePi } from '../conversations/fake-pi.js';
import { createFeatureService } from '../features/wiring.js';
import { asks, clean } from '../features/engine-rig.js';
import { isRecord } from '../result.js';
import { REAL_CLI } from '../tinysdd/stub-binary.js';
import { bearer, errorCode, eventually, json, sameOrigin, send, startHarness, type Harness, type Reply } from './harness.js';

const BASE = '/api/projects/alpha/features';
const BRIEF = '# Login\n\nUsers can sign in with a password.\n';

function post(h: Harness, path: string, body?: unknown, headers: Record<string, string> = { ...bearer(), ...sameOrigin(h) }): Promise<Reply> {
  return send(h, { method: 'POST', path: `${BASE}${path}`, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

function get(h: Harness, path = ''): Promise<Reply> {
  return send(h, { path: `${BASE}${path}`, headers: bearer() });
}

function dataOf(reply: Reply): Record<string, unknown> {
  const body = json(reply);
  const value = isRecord(body) ? body['data'] : undefined;
  assert.ok(isRecord(value), reply.text);
  return value;
}

describe('feature routes', () => {
  let h: Harness;

  before(async () => {
    h = await startHarness({
      features: ({ hub, dataDir, root }) => {
        const piBin = createFakePi(root);
        const script = join(root, 'script.json');
        writeFileSync(script, JSON.stringify({ steps: [{ when: ['Write the brief'], answers: [{ write: [{ path: 'changes/login/proposal.md', text: BRIEF }], text: 'Wrote it.' }] }, { when: ['Review the brief'], answers: [{ text: clean() }] }] }));
        return createFeatureService({
          hub,
          dataDir,
          binary: { path: REAL_CLI, version: 'test' },
          config: { controller: () => ({ piBin, provider: 'wp', model: 'wm', skillPath: root, envPassthrough: ['FAKE_PI_SCRIPT'] }), documentReviewer: { provider: 'rp', model: 'rm', piBin, envPassthrough: ['FAKE_PI_SCRIPT'] }, review: {} },
          writerPromptFile: join(root, 'writer.md'),
          reviewerPromptFile: join(root, 'reviewer.md'),
          env: { PATH: process.env['PATH'], HOME: root, FAKE_PI_SCRIPT: script },
          skipSkillCheck: true,
        });
      },
    });
  });

  after(async () => {
    await h.close();
  });

  it('needs a session on every route, and the Host and Origin checks on every POST', async () => {
    assert.equal((await send(h, { path: BASE })).status, 401);
    assert.equal((await send(h, { method: 'POST', path: BASE, headers: { ...sameOrigin(h) }, body: '{}' })).status, 401);
    assert.equal((await post(h, '', { id: 'x', title: 'x' }, { ...bearer() })).status, 403);
    assert.equal((await post(h, '', { id: 'x', title: 'x' }, { ...bearer(), origin: 'http://evil.example' })).status, 403);
    for (const path of ['', '/x', '/x/documents/brief']) {
      assert.equal((await send(h, { path: `${BASE}${path}` })).status, 401, path);
    }
    for (const path of ['/x/documents/brief/start', '/x/documents/brief/rounds', '/x/documents/brief/stop', '/x/documents/brief/approve', '/x/skip-design', '/x/register', '/x/documents/brief/findings/F1', '/x/documents/brief/threads', '/x/documents/brief/threads/t/replies', '/x/documents/brief/threads/t/resolve', '/x/documents/brief/threads/t/proposals/p/take', '/x/documents/brief/threads/t/proposals/p/reject']) {
      assert.equal((await post(h, path, {}, { ...bearer() })).status, 403, path);
      assert.equal((await send(h, { method: 'POST', path: `${BASE}${path}`, headers: { ...sameOrigin(h) }, body: '{}' })).status, 401, path);
    }
  });

  it('validates every body before it reaches the engine', async () => {
    const bad = async (path: string, body: unknown): Promise<void> => {
      const reply = await post(h, path, body);
      assert.equal(reply.status, 400, `${path}: ${reply.text}`);
      assert.equal(errorCode(reply), 'INVALID_BODY');
    };
    await bad('', { id: 'x' });
    await bad('', { id: 'x', title: 'y', extra: 1 });
    await bad('/x/documents/brief/approve', { by: 'ivo' });
    await bad('/x/documents/brief/approve', { by: 'ivo', digest: 'nope' });
    await bad('/x/skip-design', { by: 'ivo' });
    await bad('/x/documents/brief/start', { reopen: 'yes' });
    await bad('/x/documents/brief/start', { surprise: true });
    await bad('/x/documents/brief/findings/F1', { decision: 'maybe' });
    await bad('/x/documents/brief/threads', { file: 'a' });
    await bad('/x/documents/brief/threads/t/replies', {});
    await bad('/x/register', { surprise: 1 });
  });

  it('answers unknown projects, features, documents and ids with their own codes and statuses', async () => {
    const unknownProject = await send(h, { path: '/api/projects/nope/features', headers: bearer() });
    assert.equal(unknownProject.status, 404);
    const unknown = await get(h, '/nothing');
    assert.equal(unknown.status, 404);
    assert.equal(errorCode(unknown), 'FEATURE_NOT_FOUND');
    assert.equal(errorCode(await get(h, '/BAD..ID')), 'FEATURE_INVALID_ID');
    assert.equal(errorCode(await get(h, '/nothing/documents/plan')), 'FEATURE_DOC_UNKNOWN');
  });

  it('creates a feature, runs the writer and the reviewer to a clean brief, approves the shown digest and exposes everything the page needs', async () => {
    const created = await post(h, '', { id: 'login', title: 'Login' });
    assert.equal(created.status, 200, created.text);
    assert.deepEqual(dataOf(created), { id: 'login', title: 'Login', stage: 'idea' });
    assert.equal(errorCode(await post(h, '', { id: 'login', title: 'again' })), 'TINYSDD_ERROR');
    const list = dataOf(await get(h));
    assert.ok(isRecord(list['support']) && list['support']['ok'] === true);
    assert.ok(Array.isArray(list['features']));
    const started = await post(h, '/login/documents/brief/start', { instruction: 'Sign in with a password.' });
    assert.equal(started.status, 200, started.text);
    const view = async (): Promise<Record<string, unknown>> => dataOf(await get(h, '/login/documents/brief'));
    await eventually(async () => {
      const loop = (await view())['loop'];
      return isRecord(loop) && loop['state'] === 'clean';
    });
    const document = await view();
    assert.equal(document['state'], 'draft');
    assert.equal(typeof document['digest'], 'string');
    assert.ok(Array.isArray(document['files']) && document['files'].length === 1);
    const busy = await post(h, '/login/documents/brief/start', {});
    assert.equal(busy.status, 409);
    assert.equal(errorCode(busy), 'FEATURE_WAITING');
    const wrong = await post(h, '/login/documents/brief/approve', { by: 'ivo', digest: 'f'.repeat(64) });
    assert.equal(wrong.status, 422, wrong.text);
    assert.equal(errorCode(wrong), 'TINYSDD_ERROR');
    const approved = await post(h, '/login/documents/brief/approve', { by: 'ivo', digest: document['digest'] });
    assert.equal(approved.status, 200, approved.text);
    assert.equal(dataOf(approved)['action'], 'approve');
    const detail = dataOf(await get(h, '/login'));
    assert.ok(isRecord(detail['summary']) && isRecord(detail['summary']['waits']));
    const snapshot = dataOf(await send(h, { path: '/api/projects/alpha', headers: bearer() }));
    const loop = snapshot['documentLoop'];
    assert.ok(isRecord(loop));
    assert.ok(Array.isArray(loop['features']) && loop['features'].some((item) => isRecord(item) && item['id'] === 'login' && item['title'] === 'Login'));
    assert.deepEqual(loop['interviews'], []);
    const { decisions } = detail;
    assert.ok(isRecord(decisions) && isRecord(decisions['brief']) && isRecord(decisions['brief']['approval']));
    assert.equal(decisions['brief']['approval']['by'], 'ivo');
    assert.equal(typeof decisions['brief']['approval']['at'], 'string');
    assert.equal(detail['interview'], null);
  });
});

describe('interview routes', () => {
  let h: Harness;
  const path = (rest: string): string => `/api/projects/alpha${rest}`;
  const call = (rest: string, body: unknown, headers: Record<string, string> = { ...bearer(), ...sameOrigin(h) }): Promise<Reply> => send(h, { method: 'POST', path: path(rest), headers, body: JSON.stringify(body) });

  before(async () => {
    h = await startHarness({
      features: ({ hub, dataDir, root }) => {
        const piBin = createFakePi(root);
        const script = join(root, 'script.json');
        writeFileSync(script, JSON.stringify({ steps: [{ when: ['Interview turn: question 1 of'], answers: [{ text: asks('Who will use it?', ['Me', 'You']) }] }] }));
        return createFeatureService({
          hub,
          dataDir,
          binary: { path: REAL_CLI, version: 'test' },
          config: { controller: () => ({ piBin, provider: 'wp', model: 'wm', skillPath: root, envPassthrough: ['FAKE_PI_SCRIPT'] }), documentReviewer: { provider: 'rp', model: 'rm', piBin, envPassthrough: ['FAKE_PI_SCRIPT'] }, review: {} },
          writerPromptFile: join(root, 'writer.md'),
          reviewerPromptFile: join(root, 'reviewer.md'),
          interviewPromptFile: join(root, 'interview.md'),
          env: { PATH: process.env['PATH'], HOME: root, FAKE_PI_SCRIPT: script },
          skipSkillCheck: true,
        });
      },
    });
  });

  after(async () => {
    await h.close();
  });

  it('needs a session and the Host and Origin checks on every POST', async () => {
    for (const rest of ['/interviews', '/interviews/i-000000000000/answer', '/interviews/i-000000000000/enough', '/interviews/i-000000000000/retry', '/interviews/i-000000000000/discard', '/features/from-file']) {
      assert.equal((await call(rest, {}, { ...bearer() })).status, 403, rest);
      assert.equal((await call(rest, {}, { ...sameOrigin(h) })).status, 401, rest);
    }
  });

  it('validates the bodies and names unknown interviews', async () => {
    for (const [rest, body] of [['/interviews', {}], ['/interviews', { sentence: 'x', extra: 1 }], ['/interviews/i-000000000000/answer', { question: 1 }], ['/interviews/i-000000000000/answer', { question: 1, text: 'a', option: 'b' }], ['/features/from-file', { title: 'x' }]] as const) {
      const reply = await call(rest, body);
      assert.equal(reply.status, 400, `${rest}: ${reply.text}`);
      assert.equal(errorCode(reply), 'INVALID_BODY');
    }
    const unknown = await call('/interviews/i-000000000000/discard', {});
    assert.equal(unknown.status, 404);
    assert.equal(errorCode(unknown), 'INTERVIEW_NOT_FOUND');
  });

  it('starts an interview, lists it, takes an answer and discards it', async () => {
    const started = await call('/interviews', { sentence: 'Notify me on Telegram' });
    assert.equal(started.status, 200, started.text);
    const id = String(dataOf(started)['id']);
    await eventually(async () => {
      const list = dataOf(await get(h));
      const views = list['interviews'];
      return Array.isArray(views) && isRecord(views[0]) && views[0]['phase'] === 'asking';
    }, 20_000);
    const snapshot = dataOf(await send(h, { path: '/api/projects/alpha', headers: bearer() }));
    const loop = snapshot['documentLoop'];
    assert.ok(isRecord(loop) && Array.isArray(loop['interviews']) && loop['interviews'].length === 1);
    const waiting: unknown = loop['interviews'][0];
    assert.ok(isRecord(waiting) && waiting['id'] === id && waiting['phase'] === 'asking');
    assert.equal((await call(`/interviews/${id}/answer`, { question: 1, option: 7 })).status, 409);
    assert.equal((await call(`/interviews/${id}/answer`, { question: 1, option: 0 })).status, 200);
    assert.equal((await call(`/interviews/${id}/discard`, {})).status, 200);
    const list = dataOf(await get(h));
    assert.deepEqual(list['interviews'], []);
  });
});
