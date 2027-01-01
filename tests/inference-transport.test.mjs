import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer, request as httpRequest } from 'node:http';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { createNodeTransport, inferenceRelayHandler, startInferenceRelay } from '../src/inference-relay.mjs';

const provider = { api: 'openai-completions', baseUrl: 'http://127.0.0.1:9/v1' };
const model = { id: 'synthetic-model' };
const body = Buffer.from(JSON.stringify({ model: model.id, stream: true }));

function listen(handler, host = '127.0.0.1') {
  const seen = [];
  const server = createServer((request, response) => {
    seen.push({ request, headers: request.headers });
    handler(request, response);
  });
  return new Promise((resolve) => server.listen(0, host, () => resolve({ server, seen, port: server.address().port })));
}

// The client side uses node:http, so a stubbed global fetch cannot hide a relay that calls it.
function post(url, headers, payload) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: 'POST', headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

function close(server) {
  server.closeAllConnections?.();
  return new Promise((resolve) => server.close(resolve));
}

// A request double that records its options and answers with a fixed stream; it lets the
// test see exactly what the transport asks of Node without any real time passing.
function fakeClient(chunks = ['data: ok\n\n']) {
  const calls = [];
  const request = (options) => {
    calls.push(options);
    const req = new EventEmitter();
    req.end = () => {
      setImmediate(() => {
        const res = Readable.from(chunks.map((chunk) => Buffer.from(chunk)));
        res.statusCode = 200;
        res.headers = { 'content-type': 'text/event-stream' };
        req.emit('response', res);
      });
    };
    req.setTimeout = () => { throw new Error('the upstream request must not set a timeout'); };
    return req;
  };
  return { request, calls };
}

test('the node transport sets no request timeout and never calls fetch', async () => {
  const client = fakeClient();
  const headers = new Headers({ 'Content-Type': 'application/json', Authorization: 'Bearer synthetic-key' });
  const response = await createNodeTransport({ request: client.request })('http://127.0.0.1:9/v1/chat/completions', { method: 'POST', headers, body, redirect: 'error' });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'data: ok\n\n');
  assert.equal(client.calls.length, 1);
  assert.equal('timeout' in client.calls[0], false);
  assert.equal(client.calls[0].headers['content-length'], String(body.length));
  assert.equal(client.calls[0].headers['accept-encoding'], 'identity');
});

test('the default relay transport streams a silent-looking answer without fetch', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('the relay must not use fetch'); };
  const upstream = await listen((request, response) => {
    let text = '';
    request.on('data', (chunk) => { text += chunk; });
    request.on('end', () => {
      setTimeout(() => {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end(`data: ${text.length}\n\n`);
      }, 50);
    });
  });
  let relay;
  try {
    relay = await startInferenceRelay({ provider: { ...provider, baseUrl: `http://127.0.0.1:${upstream.port}/v1` }, model, env: {}, sourceEnv: {} });
    const response = await post(`${relay.baseUrl}/chat/completions`, { Authorization: `Bearer ${relay.token}`, 'Content-Type': 'application/json' }, body);
    assert.equal(response.status, 200);
    assert.equal(response.text, `data: ${body.length}\n\n`);
  } finally {
    globalThis.fetch = realFetch;
    await relay?.close();
    await close(upstream.server);
  }
});

test('the node transport sends the same headers as fetch did, except that it asks for identity encoding', async () => {
  const upstream = await listen((request, response) => {
    request.resume();
    request.on('end', () => { response.writeHead(200, { 'Content-Type': 'text/event-stream' }); response.end('ok'); });
  });
  const url = `http://127.0.0.1:${upstream.port}/v1/chat/completions`;
  const headers = () => new Headers({ 'Content-Type': 'application/json', Authorization: 'Bearer synthetic-key', 'X-Provider': 'synthetic-provider' });
  try {
    await (await fetch(url, { method: 'POST', headers: headers(), body, redirect: 'error' })).text();
    await (await createNodeTransport()(url, { method: 'POST', headers: headers(), body, redirect: 'error' })).text();
    const [viaFetch, viaNode] = upstream.seen.map((entry) => entry.headers);
    for (const name of ['content-type', 'content-length', 'authorization', 'x-provider', 'host']) {
      assert.equal(viaNode[name], viaFetch[name], name);
    }
    assert.equal(viaNode['accept-encoding'], 'identity');
    assert.notEqual(viaFetch['accept-encoding'], 'identity');
  } finally {
    await close(upstream.server);
  }
});

test('the node transport reaches IPv6 and localhost with the port and path kept', async () => {
  for (const host of ['::1', '127.0.0.1']) {
    const upstream = await listen((request, response) => { request.resume(); request.on('end', () => response.end('ok')); }, host);
    try {
      const hostname = host === '::1' ? '[::1]' : host;
      const response = await createNodeTransport()(`http://${hostname}:${upstream.port}/base/v1/chat/completions`, { method: 'POST', headers: new Headers({ 'Content-Type': 'application/json' }), body, redirect: 'error' });
      assert.equal(await response.text(), 'ok');
      assert.equal(upstream.seen[0].request.url, '/base/v1/chat/completions');
      assert.equal(upstream.seen[0].headers.host, `${hostname}:${upstream.port}`);
    } finally {
      await close(upstream.server);
    }
  }
  const upstream = await listen((request, response) => { request.resume(); request.on('end', () => response.end('ok')); });
  try {
    const response = await createNodeTransport()(`http://localhost:${upstream.port}/v1/chat/completions`, { method: 'POST', headers: new Headers({}), body, redirect: 'error' });
    assert.equal(await response.text(), 'ok');
  } finally {
    await close(upstream.server);
  }
});

