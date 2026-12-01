import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { send, startHarness, type Harness } from './harness.js';

describe('static files', () => {
  let h: Harness;
  before(async () => {
    h = await startHarness();
    const web = join(h.root, 'web');
    mkdirSync(join(web, 'assets'), { recursive: true });
    writeFileSync(join(web, 'index.html'), '<!doctype html><title>page</title>');
    writeFileSync(join(web, 'assets', 'app.js'), 'console.log(1);');
    writeFileSync(join(web, 'assets', 'tool.exe'), 'MZ');
    writeFileSync(join(web, '.hidden.js'), 'secret');
    writeFileSync(join(h.root, 'outside.js'), 'OUTSIDE');
    symlinkSync(join(h.root, 'outside.js'), join(web, 'escape.js'));
  });
  after(async () => {
    await h.close();
  });

  it('serves index.html at / and for unknown paths of the page, without a session, with the CSP', async () => {
    for (const path of ['/', '/projects/alpha', '/assets']) {
      const reply = await send(h, { path });
      assert.equal(reply.status, 200, path);
      assert.equal(reply.text, '<!doctype html><title>page</title>', path);
      assert.match(reply.headers['content-type'] ?? '', /^text\/html/);
      assert.equal(
        reply.headers['content-security-policy'],
        "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      );
    }
  });

  it('serves index.html for a page route whose id has a dot, and still 404s a missing file elsewhere', async () => {
    for (const path of ['/p/alpha/t/T-1.2', '/p/alpha/r/worker-2026-12-01T10-00-05-000Z-abcd1234', '/p/my.project/t/v1.0.3', '/p/alpha/t/task.js', '/p/alpha/t/a%2Eb']) {
      const reply = await send(h, { path });
      assert.equal(reply.status, 200, path);
      assert.equal(reply.text, '<!doctype html><title>page</title>', path);
      assert.match(reply.headers['content-type'] ?? '', /^text\/html/);
    }
    for (const path of ['/missing.js', '/assets/v1.2', '/styles.css']) {
      assert.equal((await send(h, { path })).status, 404, path);
    }
  });

  it('serves a file with its MIME type and nosniff, and HEAD without a body', async () => {
    const reply = await send(h, { path: '/assets/app.js' });
    assert.equal(reply.text, 'console.log(1);');
    assert.match(reply.headers['content-type'] ?? '', /^text\/javascript/);
    assert.equal(reply.headers['x-content-type-options'], 'nosniff');
    const head = await send(h, { method: 'HEAD', path: '/assets/app.js' });
    assert.equal(head.status, 200);
    assert.equal(head.text, '');
  });

  it('keeps every path inside the folder: traversal, symlink, dotfile, unknown type, missing file', async () => {
    for (const path of ['/%2e%2e/outside.js', '/..%2foutside.js', '/assets/../../outside.js', '/escape.js', '/.hidden.js', '/assets/tool.exe', '/assets/missing.js', '/a%00b', '/%zz']) {
      const reply = await send(h, { path });
      assert.equal(reply.status, 404, path);
      assert.equal(reply.text.includes('OUTSIDE'), false, path);
    }
  });

  it('refuses other methods on the page', async () => {
    const reply = await send(h, { method: 'DELETE', path: '/', headers: { origin: `http://127.0.0.1:${String(h.port)}` } });
    assert.equal(reply.status, 405);
  });
});

describe('static files when the page is not built', () => {
  it('answers / with a short plain page and 404 elsewhere', async () => {
    const h = await startHarness();
    try {
      const root = await send(h, { path: '/' });
      assert.equal(root.status, 503);
      assert.match(root.headers['content-type'] ?? '', /^text\/plain/);
      assert.match(root.text, /not built/);
      assert.equal((await send(h, { path: '/app.js' })).status, 404);
    } finally {
      await h.close();
    }
  });
});
