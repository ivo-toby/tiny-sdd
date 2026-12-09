import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { isRecord } from '../result.js';
import { makeTempDir } from '../testing.js';
import { listServers, mcpFilePath, publicUrl, readMcpFile, secretValues, serversOf, withDirect, withoutServer, withServer, writeMcpFile, type ServerSpec } from './config-file.js';

const MODE_MASK = 0o777;
const SECRET = 'sk-very-secret-value';
const SEARX: ServerSpec = { kind: 'command', command: 'npx', args: ['-y', 'mcp-searxng@2.11.0'], env: { SEARXNG_URL: 'https://s.example' }, description: 'Web search and page reading' };

function parsed(file: string): Record<string, unknown> {
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
  assert.ok(isRecord(value));
  return value;
}

describe('the mcp.json file', () => {
  it('creates the folder and the file with mode 0600 when they are missing', () => {
    const dir = join(makeTempDir(), 'new', 'agent');
    const file = mcpFilePath(dir);
    const raw = readMcpFile(file);
    assert.ok(raw.ok);
    assert.deepEqual(raw.value, {});
    assert.ok(writeMcpFile(file, withServer(raw.value, 'searxng', SEARX)).ok);
    assert.equal(statSync(file).mode & MODE_MASK, 0o600);
    assert.deepEqual(readdirSync(dir), ['mcp.json']);
    const servers = parsed(file)['mcpServers'];
    assert.ok(isRecord(servers));
    assert.deepEqual(servers['searxng'], { command: 'npx', args: ['-y', 'mcp-searxng@2.11.0'], env: { SEARXNG_URL: 'https://s.example' }, description: 'Web search and page reading', exposure: 'direct' });
  });

  it('keeps other servers, unknown fields and top-level keys, and a replaced server keeps the fields it does not manage', () => {
    const dir = makeTempDir();
    const file = mcpFilePath(dir);
    writeFileSync(file, JSON.stringify({ $schema: 'x', autoEnableCodemode: false, mcpServers: { other: { url: 'https://o.example/mcp', timeout: 5 }, searxng: { command: 'old', timeout: 7, toolExposure: { a: 'hidden' }, env: { OLD: 'x' } } } }), { mode: 0o644 });
    const raw = readMcpFile(file);
    assert.ok(raw.ok);
    assert.ok(writeMcpFile(file, withServer(raw.value, 'searxng', SEARX)).ok);
    const after = parsed(file);
    assert.equal(after['$schema'], 'x');
    assert.equal(after['autoEnableCodemode'], false);
    const servers = after['mcpServers'];
    assert.ok(isRecord(servers));
    assert.deepEqual(servers['other'], { url: 'https://o.example/mcp', timeout: 5 });
    assert.deepEqual(servers['searxng'], { timeout: 7, toolExposure: { a: 'hidden' }, command: 'npx', args: ['-y', 'mcp-searxng@2.11.0'], env: { SEARXNG_URL: 'https://s.example' }, description: 'Web search and page reading', exposure: 'direct' });
    assert.equal(statSync(file).mode & MODE_MASK, 0o600);
  });

  it('removes a server and switches only the exposure', () => {
    const raw = { mcpServers: { a: { command: 'x', exposure: 'codemode', env: { K: 'v' } }, b: { url: 'https://b.example' } } };
    assert.deepEqual(withDirect(raw, 'a'), { mcpServers: { a: { command: 'x', exposure: 'direct', env: { K: 'v' } }, b: { url: 'https://b.example' } } });
    assert.deepEqual(withoutServer(raw, 'a'), { mcpServers: { b: { url: 'https://b.example' } } });
  });

  it('treats a name that differs only in "-" and "_" as the same server', () => {
    const raw = withServer({ mcpServers: { 'my-search': { command: 'old' } } }, 'my_search', SEARX);
    assert.deepEqual(Object.keys(serversOf(raw)), ['my-search']);
  });

  it('refuses a file that is not valid JSON and leaves it alone', () => {
    const file = mcpFilePath(makeTempDir());
    writeFileSync(file, '{ "mcpServers": ');
    const raw = readMcpFile(file);
    assert.ok(!raw.ok);
    assert.equal(raw.error.code, 'MCP_FILE_INVALID');
    assert.equal(readFileSync(file, 'utf8'), '{ "mcpServers": ');
    writeFileSync(file, '{ "mcpServers": [] }');
    const wrong = readMcpFile(file);
    assert.ok(!wrong.ok && wrong.error.code === 'MCP_FILE_INVALID');
  });

  it('reads an empty file as an empty document', () => {
    const dir = makeTempDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(mcpFilePath(dir), '  \n');
    const raw = readMcpFile(mcpFilePath(dir));
    assert.ok(raw.ok);
    assert.deepEqual(raw.value, {});
  });
});

describe('the list', () => {
  const raw = {
    mcpServers: {
      searxng: { command: 'npx', args: ['-y', 'pkg', 'a b'], env: { SEARXNG_URL: SECRET }, exposure: 'direct', description: 'Search' },
      docs: { url: `https://user:pw@docs.example/mcp?token=${SECRET}`, headers: { Authorization: `Bearer ${SECRET}` }, enabled: false },
    },
  };

  it('names the keys of env and headers, never their values, nor credentials of a URL', () => {
    const servers = listServers(raw, ['searxng', 'gone']);
    assert.ok(!JSON.stringify(servers).includes(SECRET));
    assert.ok(!JSON.stringify(servers).includes('user:pw'));
    assert.deepEqual(servers[0], { name: 'searxng', missing: false, kind: 'command', command: 'npx -y pkg "a b"', url: null, envKeys: ['SEARXNG_URL'], headerKeys: [], exposure: 'direct', direct: true, enabled: true, description: 'Search', allowed: true });
    assert.deepEqual(servers[1], { name: 'docs', missing: false, kind: 'url', command: null, url: 'https://docs.example/mcp?…', envKeys: [], headerKeys: ['Authorization'], exposure: 'codemode', direct: false, enabled: false, description: null, allowed: false });
  });

  it('lists an allowed name with no server as missing', () => {
    const servers = listServers(raw, ['searxng', 'gone']);
    assert.equal(servers.length, 3);
    const lost = servers[2];
    assert.ok(lost !== undefined);
    assert.deepEqual([lost.name, lost.missing, lost.allowed], ['gone', true, true]);
  });

  it('collects the secret values for the check', () => {
    assert.deepEqual(secretValues(raw).sort(), [`Bearer ${SECRET}`, SECRET].sort());
  });

  it('shortens a URL for display', () => {
    assert.equal(publicUrl('https://a.example/'), 'https://a.example');
    assert.equal(publicUrl('http://a.example:8080/x/y'), 'http://a.example:8080/x/y');
    assert.equal(publicUrl('nonsense'), 'an address that is not a valid URL');
  });
});
