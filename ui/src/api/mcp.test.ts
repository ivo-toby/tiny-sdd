import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { loadConfig } from '../config.js';
import { createFakeMcpPi, type FakeMcpPi } from '../mcp/fake-mcp-pi.js';
import { isRecord } from '../result.js';
import { createLiveSettings, type LiveSettings } from '../settings/live-settings.js';
import { createSettingsService } from '../settings/service.js';
import { makeTempDir } from '../testing.js';
import { bearer, errorCode, json, sameOrigin, send, startHarness, type Harness, type Reply } from './harness.js';

const ACCESS_KEY = 'f00dfeed'.repeat(8);
const SECRET = 'token-that-must-never-leak';
const HTTP_OK = 200;
const PASSTHROUGH = 'MCP_TEST_PASSED';
const BLOCKED = 'MCP_TEST_BLOCKED';

interface Rig {
  readonly h: Harness;
  readonly configFile: string;
  readonly mcpFile: string;
  readonly pi: FakeMcpPi;
  readonly live: LiveSettings;
}

async function rig(): Promise<Rig> {
  const holder: { configFile: string; live: LiveSettings | undefined } = { configFile: '', live: undefined };
  const agentDir = join(makeTempDir(), 'agent');
  const piDir = makeTempDir();
  const pi = createFakeMcpPi(piDir);
  const h = await startHarness({
    projects: [{ name: 'alpha' }],
    server: { piAgentDir: agentDir },
    settings: ({ hub, dataDir, root }) => {
      const configFile = join(root, 'cfg', 'config.json');
      mkdirSync(dirname(configFile), { recursive: true });
      const body = { host: '127.0.0.1', port: 4817, dataDir, accessKey: ACCESS_KEY, controller: { provider: 'p', model: 'm', piBin: pi.path, envPassthrough: [PASSTHROUGH] } };
      writeFileSync(configFile, JSON.stringify(body, null, 2), { mode: 0o600 });
      const loaded = loadConfig({ configFile, defaultDataDir: dataDir });
      assert.ok(loaded.ok && loaded.value !== undefined);
      holder.configFile = configFile;
      holder.live = createLiveSettings(loaded.value);
      return createSettingsService({ configFile, dataDir, live: holder.live, hub });
    },
  });
  assert.ok(holder.live !== undefined);
  return { h, configFile: holder.configFile, mcpFile: join(agentDir, 'mcp.json'), pi, live: holder.live };
}

function get(h: Harness, path: string, headers: Record<string, string> = bearer()): Promise<Reply> {
  return send(h, { path, headers });
}

