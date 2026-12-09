import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { checkServers } from './check.js';
import { createFakeMcpPi } from './fake-mcp-pi.js';

describe('checkServers', () => {
  it('stops a Pi that does not answer in time', async () => {
    const dir = makeTempDir();
    const pi = createFakeMcpPi(dir);
    pi.hang(true);
    const started = Date.now();
    const result = await checkServers({ piBin: pi.path, env: { PATH: process.env['PATH'] ?? '' }, cwd: dir, timeoutMs: 1000, secrets: [] });
    assert.ok(!result.ok);
    assert.equal(result.error.code, 'MCP_CHECK_FAILED');
    assert.match(result.error.message, /took longer than/u);
    assert.ok(Date.now() - started < 5000);
  });

  it('reads the answer of a Pi that exits with 1 because a server is down', async () => {
    const dir = makeTempDir();
    const pi = createFakeMcpPi(dir);
    pi.report([{ name: 'a', state: 'failed', enabled: true, tools: [], error: 'x'.repeat(5000) }]);
    const result = await checkServers({ piBin: pi.path, env: { PATH: process.env['PATH'] ?? '' }, cwd: dir, timeoutMs: 10_000, secrets: [] });
    assert.ok(result.ok);
    assert.ok((result.value.servers[0]?.error?.length ?? 0) < 2100);
  });
});
