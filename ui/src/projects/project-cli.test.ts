import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { isRecord } from '../result.js';
import { makeTempDir, TEST_ACCESS_KEY } from '../testing.js';
import { readOwnVersion } from '../version.js';
import { makeProjectDir, VALID_OUTPUT } from './fixtures.js';

const BIN = fileURLToPath(new URL('../bin.js', import.meta.url));
const run = promisify(execFile);
const children: ChildProcess[] = [];

interface Sandbox {
  readonly root: string;
  readonly env: NodeJS.ProcessEnv;
}

function makeSandbox(): Sandbox {
  const root = makeTempDir();
  const version = readOwnVersion();
  assert.ok(version.ok);
  // Answers --version like the real CLI and everything else with a valid envelope.
  const bin = join(root, 'tinysdd-stub');
  writeFileSync(bin, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo ${version.value}; exit 0; fi\necho '${VALID_OUTPUT}'\n`, { mode: 0o755 });
  const configDir = join(root, 'config');
  mkdirSync(configDir);
  const dataDir = join(root, 'data');
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ host: '127.0.0.1', port: 0, dataDir, accessKey: TEST_ACCESS_KEY }));
  const env: NodeJS.ProcessEnv = { PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: root, TINY_SDD_UI_CONFIG_DIR: configDir, TINYSDD_BIN: bin };
  return { root, env };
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

function parse(stdout: string): unknown {
  return JSON.parse(stdout);
}

function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

after(() => {
  for (const child of children) {
    child.kill('SIGKILL');
  }
});

describe('tiny-sdd-ui project add / list / remove', () => {
  it('works end to end with --json and without a running daemon', async () => {
    const sandbox = makeSandbox();
    const path = makeProjectDir(sandbox.root, 'alpha');
    const added = await cli(sandbox, ['project', 'add', path, '--name', 'Alpha', '--json']);
    assert.equal(added.code, 0);
    const addedJson = parse(added.stdout);
    assert.ok(isRecord(addedJson));
    assert.deepEqual(Object.keys(addedJson), ['ok', 'project']);
    const project = field(addedJson, 'project');
    assert.ok(isRecord(project));

    const listed = parse((await cli(sandbox, ['project', 'list', '--json'])).stdout);
    assert.deepEqual(listed, { ok: true, projects: [{ ...project, available: true }] });

    const human = await cli(sandbox, ['project', 'list']);
    assert.match(human.stdout, /^alpha {2}Alpha {2}\/.*alpha {2}available\n$/);

    const dup = await cli(sandbox, ['project', 'add', path, '--json']);
    assert.equal(dup.code, 1);
    assert.equal(field(field(parse(dup.stdout), 'error'), 'code'), 'PROJECT_ALREADY_REGISTERED');

    const removed = await cli(sandbox, ['project', 'remove', 'alpha', '--json']);
    assert.equal(removed.code, 0);
    assert.deepEqual(parse((await cli(sandbox, ['project', 'list', '--json'])).stdout), { ok: true, projects: [] });
    const gone = await cli(sandbox, ['project', 'remove', 'alpha']);
    assert.equal(gone.code, 1);
    assert.match(gone.stderr, /^tiny-sdd-ui: No registered project has the id "alpha"\.\n$/);
  });

  it('reports an unavailable project in list without removing it', async () => {
    const sandbox = makeSandbox();
    const path = makeProjectDir(sandbox.root, 'beta');
    assert.equal((await cli(sandbox, ['project', 'add', path])).code, 0);
    rmSync(join(path, '.tinysdd'), { recursive: true });
    const listed = await cli(sandbox, ['project', 'list', '--json']);
    assert.equal(listed.code, 0);
    const projects = field(parse(listed.stdout), 'projects');
    assert.ok(Array.isArray(projects));
    const first: unknown = projects.at(0);
    assert.equal(field(first, 'available'), false);
    assert.equal(field(field(first, 'reason'), 'code'), 'PROJECT_NOT_INITIALISED');
  });

  it('rejects wrong usage with exit code 2', async () => {
    const sandbox = makeSandbox();
    for (const args of [['project'], ['project', 'add'], ['project', 'remove', 'a', '--name', 'x'], ['project', 'list', 'extra'], ['stop', '--name', 'x']]) {
      assert.equal((await cli(sandbox, args)).code, 2, args.join(' '));
    }
  });
});

describe('daemon start', () => {
  it('logs one line per unavailable project and keeps the entry', async () => {
    const sandbox = makeSandbox();
    const good = makeProjectDir(sandbox.root, 'good');
    const flaky = makeProjectDir(sandbox.root, 'flaky');
    assert.equal((await cli(sandbox, ['project', 'add', good])).code, 0);
    assert.equal((await cli(sandbox, ['project', 'add', flaky])).code, 0);
    rmSync(join(flaky, '.tinysdd'), { recursive: true });

    const child = spawn(process.execPath, [BIN, 'start'], { env: sandbox.env, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child);
    const output = await new Promise<string>((resolve, reject) => {
      let text = '';
      child.stdout.on('data', (chunk: Buffer) => {
        text += chunk.toString();
        if (text.includes('listening on')) {
          resolve(text);
        }
      });
      child.once('exit', () => {
        reject(new Error(`daemon exited early: ${text}`));
      });
    });
    const lines = output.split('\n').filter((line) => line.includes('unavailable'));
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? '', /^project flaky \(.*flaky\) unavailable: PROJECT_NOT_INITIALISED: /);
    const listed = parse((await cli(sandbox, ['project', 'list', '--json'])).stdout);
    const projects = field(listed, 'projects');
    assert.ok(Array.isArray(projects));
    assert.equal(projects.length, 2);
    child.kill('SIGTERM');
  });
});
