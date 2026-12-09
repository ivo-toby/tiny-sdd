import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseAddBody, parseAllowBody } from './body.js';

function message(body: unknown): string {
  const parsed = parseAddBody(body);
  assert.ok(!parsed.ok, 'should be refused');
  return parsed.error.message;
}

describe('the add body', () => {
  it('reads a command with its line, variables and description', () => {
    const parsed = parseAddBody({ name: 'searxng', kind: 'command', command: 'npx -y "my pkg"', env: { A_B: '1' }, description: 'Search', allow: true });
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.value, { name: 'searxng', spec: { kind: 'command', command: 'npx', args: ['-y', 'my pkg'], env: { A_B: '1' }, description: 'Search' }, allow: true, replace: false });
  });

  it('appends given args after the words of the line', () => {
    const parsed = parseAddBody({ name: 'x', kind: 'command', command: 'npx', args: ['-y', 'p@1'] });
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.value.spec, { kind: 'command', command: 'npx', args: ['-y', 'p@1'], env: {} });
  });

  it('reads a URL with headers', () => {
    const parsed = parseAddBody({ name: 'docs', kind: 'url', url: 'https://d.example/mcp', headers: { Authorization: 'Bearer ${T}' }, replace: true });
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.value.spec, { kind: 'url', url: 'https://d.example/mcp', headers: { Authorization: 'Bearer ${T}' } });
    assert.equal(parsed.value.replace, true);
  });

  it('names the field in every refusal', () => {
    assert.match(message({ name: 'a b', kind: 'url', url: 'https://x.example' }), /The name/u);
    assert.match(message({ name: 'a', kind: 'nope' }), /The kind/u);
    assert.match(message({ name: 'a', kind: 'command', command: '  ' }), /The command is required/u);
    assert.match(message({ name: 'a', kind: 'command', command: '--evil' }), /The command must start/u);
    assert.match(message({ name: 'a', kind: 'command', command: 'npx "x' }), /quote/u);
    assert.match(message({ name: 'a', kind: 'command', command: 'npx', env: { 'bad name': '1' } }), /The variables: "bad name"/u);
    assert.match(message({ name: 'a', kind: 'command', command: 'npx', env: { A: 'x\ny' } }), /The variables: the value of A/u);
    assert.match(message({ name: 'a', kind: 'url', url: 'ftp://x.example' }), /The URL must start with http/u);
    assert.match(message({ name: 'a', kind: 'url', url: 'https://x.example', headers: { 'Bad Header': 'v' } }), /The headers: "Bad Header"/u);
    assert.match(message({ name: 'a', kind: 'url', url: 'https://x.example', description: 'x'.repeat(3000) }), /The description is too long/u);
    assert.match(message({ name: 'a', kind: 'command', command: 'npx', args: 'x' }), /The arguments/u);
  });

  it('refuses a body that is not an object', () => {
    const parsed = parseAddBody([]);
    assert.ok(!parsed.ok);
    assert.equal(parsed.error.code, 'INVALID_BODY');
  });

  it('reads the allow body', () => {
    assert.ok(parseAllowBody({ allowed: false }).ok);
    assert.ok(!parseAllowBody({ allowed: 'yes' }).ok);
    assert.ok(!parseAllowBody(undefined).ok);
  });
});
