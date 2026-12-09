import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { McpServerEntry } from '../../src/api/mcp-contract.js';
import { addBody, checkText, parsePairs, problemLines, runsLines } from './mcp-model.js';

const SERVER: McpServerEntry = { name: 'a', missing: false, kind: 'command', command: 'npx -y pkg', url: null, envKeys: ['K'], headerKeys: [], exposure: 'direct', direct: true, enabled: true, description: 'Search', allowed: false };

describe('parsePairs', () => {
  it('reads NAME=value lines, splitting at the first "="', () => {
    const parsed = parsePairs('A=1\n\n B = x=y \r\nC=', 'The variables', 'variable');
    assert.deepEqual(parsed, { ok: true, value: { A: '1', B: 'x=y', C: '' } });
  });

  it('names the line that is wrong', () => {
    const parsed = parsePairs('A=1\nnonsense', 'The variables', 'variable');
    assert.ok(!parsed.ok);
    assert.match(parsed.message, /^The variables: line 2 is not NAME=value/u);
    assert.ok(!parsePairs('1bad=x', 'The variables', 'variable').ok);
    assert.ok(parsePairs('X-Key=x', 'The headers', 'header').ok);
    assert.ok(!parsePairs('X_Key=x', 'The headers', 'header').ok);
  });
});

describe('addBody', () => {
  it('builds the SearXNG preset and switches it on for the writer', () => {
    const body = addBody({ kind: 'searxng', address: ' https://searx.example ' });
    assert.deepEqual(body, { ok: true, value: { kind: 'command', name: 'searxng', command: 'npx', args: ['-y', 'mcp-searxng@2.11.0'], env: { SEARXNG_URL: 'https://searx.example' }, description: 'Web search and page reading', allow: true } });
  });

  it('refuses a preset without a web address', () => {
    for (const address of ['', 'searx.example', 'ftp://x']) {
      const body = addBody({ kind: 'searxng', address });
      assert.ok(!body.ok);
      assert.match(body.message, /^The SearXNG address /u);
    }
  });

  it('builds a command and a URL server', () => {
    assert.deepEqual(addBody({ kind: 'command', name: 'x', command: 'uvx tool', variables: 'A=1', description: '' }), { ok: true, value: { kind: 'command', name: 'x', command: 'uvx tool', env: { A: '1' } } });
    assert.deepEqual(addBody({ kind: 'url', name: 'docs', url: 'https://d.example/mcp', headers: 'Authorization=Bearer ${T}', description: ' Docs ' }), { ok: true, value: { kind: 'url', name: 'docs', url: 'https://d.example/mcp', headers: { Authorization: 'Bearer ${T}' }, description: 'Docs' } });
  });

  it('says which field is wrong', () => {
    const refusals = [
      addBody({ kind: 'command', name: '', command: 'x', variables: '', description: '' }),
      addBody({ kind: 'command', name: 'a b', command: 'x', variables: '', description: '' }),
      addBody({ kind: 'command', name: 'a', command: ' ', variables: '', description: '' }),
      addBody({ kind: 'command', name: 'a', command: 'x', variables: 'oops', description: '' }),
      addBody({ kind: 'url', name: 'a', url: '', headers: '', description: '' }),
      addBody({ kind: 'url', name: 'a', url: 'https://x.example', headers: 'oops', description: '' }),
    ];
    const fields = refusals.map((item) => (item.ok ? 'ok' : item.field));
    assert.deepEqual(fields, ['name', 'name', 'command', 'variables', 'url', 'headers']);
    assert.match(refusals[1]?.ok === false ? refusals[1].message : '', /name may only/u);
  });
});

describe('the words of a row', () => {
  it('shows what it runs without values', () => {
    assert.deepEqual(runsLines(SERVER), ['Runs npx -y pkg', 'Variables: K (values are not shown).', 'Search']);
    assert.deepEqual(runsLines({ ...SERVER, command: null, url: 'https://d.example/mcp', kind: 'url', envKeys: [], headerKeys: ['Authorization'], description: null }), ['Connects to https://d.example/mcp', 'Headers: Authorization (values are not shown).']);
  });

  it('explains a missing server and the reasons a server is not usable', () => {
    assert.match(runsLines({ ...SERVER, missing: true })[0] ?? '', /no such server/u);
    assert.deepEqual(problemLines(SERVER), []);
    assert.equal(problemLines({ ...SERVER, direct: false, exposure: 'codemode', enabled: false }).length, 2);
  });
});

describe('checkText', () => {
  it('says what happened per outcome', () => {
    assert.deepEqual(checkText('a', { name: 'a', state: 'connected', connected: true, tools: ['x', 'y'], error: null }), { tone: 'ok', text: 'Connects. 2 tools: x, y.' });
    assert.equal(checkText('a', { name: 'a', state: 'connected', connected: true, tools: ['x'], error: null }).text, 'Connects. 1 tool: x.');
    assert.equal(checkText('a', { name: 'a', state: 'failed', connected: false, tools: [], error: 'boom' }).text, 'Does not connect. boom');
    assert.match(checkText('a', { name: 'a', state: 'needs-auth', connected: false, tools: [], error: null }).text, /pi mcp login a/u);
    assert.equal(checkText('a', undefined).tone, 'warn');
    const many = Array.from({ length: 15 }, (_, index) => `t${String(index)}`);
    assert.match(checkText('a', { name: 'a', state: 'connected', connected: true, tools: many, error: null }).text, /and 3 more\.$/u);
  });
});
