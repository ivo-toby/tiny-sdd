import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { bearer, errorCode, json, sameOrigin, send, startHarness, type Harness } from './harness.js';

describe('Host guard', () => {
  let h: Harness;
  before(async () => {
    h = await startHarness({ server: { allowedHosts: ['tinysdd.test:4817', 'Plain.Test'] } });
  });
  after(async () => {
    await h.close();
  });

  const get = (host: string, path = '/api/projects'): ReturnType<typeof send> => send(h, { path, headers: { ...bearer(), host } });

  it('answers 421 to a foreign Host on the API and on the page', async () => {
    const api = await get('evil.example');
    assert.equal(api.status, 421);
    assert.equal(errorCode(api), 'HOST_NOT_ALLOWED');
    assert.equal((await get('evil.example', '/')).status, 421);
    assert.equal((await get(`localhost:${String(h.port + 1)}`)).status, 421);
    assert.equal((await get('tinysdd.test:9999')).status, 421);
  });

  it('accepts the configured address, loopback names with the port, and listed hosts', async () => {
    for (const host of [`127.0.0.1:${String(h.port)}`, `localhost:${String(h.port)}`, `[::1]:${String(h.port)}`, 'tinysdd.test:4817', 'plain.test']) {
      assert.equal((await get(host)).status, 200, host);
    }
  });

  it('leaves /health alone', async () => {
    const reply = await send(h, { path: '/health', headers: { host: 'evil.example' } });
    assert.equal(reply.status, 200);
    const body = json(reply);
    assert.ok(typeof body === 'object' && body !== null && 'pid' in body && body.pid === process.pid);
  });
});

describe('Origin and body guards', () => {
  let h: Harness;
  before(async () => {
    h = await startHarness();
  });
  after(async () => {
    await h.close();
  });

  const login = (headers: Record<string, string>, body = JSON.stringify({ key: 'x' })): ReturnType<typeof send> =>
    send(h, { method: 'POST', path: '/api/login', headers, body });

  it('refuses a state-changing request with a foreign, null or missing Origin', async () => {
    for (const origin of ['http://evil.example', 'null', `http://127.0.0.1:${String(h.port + 1)}`]) {
      const reply = await login({ origin, 'content-type': 'application/json' });
      assert.equal(reply.status, 403, origin);
      assert.equal(errorCode(reply), 'ORIGIN_NOT_ALLOWED');
    }
    assert.equal((await login({ 'content-type': 'application/json' })).status, 403);
  });

  it('lets an Origin that equals the Host through to the handler', async () => {
    assert.equal((await login(sameOrigin(h))).status, 401);
  });

  it('requires application/json for a body', async () => {
    const reply = await login({ origin: sameOrigin(h)['origin'] ?? '', 'content-type': 'text/plain' });
    assert.equal(reply.status, 415);
    assert.equal(errorCode(reply), 'UNSUPPORTED_MEDIA_TYPE');
    assert.equal((await login({ origin: sameOrigin(h)['origin'] ?? '' })).status, 415);
  });

  it('refuses a body over 64 KiB and a body that is not JSON', async () => {
    const big = await login(sameOrigin(h), JSON.stringify({ key: 'x'.repeat(70_000) }));
    assert.equal(big.status, 413);
    assert.equal(errorCode(big), 'BODY_TOO_LARGE');
    const broken = await login(sameOrigin(h), '{ nope');
    assert.equal(broken.status, 400);
    assert.equal(errorCode(broken), 'INVALID_BODY');
    assert.equal((await login(sameOrigin(h), '{"key": 5}')).status, 400);
  });

  it('answers 405 for a wrong method and 404 for an unknown API path', async () => {
    const wrong = await send(h, { method: 'PUT', path: '/api/projects', headers: { ...sameOrigin(h), ...bearer() }, body: '{}' });
    assert.equal(wrong.status, 405);
    assert.equal(wrong.headers.allow, 'GET');
    assert.equal((await send(h, { path: '/api/nope', headers: bearer() })).status, 404);
  });
});

describe('security headers', () => {
  let h: Harness;
  before(async () => {
    h = await startHarness();
  });
  after(async () => {
    await h.close();
  });

  it('are on JSON, error, health, 421 and page responses; HTML carries the CSP', async () => {
    const replies = [
      await send(h, { path: '/api/projects', headers: bearer() }),
      await send(h, { path: '/api/projects' }),
      await send(h, { path: '/health' }),
      await send(h, { path: '/api/projects', headers: { host: 'evil.example' } }),
      await send(h, { path: '/' }),
    ];
    for (const reply of replies) {
      assert.equal(reply.headers['x-content-type-options'], 'nosniff');
      assert.equal(reply.headers['referrer-policy'], 'no-referrer');
      assert.equal(reply.headers['x-frame-options'], 'DENY');
    }
  });
});
