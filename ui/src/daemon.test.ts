import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer as createNetServer } from 'node:net';
import { promisify } from 'node:util';
import { makeTempDir, TEST_ACCESS_KEY, writeStubBinary } from './testing.js';
import { readOwnVersion } from './version.js';

const BIN = fileURLToPath(new URL('./bin.js', import.meta.url));
const run = promisify(execFile);
const children: ChildProcess[] = [];

interface Sandbox {
  readonly env: NodeJS.ProcessEnv;
  readonly dataDir: string;
  readonly configFile: string;
}

function makeSandbox(stubVersion: string | undefined): Sandbox {
  const root = makeTempDir();
  const configDir = join(root, 'config');
  const dataDir = join(root, 'data');
  const bin = stubVersion === undefined ? undefined : writeStubBinary(root, 'tinysdd-stub', stubVersion);
  const env: NodeJS.ProcessEnv = {
    PATH: '/usr/bin:/bin',
    HOME: root,
    TINY_SDD_UI_CONFIG_DIR: configDir,
    TINY_SDD_UI_DATA_DIR: dataDir,
    ...(bin === undefined ? {} : { TINYSDD_BIN: bin }),
  };
  return { env, dataDir, configFile: join(configDir, 'config.json') };
}

function writeConfig(sandbox: Sandbox, extra: Record<string, unknown> = {}): void {
  mkdirSync(dirname(sandbox.configFile), { recursive: true });
  const config = { host: '127.0.0.1', port: 0, dataDir: sandbox.dataDir, accessKey: TEST_ACCESS_KEY, ...extra };
  writeFileSync(sandbox.configFile, JSON.stringify(config));
}

async function cli(sandbox: Sandbox, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const result = await run(process.execPath, [BIN, ...args], { env: sandbox.env, encoding: 'utf8' });
    return { code: 0, ...result };
  } catch (error) {
    if (error instanceof Error && 'code' in error && typeof error.code === 'number' && 'stdout' in error && 'stderr' in error) {
      return { code: error.code, stdout: String(error.stdout), stderr: String(error.stderr) };
    }
    throw error;
  }
}

function startForeground(sandbox: Sandbox): { child: ChildProcess; listening: Promise<string> } {
  const child = spawn(process.execPath, [BIN, 'start'], { env: sandbox.env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  const listening = new Promise<string>((resolve, reject) => {
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      const match = /listening on (http:\/\/\S+)/.exec(output);
      if (match?.[1] !== undefined) {
        resolve(match[1]);
      }
    });
    child.once('exit', () => {
      reject(new Error(`daemon exited early: ${output}`));
    });
  });
  return { child, listening };
}

async function getJson(url: string): Promise<{ status: number; body: unknown }> {
  const response = await fetch(url);
  const body: unknown = await response.json();
  return { status: response.status, body };
}

after(() => {
  for (const child of children) {
    child.kill('SIGKILL');
  }
});