function post(h: Harness, path: string, body?: unknown, headers: Record<string, string> = { ...bearer(), ...sameOrigin(h) }): Promise<Reply> {
  return send(h, { method: 'POST', path, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

function servers(reply: Reply): Record<string, unknown>[] {
  assert.equal(reply.status, HTTP_OK, reply.text);
  const body = json(reply);
  const data = isRecord(body) ? body['data'] : undefined;
  assert.ok(isRecord(data) && Array.isArray(data['servers']));
  return data['servers'].filter(isRecord);
}

function fileOf(file: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  assert.ok(isRecord(parsed));
  return parsed;
}

function serverOf(file: string, name: string): unknown {
  const all = fileOf(file)['mcpServers'];
  assert.ok(isRecord(all));
  return all[name];
}

function savedAllowed(configFile: string): unknown {
  const controller = fileOf(configFile)['controller'];
  return isRecord(controller) ? controller['mcpServers'] : undefined;
}

const SEARX = { name: 'searxng', kind: 'command', command: 'npx', args: ['-y', 'mcp-searxng@2.11.0'], env: { SEARXNG_URL: 'https://s.example' }, description: 'Web search and page reading', allow: true };

describe('the MCP routes', () => {
  let r: Rig;
  before(async () => {
    process.env[PASSTHROUGH] = 'yes';
    process.env[BLOCKED] = 'no';
    r = await rig();
  });
  after(async () => {
    Reflect.deleteProperty(process.env, PASSTHROUGH);
    Reflect.deleteProperty(process.env, BLOCKED);
    await r.h.close();
  });

  it('needs a session on every route, and an Origin on the ones that change something', async () => {
    assert.equal(errorCode(await get(r.h, '/api/mcp', {})), 'UNAUTHENTICATED');
    for (const path of ['/api/mcp/servers', '/api/mcp/servers/a/remove', '/api/mcp/servers/a/direct', '/api/mcp/servers/a/allow', '/api/mcp/check']) {
      assert.equal(errorCode(await post(r.h, path, {}, sameOrigin(r.h))), 'UNAUTHENTICATED', path);
      assert.equal(errorCode(await post(r.h, path, {}, { ...bearer(), 'content-type': 'application/json' })), 'ORIGIN_NOT_ALLOWED', path);
      assert.equal(errorCode(await post(r.h, path, {}, { ...bearer(), origin: 'http://evil.example', 'content-type': 'application/json' })), 'ORIGIN_NOT_ALLOWED', path);
    }
  });

  it('lists nothing when there is no file, and creates it on the first add', async () => {
    assert.deepEqual(servers(await get(r.h, '/api/mcp')), []);
    const reply = await post(r.h, '/api/mcp/servers', SEARX);
    const list = servers(reply);
    assert.equal(list.length, 1);
    assert.deepEqual(list[0], { name: 'searxng', missing: false, kind: 'command', command: 'npx -y mcp-searxng@2.11.0', url: null, envKeys: ['SEARXNG_URL'], headerKeys: [], exposure: 'direct', direct: true, enabled: true, description: 'Web search and page reading', allowed: true });
    assert.equal(statSync(r.mcpFile).mode & 0o777, 0o600);
    assert.deepEqual(savedAllowed(r.configFile), ['searxng']);
    assert.deepEqual(r.live.controller()?.mcpServers, ['searxng']);
    assert.ok(!reply.text.includes('https://s.example'), 'an env value leaked');
  });

  it('refuses a second server of the same name, and replaces on request', async () => {
    const again = await post(r.h, '/api/mcp/servers', SEARX);
    assert.equal(errorCode(again), 'MCP_EXISTS');
    const replaced = servers(await post(r.h, '/api/mcp/servers', { ...SEARX, replace: true, env: { SEARXNG_URL: 'https://t.example' } }));
    assert.equal(replaced.length, 1);
    assert.deepEqual(readdirSync(dirname(r.mcpFile)), ['mcp.json']);
  });

  it('adds a URL server without allowing it, and never returns header values', async () => {
    const reply = await post(r.h, '/api/mcp/servers', { name: 'docs', kind: 'url', url: `https://docs.example/mcp?key=${SECRET}`, headers: { Authorization: `Bearer ${SECRET}` } });
    const list = servers(reply);
    assert.ok(!reply.text.includes(SECRET));
    const docs = list.find((item) => item['name'] === 'docs');
    assert.deepEqual(docs, { name: 'docs', missing: false, kind: 'url', command: null, url: 'https://docs.example/mcp?…', envKeys: [], headerKeys: ['Authorization'], exposure: 'direct', direct: true, enabled: true, description: null, allowed: false });
    assert.deepEqual(savedAllowed(r.configFile), ['searxng']);
    assert.ok(!(await get(r.h, '/api/mcp')).text.includes(SECRET));
  });

  it('allows and disallows a server through the settings, live', async () => {
    const on = servers(await post(r.h, '/api/mcp/servers/docs/allow', { allowed: true }));
    assert.equal(on.find((item) => item['name'] === 'docs')?.['allowed'], true);
    assert.deepEqual(savedAllowed(r.configFile), ['searxng', 'docs']);
    assert.deepEqual(r.live.controller()?.mcpServers, ['searxng', 'docs']);
    servers(await post(r.h, '/api/mcp/servers/docs/allow', { allowed: false }));
    assert.deepEqual(r.live.controller()?.mcpServers, ['searxng']);
    assert.equal(errorCode(await post(r.h, '/api/mcp/servers/nope/allow', { allowed: true })), 'MCP_NOT_FOUND');
    assert.equal(errorCode(await post(r.h, '/api/mcp/servers/docs/allow', { allowed: 'yes' })), 'INVALID_BODY');
  });

  it('switches a server that is not direct to direct, and touches nothing else', async () => {
    writeFileSync(r.mcpFile, JSON.stringify({ mcpServers: { slow: { command: 'x', exposure: 'codemode', env: { K: SECRET } }, searxng: serverOf(r.mcpFile, 'searxng') } }));
    const before = servers(await get(r.h, '/api/mcp'));
    assert.equal(before.find((item) => item['name'] === 'slow')?.['direct'], false);
    const after = servers(await post(r.h, '/api/mcp/servers/slow/direct'));
    assert.equal(after.find((item) => item['name'] === 'slow')?.['direct'], true);
    assert.deepEqual(serverOf(r.mcpFile, 'slow'), { command: 'x', exposure: 'direct', env: { K: SECRET } });
    assert.equal(errorCode(await post(r.h, '/api/mcp/servers/none/direct')), 'MCP_NOT_FOUND');
  });

  it('lists an allowed name that has no server as missing, and removing it drops the name', async () => {
    writeFileSync(r.mcpFile, JSON.stringify({ mcpServers: {} }));
    const list = servers(await get(r.h, '/api/mcp'));
    assert.equal(list.length, 1);
    assert.deepEqual([list[0]?.['missing'], list[0]?.['name']], [true, 'searxng']);
    const done = servers(await post(r.h, '/api/mcp/servers/searxng/remove'));
    assert.deepEqual(done, []);
    assert.equal(savedAllowed(r.configFile), undefined);
    assert.equal(errorCode(await post(r.h, '/api/mcp/servers/searxng/remove')), 'MCP_NOT_FOUND');
  });

  it('removes a server from the file and from the allowed names, keeping the others', async () => {
    servers(await post(r.h, '/api/mcp/servers', { ...SEARX, name: 'one' }));
    servers(await post(r.h, '/api/mcp/servers', { name: 'two', kind: 'url', url: 'https://two.example/mcp', allow: true }));
    const left = servers(await post(r.h, '/api/mcp/servers/one/remove'));
    assert.deepEqual(left.map((item) => item['name']), ['two']);
    assert.deepEqual(savedAllowed(r.configFile), ['two']);
    assert.equal(errorCode(await post(r.h, '/api/mcp/servers/bad%20name/remove')), 'MCP_INVALID');
  });

  it('refuses a bad add with a sentence that names the field and writes nothing', async () => {
    const before = readFileSync(r.mcpFile, 'utf8');
    const reply = await post(r.h, '/api/mcp/servers', { name: 'x', kind: 'url', url: 'ftp://nope' });
    assert.equal(errorCode(reply), 'MCP_INVALID');
    assert.match(reply.text, /The URL must start with http/u);
    assert.equal(readFileSync(r.mcpFile, 'utf8'), before);
  });

  it('does not touch a file it cannot read', async () => {
    const good = readFileSync(r.mcpFile, 'utf8');
    writeFileSync(r.mcpFile, '{ broken');
    assert.equal(errorCode(await get(r.h, '/api/mcp')), 'MCP_FILE_INVALID');
    assert.equal(errorCode(await post(r.h, '/api/mcp/servers', SEARX)), 'MCP_FILE_INVALID');
    assert.equal(readFileSync(r.mcpFile, 'utf8'), '{ broken');
    writeFileSync(r.mcpFile, good);
  });

  it('checks with the restricted environment and reports tools and errors per server', async () => {
    writeFileSync(r.mcpFile, JSON.stringify({ mcpServers: { up: { command: 'x', env: { K: SECRET } }, down: { url: 'https://d.example/mcp' } } }));
    r.pi.report(
      [
        { name: 'up', state: 'connected', enabled: true, tools: ['search', 'read'] },
        { name: 'down', state: 'failed', enabled: true, tools: [], error: `connect ECONNREFUSED while sending ${SECRET}` },
      ],
      ['config error: a thing'],
    );
    const reply = await post(r.h, '/api/mcp/check');
    assert.equal(reply.status, HTTP_OK, reply.text);
    assert.ok(!reply.text.includes(SECRET), 'a secret leaked into the check');
    const data = json(reply);
    assert.deepEqual(isRecord(data) ? data['data'] : undefined, {
      servers: [
        { name: 'up', state: 'connected', connected: true, tools: ['search', 'read'], error: null },
        { name: 'down', state: 'failed', connected: false, tools: [], error: 'connect ECONNREFUSED while sending ***' },
      ],
      errors: ['config error: a thing'],
    });
    const call = r.pi.lastCall();
    assert.ok(call !== undefined);
    assert.deepEqual(call.argv, ['mcp', 'list', '--json']);
    assert.ok(call.envKeys.includes('PATH') && call.envKeys.includes(PASSTHROUGH) && call.envKeys.includes('PI_CODING_AGENT_DIR'));
    assert.ok(!call.envKeys.includes(BLOCKED), 'the environment was not restricted');
    assert.ok(!call.envKeys.includes('TINY_SDD_ACCESS_KEY'));
  });

  it('says plainly when Pi is missing or prints something else', async () => {
    const saved = fileOf(r.configFile);
    const controller = saved['controller'];
    assert.ok(isRecord(controller));
    writeFileSync(r.configFile, JSON.stringify({ ...saved, controller: { ...controller, piBin: '/nonexistent/pi' } }));
    const missing = await post(r.h, '/api/mcp/check');
    assert.equal(errorCode(missing), 'MCP_CHECK_FAILED');
    assert.match(missing.text, /Pi was not found/u);
    writeFileSync(r.configFile, JSON.stringify({ ...saved, controller: { ...controller, piBin: '/bin/echo' } }));
    assert.match((await post(r.h, '/api/mcp/check')).text, /not in a form/u);
    writeFileSync(r.configFile, JSON.stringify(saved));
  });
});
