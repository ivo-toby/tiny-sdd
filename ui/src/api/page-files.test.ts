import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { send, startHarness, type Harness } from './harness.js';

const WEB = fileURLToPath(new URL('../../web/', import.meta.url));
const BUILT = fileURLToPath(new URL('../web/', import.meta.url));

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts'))
    .map((entry) => `${entry.parentPath}/${entry.name}`);
}

describe('the page under the daemon CSP', () => {
  const html = readFileSync(`${WEB}index.html`, 'utf8');
  const css = readFileSync(`${WEB}styles.css`, 'utf8');

  it('has no inline script, style block, style attribute or event handler in its HTML', () => {
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i);
    assert.doesNotMatch(html, /<style/i);
    assert.doesNotMatch(html, /\sstyle\s*=/i);
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  });

  it('loads nothing from outside: no absolute URL, import or remote font', () => {
    assert.doesNotMatch(html, /(?:src|href)\s*=\s*"(?:https?:)?\/\//i);
    assert.doesNotMatch(css, /@import|https?:|url\(\s*["']?(?!data:)/i);
  });

  it('builds DOM without markup from data and without code evaluation', () => {
    const banned = /\binnerHTML\b|\bouterHTML\b|insertAdjacentHTML|document\.write|\beval\s*\(|new Function|setAttribute\(\s*['"]style['"]|\.style\.|\.cssText/;
    for (const file of sources(`${WEB}src`)) {
      assert.doesNotMatch(readFileSync(file, 'utf8'), banned, file);
    }
  });
});

describe('serving the built page', () => {
  let h: Harness;
  before(async () => {
    h = await startHarness({ server: { staticRoot: BUILT } });
  });
  after(async () => {
    await h.close();
  });

  it('serves the page for its routes and its files with the right types', async () => {
    for (const path of ['/', '/p/alpha', '/p/alpha/t/T-1']) {
      const reply = await send(h, { path });
      assert.equal(reply.status, 200, path);
      assert.match(reply.headers['content-type'] ?? '', /^text\/html/);
      assert.match(reply.text, /<script type="module" src="\/main\.js">/);
    }
    const script = await send(h, { path: '/main.js' });
    assert.match(script.headers['content-type'] ?? '', /^text\/javascript/);
    const sheet = await send(h, { path: '/styles.css' });
    assert.match(sheet.headers['content-type'] ?? '', /^text\/css/);
  });

  it('keeps type-only imports out of the browser output', () => {
    for (const file of readdirSync(BUILT, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.js') && !name.endsWith('.test.js'))) {
      assert.doesNotMatch(readFileSync(`${BUILT}${file}`, 'utf8'), /from\s+['"](?:node:|(?:\.\.\/){2,}|[^'"]*contract)/, file);
    }
  });
});