describe('tiny-sdd-ui start / health / stop', () => {
  const version = readOwnVersion();
  assert.ok(version.ok);

  it('serves /health with both versions, 404s other paths, refuses a second start, and stops cleanly', async () => {
    const sandbox = makeSandbox(version.value);
    const before = await cli(sandbox, ['status', '--json']);
    assert.equal(before.code, 3);
    assert.equal(before.stdout.includes(JSON.stringify({ configFile: sandbox.configFile }).slice(1, -1)), true);
    const beforeText = await cli(sandbox, ['status']);
    assert.equal(beforeText.code, 3);
    assert.equal(beforeText.stdout.trimEnd().split('\n').at(-1), `config ${sandbox.configFile}`);
    writeConfig(sandbox);
    const { child, listening } = startForeground(sandbox);
    const base = await listening;

    const health = await getJson(`${base}/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(health.body, {
      ok: true,
      version: version.value,
      pid: child.pid,
      tinysdd: { version: version.value, path: sandbox.env['TINYSDD_BIN'] },
    });

    const other = await getJson(`${base}/api/nothing`);
    assert.equal(other.status, 404);
    assert.deepEqual(other.body, { ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } });
    assert.equal((await getJson(`${base}/api/health/extra`)).status, 404);

    const pidFile = join(sandbox.dataDir, 'tiny-sdd-ui.pid');
    assert.equal(existsSync(pidFile), true);

    const second = await cli(sandbox, ['start']);
    assert.equal(second.code, 1);
    assert.match(second.stderr, /^tiny-sdd-ui: tiny-sdd-ui is already running \(pid \d+, http:\/\/127\.0\.0\.1:\d+\)\.\n$/);

    const status: unknown = JSON.parse((await cli(sandbox, ['status', '--json'])).stdout);
    assert.deepEqual(status, {
      ok: true,
      running: true,
      pid: child.pid,
      address: base,
      version: version.value,
      tinysdd: { version: version.value, path: sandbox.env['TINYSDD_BIN'] },
      configFile: sandbox.configFile,
    });
    const statusText = await cli(sandbox, ['status']);
    assert.equal(statusText.stdout.trimEnd().split('\n').at(-1), `config ${sandbox.configFile}`);
    assert.equal(statusText.stdout.includes(TEST_ACCESS_KEY), false);

    const exited = new Promise<void>((resolve) => child.once('exit', () => { resolve(); }));
    const stopped = await cli(sandbox, ['stop', '--json']);
    await exited;
    assert.equal(stopped.code, 0);
    assert.deepEqual(JSON.parse(stopped.stdout), { ok: true, stopped: true, pid: child.pid });
    assert.equal(existsSync(pidFile), false);
    assert.equal((await cli(sandbox, ['status', '--json'])).code, 3);
  });

  it('removes the pid file when the foreground daemon gets SIGINT', async () => {
    const sandbox = makeSandbox(version.value);
    writeConfig(sandbox);
    const { child, listening } = startForeground(sandbox);
    await listening;
    const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => { resolve(code); }));
    child.kill('SIGINT');
    assert.equal(await exited, 0);
    assert.equal(existsSync(join(sandbox.dataDir, 'tiny-sdd-ui.pid')), false);
  });

  it('runs detached, answers /health, and stop ends it', async () => {
    const sandbox = makeSandbox(version.value);
    writeConfig(sandbox);
    const started = await cli(sandbox, ['start', '--detach']);
    assert.equal(started.code, 0);
    const address = /on (http:\/\/\S+) \(pid (\d+)\)/.exec(started.stdout);
    assert.ok(address?.[1] !== undefined);
    assert.equal((await getJson(`${address[1]}/health`)).status, 200);
    const pid = Number(address[2]);
    const stopped = await cli(sandbox, ['stop']);
    assert.equal(stopped.stdout, `Stopped tiny-sdd-ui (pid ${String(pid)}).\n`);
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    assert.equal(existsSync(join(sandbox.dataDir, 'tiny-sdd-ui.pid')), false);
  });

  it('replaces a stale pid file on start', async () => {
    const sandbox = makeSandbox(version.value);
    writeConfig(sandbox);
    const pidFile = join(sandbox.dataDir, 'tiny-sdd-ui.pid');
    mkdirSync(sandbox.dataDir, { recursive: true });
    const dead = 2 ** 22 + 777;
    writeFileSync(pidFile, JSON.stringify({ pid: dead, host: '127.0.0.1', port: 1, startedAt: 'x', version: '0', tinysdd: { version: '0', path: '/x' } }));
    const { child, listening } = startForeground(sandbox);
    await listening;
    assert.match(readFileSync(pidFile, 'utf8'), new RegExp(`"pid":${String(child.pid)},`));
    child.kill('SIGTERM');
  });

  it('refuses to start when the tinysdd binary is older, missing or unusable', async () => {
    const old = makeSandbox('0.0.1');
    writeConfig(old);
    const tooOld = await cli(old, ['start']);
    assert.equal(tooOld.code, 1);
    assert.match(tooOld.stderr, /version 0\.0\.1; tiny-sdd-ui .* needs .* or newer/);
    assert.equal(existsSync(join(old.dataDir, 'tiny-sdd-ui.pid')), false);

    const missing = makeSandbox(undefined);
    writeConfig(missing, { tinysddBin: '/nonexistent/tinysdd' });
    const absent = await cli(missing, ['start']);
    assert.equal(absent.code, 1);
    assert.equal(absent.stderr, 'tiny-sdd-ui: The tinysdd binary named by tinysddBin in the config does not exist: /nonexistent/tinysdd\n');
  });

  it('creates the config on first start, reports its path and never prints the key', async () => {
    const sandbox = makeSandbox(version.value);
    // Hold the default port so the first start ends deterministically with LISTEN_FAILED.
    const blocker = createNetServer();
    await new Promise<void>((resolve) => {
      blocker.once('error', () => { resolve(); });
      blocker.listen(4817, '127.0.0.1', () => { resolve(); });
    });
    const result = await cli(sandbox, ['start']);
    blocker.close();
    const key = /"accessKey": "([0-9a-f]{64})"/.exec(readFileSync(sandbox.configFile, 'utf8'))?.[1];
    assert.ok(key !== undefined);
    assert.equal(result.code, 1);
    assert.equal(
      result.stderr,
      `Created config with a new access key at ${sandbox.configFile}\n` +
        'tiny-sdd-ui: Cannot listen on 127.0.0.1:4817: the address is already in use\n',
    );
    assert.equal(`${result.stdout}${result.stderr}`.includes(key), false);
  });

  it('refuses to start on a wildcard address without allowedHosts', async () => {
    const sandbox = makeSandbox(version.value);
    writeConfig(sandbox, { host: '0.0.0.0' });
    const result = await cli(sandbox, ['start']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /DNS rebinding/);
    assert.match(result.stderr, /allowedHosts/);
    assert.equal(existsSync(join(sandbox.dataDir, 'tiny-sdd-ui.pid')), false);
  });

  it('rejects a bad command and status/stop --json always print one JSON object', async () => {
    const sandbox = makeSandbox(version.value);
    const bad = await cli(sandbox, ['frobnicate']);
    assert.equal(bad.code, 2);
    const stop = await cli(sandbox, ['stop', '--json']);
    assert.deepEqual(JSON.parse(stop.stdout), { ok: true, stopped: false });
    const broken = makeSandbox(version.value);
    writeConfig(broken, { nope: 1 });
    const failed = await cli(broken, ['status', '--json']);
    assert.equal(failed.code, 1);
    assert.deepEqual(JSON.parse(failed.stdout), { ok: false, error: { code: 'CONFIG_INVALID', message: `Invalid config ${broken.configFile}: unknown key "nope"` } });
  });
});