test('a redirect is refused and its target is never requested', async () => {
  const target = await listen((request, response) => { request.resume(); request.on('end', () => response.end('leaked')); });
  const upstream = await listen((request, response) => {
    request.resume();
    request.on('end', () => { response.writeHead(302, { Location: `http://127.0.0.1:${target.port}/steal` }); response.end(); });
  });
  let relay;
  try {
    relay = await startInferenceRelay({ provider: { ...provider, baseUrl: `http://127.0.0.1:${upstream.port}/v1` }, model, env: {}, sourceEnv: {} });
    const response = await fetch(`${relay.baseUrl}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${relay.token}` }, body });
    assert.equal(response.status, 502);
    assert.equal(target.seen.length, 0);
  } finally {
    await relay?.close();
    await close(upstream.server);
    await close(target.server);
  }
});

test('a compressed answer is decoded, and an unknown coding is refused, never passed on raw', async () => {
  const gzipped = gzipSync('data: decoded\n\n');
  const upstream = await listen((request, response) => {
    request.resume();
    request.on('end', () => {
      if (request.url.endsWith('/gzip')) {
        response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Content-Encoding': 'gzip' });
        response.end(gzipped);
      } else {
        response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Content-Encoding': 'zstd' });
        response.end('not zstd');
      }
    });
  });
  const url = `http://127.0.0.1:${upstream.port}/v1/chat/completions`;
  try {
    const decoded = await createNodeTransport()(`${url}/gzip`, { method: 'POST', headers: new Headers({}), body, redirect: 'error' });
    assert.equal(await decoded.text(), 'data: decoded\n\n');
    await assert.rejects(createNodeTransport()(url.replace('chat/completions', 'chat/completions/zstd'), { method: 'POST', headers: new Headers({}), body, redirect: 'error' }), /unsupported content-encoding/u);
  } finally {
    await close(upstream.server);
  }
});

test('aborting the relay call destroys the upstream request', async () => {
  let upstreamClosed;
  const closed = new Promise((resolve) => { upstreamClosed = resolve; });
  const upstream = await listen((request, response) => {
    request.resume();
    request.on('end', () => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write('data: start\n\n');
      response.on('close', upstreamClosed);
    });
  });
  const controller = new AbortController();
  const answer = await createNodeTransport()(`http://127.0.0.1:${upstream.port}/v1/chat/completions`, { method: 'POST', headers: new Headers({}), body, redirect: 'error', signal: controller.signal });
  const reader = answer.body.getReader();
  await reader.read();
  controller.abort();
  await assert.rejects(reader.read());
  await closed;
  await close(upstream.server);
});

test('an error status from the upstream reaches the worker and does not crash the host', async () => {
  for (const status of [429, 500]) {
    const upstream = await listen((request, response) => { request.resume(); request.on('end', () => { response.writeHead(status); response.end('slow down'); }); });
    let relay;
    try {
      relay = await startInferenceRelay({ provider: { ...provider, baseUrl: `http://127.0.0.1:${upstream.port}/v1` }, model, env: {}, sourceEnv: {} });
      for (let turn = 0; turn < 2; turn += 1) {
        const response = await post(`${relay.baseUrl}/chat/completions`, { Authorization: `Bearer ${relay.token}` }, body);
        assert.equal(response.status, status);
        assert.doesNotMatch(response.text, /slow down/u);
        await new Promise((resolve) => setImmediate(resolve));
      }
    } finally {
      await relay?.close();
      await close(upstream.server);
    }
  }
});

test('an upstream that switches protocols fails the request instead of hanging it', async () => {
  const upstream = await listen(() => {});
  upstream.server.removeAllListeners('request');
  upstream.server.on('request', (request) => request.socket.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: other\r\n\r\n'));
  try {
    await assert.rejects(createNodeTransport()(`http://127.0.0.1:${upstream.port}/v1/chat/completions`, { method: 'POST', headers: new Headers(), body, redirect: 'error' }));
  } finally {
    await close(upstream.server);
  }
});

test('the node transport names itself as before and takes the host from the URL', async () => {
  const upstream = await listen((request, response) => { request.resume(); request.on('end', () => response.end('ok')); });
  try {
    const response = await createNodeTransport()(`http://127.0.0.1:${upstream.port}/v1/chat/completions`, { method: 'POST', headers: new Headers({ Host: 'other.example' }), body, redirect: 'error' });
    await response.text();
    const { headers } = upstream.seen[0];
    assert.deepEqual([headers.accept, headers['user-agent'], headers.host], ['*/*', 'node', `127.0.0.1:${upstream.port}`]);
  } finally {
    await close(upstream.server);
  }
});
