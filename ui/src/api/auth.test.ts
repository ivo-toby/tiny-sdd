import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createAuthService } from '../auth/service.js';
import { createSessionStore } from '../auth/sessions.js';
import { TEST_ACCESS_KEY } from '../testing.js';
import { bearer, errorCode, json, login, postLogin, sameOrigin, send, startHarness, type Harness } from './harness.js';

const HOUR_MS = 3_600_000;

describe('access to the API', () => {
  let h: Harness;
  before(async () => {
    h = await startHarness();
  });
  after(async () => {
    await h.close();
  });

  it('refuses a request without a key, with a wrong cookie, and with a wrong bearer token', async () => {
    const none = await send(h, { path: '/api/projects' });
    assert.equal(none.status, 401);
    assert.equal(errorCode(none), 'UNAUTHENTICATED');
    assert.equal((await send(h, { path: '/api/projects', headers: { cookie: 'tsui_session=nonsense' } })).status, 401);
    const wrong = await send(h, { path: '/api/projects', headers: bearer('b'.repeat(64)) });
    assert.equal(wrong.status, 401);
    assert.equal(errorCode(wrong), 'UNAUTHENTICATED');
  });

  it('accepts the key as a bearer token', async () => {
    const reply = await send(h, { path: '/api/projects', headers: bearer() });
    assert.equal(reply.status, 200);
    assert.equal(reply.headers['cache-control'], 'no-store');
  });

  it('logs in with the key, sets a hardened cookie, and the cookie opens the API', async () => {
    const reply = await postLogin(h, h.key);
    assert.equal(reply.status, 200);
    assert.deepEqual(json(reply), { ok: true, data: { authenticated: true } });
    const setCookie = [reply.headers['set-cookie']].flat()[0] ?? '';
    assert.match(setCookie, /^tsui_session=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/$/);
    const cookie = setCookie.split(';')[0] ?? '';
    assert.equal((await send(h, { path: '/api/projects', headers: { cookie } })).status, 200);
    const session = JSON.stringify(json(await send(h, { path: '/api/session', headers: { cookie } })));
    assert.match(session, /"authenticated":true/u);
    // The page compares this with what it first saw, to notice a daemon that was started again.
    assert.match(session, /"startedAt":"\d{4}-\d{2}-\d{2}T/u);
  });

  it('answers a wrong key with 401 and no cookie; the session endpoint reports anonymous callers', async () => {
    const reply = await postLogin(h, 'c'.repeat(64));
    assert.equal(reply.status, 401);
    assert.equal(errorCode(reply), 'INVALID_KEY');
    assert.equal(reply.headers['set-cookie'], undefined);
    assert.match(JSON.stringify(json(await send(h, { path: '/api/session' }))), /"authenticated":false/u);
  });

  it('logout ends the session and clears the cookie', async () => {
    const cookie = await login(h);
    const out = await send(h, { method: 'POST', path: '/api/logout', headers: { ...sameOrigin(h), cookie } });
    assert.equal(out.status, 200);
    assert.match([out.headers['set-cookie']].flat()[0] ?? '', /^tsui_session=; Max-Age=0;/);
    assert.equal((await send(h, { path: '/api/projects', headers: { cookie } })).status, 401);
  });

  it('never puts the key into a response, a header or a log line', async () => {
    const replies = [await postLogin(h, h.key), await postLogin(h, 'd'.repeat(64)), await send(h, { path: '/api/projects', headers: bearer() })];
    for (const reply of replies) {
      assert.equal(`${reply.text}${JSON.stringify(reply.headers)}`.includes(h.key), false);
    }
    assert.equal([...h.announced, ...h.errors].some((line) => line.includes(h.key)), false);
  });
});

describe('rate limiting of failed logins', () => {
  it('blocks the sixth failure with 429 and Retry-After, even for the right key', async () => {
    const h = await startHarness();
    try {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        assert.equal((await postLogin(h, 'e'.repeat(64))).status, 401);
      }
      const blocked = await postLogin(h, h.key);
      assert.equal(blocked.status, 429);
      assert.match(blocked.headers['retry-after'] ?? '', /^\d+$/);
      assert.equal(errorCode(blocked), 'RATE_LIMITED');
      assert.equal((await send(h, { path: '/api/projects', headers: bearer() })).status, 429);
    } finally {
      await h.close();
    }
  });

  it('does not count successful logins', async () => {
    const h = await startHarness();
    try {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        assert.equal((await postLogin(h, h.key)).status, 200);
      }
      assert.equal((await postLogin(h, 'f'.repeat(64))).status, 401);
    } finally {
      await h.close();
    }
  });
});

describe('session lifetime', () => {
  it('expires after 12 hours idle, slides on use, and ends after 7 days at most', async () => {
    let now = 1_000_000;
    const auth = createAuthService({ accessKey: TEST_ACCESS_KEY, trustProxy: false, sessions: createSessionStore({ now: () => now }) });
    const h = await startHarness({ server: { auth } });
    try {
      const idle = await login(h);
      now += 13 * HOUR_MS;
      assert.equal((await send(h, { path: '/api/projects', headers: { cookie: idle } })).status, 401);

      const sliding = await login(h);
      for (let step = 0; step < 15; step += 1) {
        now += 11 * HOUR_MS;
        assert.equal((await send(h, { path: '/api/projects', headers: { cookie: sliding } })).status, 200, `step ${String(step)}`);
      }
      now += 11 * HOUR_MS;
      assert.equal((await send(h, { path: '/api/projects', headers: { cookie: sliding } })).status, 401);
    } finally {
      await h.close();
    }
  });
});

describe('Secure cookie', () => {
  async function cookieFor(trustProxy: boolean, proto: string): Promise<string> {
    const h = await startHarness({ server: { trustProxy } });
    try {
      const reply = await send(h, { method: 'POST', path: '/api/login', headers: { ...sameOrigin(h), 'x-forwarded-proto': proto }, body: JSON.stringify({ key: h.key }) });
      return [reply.headers['set-cookie']].flat()[0] ?? '';
    } finally {
      await h.close();
    }
  }

  it('is set only with trustProxy and X-Forwarded-Proto https', async () => {
    assert.match(await cookieFor(true, 'https'), /; Secure$/);
    assert.doesNotMatch(await cookieFor(false, 'https'), /Secure/);
    assert.doesNotMatch(await cookieFor(true, 'http'), /Secure/);
  });
});
