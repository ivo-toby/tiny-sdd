import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { addTask, approveTask, initProject } from '../src/controller.mjs';
import { checkRunnerAvailable } from '../src/check-runner.mjs';

const exec = promisify(execFile);
// Project roots may not resolve through a symlink, and tmpdir() does on macOS
// (/var -> /private/var), so temp dirs are built from the real path.
const canonicalTmpdir = await realpath(tmpdir());
const cli = new URL('../bin/tinysdd.mjs', import.meta.url);

async function project() {
  const root = await mkdtemp(join(canonicalTmpdir, 'tinysdd-launch-cli-'));
  await mkdir(join(root, 'docs'), { recursive: true });
  await writeFile(join(root, 'docs', 'brief.md'), '# Brief\n');
  await initProject(root);
  return root;
}

async function configuredCheckWorker({ dependencyMounts = [] } = {}) {
  const root = await project();
  const agentDir = await mkdtemp(join(canonicalTmpdir, 'tinysdd-launch-agent-'));
  try {
    await mkdir(join(root, '.tinysdd', 'tasks'), { recursive: true });
    await writeFile(join(root, '.tinysdd', 'tasks', 'one.checks.json'), JSON.stringify({
      schemaVersion: 1,
      dependencyMounts,
      checks: [{ id: 'unit', argv: ['node', '--test', 't.test.mjs'], timeoutMs: 1000 }],
    }));
    await addTask(root, { id: 'one', brief: 'docs/brief.md', checks: '.tinysdd/tasks/one.checks.json', allow: ['src/new-file.ts'] });
    await approveTask(root, { id: 'one', by: 'operator', reason: 'checked declared checks' });
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({
      providers: { titan: { api: 'openai-completions', baseUrl: 'http://127.0.0.1:9/v1', models: [{ id: 'qwen-bare', reasoning: false }] } },
    }));
    await writeFile(join(root, '.tinysdd', 'config.json'), JSON.stringify({
      schemaVersion: 1,
      defaultWorker: 'qwen',
      workers: { qwen: { type: 'pi', provider: 'titan', model: 'qwen-bare' } },
    }));
    return { root, agentDir };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    await rm(agentDir, { recursive: true, force: true });
    throw error;
  }
}

test('worker status rejects an unknown launch without creating controller state', async () => {
  const root = await project();
  try {
    await assert.rejects(
      exec(process.execPath, [cli.pathname, '--json', '--project', root, 'worker', 'status', '--id', 'launch-00000000-0000-0000-0000-000000000000']),
      (error) => {
        const result = JSON.parse(error.stdout);
        assert.equal(result.ok, false);
        assert.equal(result.error.code, 'LAUNCH_NOT_FOUND');
        return true;
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('worker status rejects malformed launch identifiers before reading a path', async () => {
  const root = await project();
  try {
    await assert.rejects(
      exec(process.execPath, [cli.pathname, '--json', '--project', root, 'worker', 'status', '--id', '../outside']),
      (error) => {
        const result = JSON.parse(error.stdout);
        assert.equal(result.ok, false);
        assert.equal(result.error.code, 'INVALID_LAUNCH_ID');
        return true;
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('worker status reports current state at data.status, not in the launch snapshot', async () => {
  const root = await project();
  const id = 'launch-11111111-2222-3333-4444-555555555555';
  try {
    const directory = join(root, '.tinysdd', 'launches', id);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'request.json'), JSON.stringify({ schemaVersion: 1, id, taskId: 'one', worker: 'qwen', status: 'running', pid: 0 }));
    const pending = JSON.parse((await exec(process.execPath, [cli.pathname, '--json', '--project', root, 'worker', 'status', '--id', id])).stdout);
    assert.equal(pending.data.status, 'interrupted');
    await writeFile(join(directory, 'result.json'), JSON.stringify({ ok: true, data: { outcome: 'completed' } }));
    const { stdout } = await exec(process.execPath, [cli.pathname, '--json', '--project', root, 'worker', 'status', '--id', id]);
    const finished = JSON.parse(stdout);
    assert.equal(finished.data.status, 'finished');
    assert.equal(finished.data.request.launchStatus, 'running');
    assert.equal(Object.hasOwn(finished.data.request, 'status'), false);
    assert.doesNotMatch(stdout, /"status":"running"/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('worker start fails before detaching when Pi cannot honor the thinking request', async () => {
  const root = await project();
  const agentDir = await mkdtemp(join(canonicalTmpdir, 'tinysdd-launch-agent-'));
  try {
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({
      providers: { titan: { api: 'openai-completions', baseUrl: 'http://127.0.0.1:9/v1', models: [{ id: 'qwen-bare', reasoning: false }] } },
    }));
    await mkdir(join(root, 'profiles'), { recursive: true });
    await writeFile(join(root, 'profiles', 'high.json'), JSON.stringify({ schemaVersion: 1, id: 'high', runtime: { thinking: 'high' } }));
    await writeFile(join(root, '.tinysdd', 'config.json'), JSON.stringify({
      schemaVersion: 1,
      defaultWorker: 'qwen',
      workers: { qwen: { type: 'pi', provider: 'titan', model: 'qwen-bare', profile: 'profiles/high.json' } },
    }));
    await assert.rejects(
      exec(process.execPath, [cli.pathname, '--json', '--project', root, 'worker', 'start', '--task', 'one'], { env: { ...process.env, PI_CODING_AGENT_DIR: agentDir } }),
      (error) => {
        const result = JSON.parse(error.stdout);
        assert.equal(result.error.code, 'WORKER_PREFLIGHT_FAILED');
        assert.match(result.error.message, /thinking "high" was requested but cannot be sent/u);
        assert.match(result.error.details.warnings.join('\n'), /no maxTokens/u);
        return true;
      },
    );
    await assert.rejects(readdir(join(root, '.tinysdd', 'launches')), { code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('worker start refuses a missing dependency mount before it writes a launch', { skip: checkRunnerAvailable().available ? false : 'requires an available check runner' }, async () => {
  const { root, agentDir } = await configuredCheckWorker({ dependencyMounts: ['node_modules'] });
  try {
    await assert.rejects(
      exec(process.execPath, [cli.pathname, '--json', '--project', root, 'worker', 'start', '--task', 'one'], {
        env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
      }),
      (error) => {
        const result = JSON.parse(error.stdout);
        assert.equal(result.ok, false);
        assert.equal(result.error.code, 'DEPENDENCY_MOUNT_MISSING');
        assert.deepEqual(result.error.details.missing, ['node_modules']);
        return true;
      },
    );
    await assert.rejects(readdir(join(root, '.tinysdd', 'launches')), { code: 'ENOENT' });
    const runs = await readdir(join(root, '.tinysdd', 'runs')).catch((error) => {
      if (error?.code === 'ENOENT') return [];
      throw error;
    });
    // controller.json is the state file; a run would add a directory beside it.
    assert.deepEqual(runs.filter((name) => name !== 'controller.json'), []);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('worker start reports an unavailable declared runner once on stderr in JSON mode', { skip: checkRunnerAvailable().available ? 'requires an unavailable check runner' : false }, async () => {
  const { root, agentDir } = await configuredCheckWorker();
  let launch;
  try {
    const completed = await exec(process.execPath, [cli.pathname, '--json', '--project', root, 'worker', 'start', '--task', 'one'], {
      env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
    });
    const result = JSON.parse(completed.stdout);
    launch = result.data;
    assert.equal(result.ok, true);
    assert.equal(result.data.warnings.length, 2);
    assert.match(result.data.warnings[0], /^run_checks unavailable: /u);
    assert.match(result.data.warnings[1], /^qualification unqualified: /u);
    assert.equal((completed.stderr.match(/run_checks unavailable/g) ?? []).length, 1);
    assert.match(completed.stderr, /^Warning: run_checks unavailable: .+$/mu);
  } finally {
    if (launch?.pid) {
      try { process.kill(launch.pid, 'SIGTERM'); } catch { /* launcher may have exited */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
      try { process.kill(launch.pid, 'SIGKILL'); } catch { /* launcher may have exited */ }
    }
    await rm(root, { recursive: true, force: true });
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('enforced qualification refuses before creating a detached launch', async () => {
  const { root, agentDir } = await configuredCheckWorker();
  try {
    await writeFile(join(root, '.tinysdd', 'config.json'), JSON.stringify({
      schemaVersion: 1,
      defaultWorker: 'qwen',
      qualification: { mode: 'enforce', suite: 'missing-suite' },
      workers: { qwen: { type: 'pi', provider: 'titan', model: 'qwen-bare' } },
    }));
    await assert.rejects(
      exec(process.execPath, [cli.pathname, '--json', '--project', root, 'worker', 'start', '--task', 'one'], {
        env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
      }),
      (error) => {
        const result = JSON.parse(error.stdout);
        assert.equal(result.error.code, 'MODEL_NOT_QUALIFIED');
        assert.match(result.error.details.qualification.warnings[0], /current qualification suite is unavailable/u);
        return true;
      },
    );
    await assert.rejects(readdir(join(root, '.tinysdd', 'launches')), { code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('worker run reports enforced qualification refusal on stderr without starting a worker', async () => {
  const { root, agentDir } = await configuredCheckWorker();
  try {
    await writeFile(join(root, '.tinysdd', 'config.json'), JSON.stringify({
      schemaVersion: 1,
      defaultWorker: 'qwen',
      qualification: { mode: 'enforce', suite: 'missing-suite' },
      workers: { qwen: { type: 'pi', provider: 'titan', model: 'qwen-bare' } },
    }));
    await assert.rejects(
      exec(process.execPath, [cli.pathname, '--json', '--project', root, 'worker', 'run', '--task', 'one'], {
        env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
      }),
      (error) => {
        const lines = error.stdout.trim().split('\n');
        assert.equal(lines.length, 1);
        const result = JSON.parse(lines[0]);
        assert.equal(result.error.code, 'MODEL_NOT_QUALIFIED');
        assert.match(error.stderr, /current qualification suite is unavailable/u);
        return true;
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('worker run reports an unavailable declared runner once on stderr in JSON mode', { skip: checkRunnerAvailable().available ? 'requires an unavailable check runner' : false }, async () => {
  const { root, agentDir } = await configuredCheckWorker();
  try {
    await assert.rejects(
      exec(process.execPath, [cli.pathname, '--json', '--project', root, 'worker', 'run', '--task', 'one'], {
        env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
      }),
      (error) => {
        const result = JSON.parse(error.stdout);
        assert.equal(result.warnings.length, 1);
        assert.match(result.warnings[0], /^run_checks unavailable: /u);
        assert.equal((error.stderr.match(/run_checks unavailable/g) ?? []).length, 1);
        assert.match(error.stderr, /^Warning: run_checks unavailable: .+$/mu);
        return true;
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(agentDir, { recursive: true, force: true });
  }
});

// Stand-in for src/worker-launcher.mjs. It must keep that file name: `worker
// stop` only signals a process whose argv names worker-launcher.mjs and this
// launch's directory.
const FAKE_LAUNCHER = `
import { appendFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const directory = process.argv[5];
const delayMs = Number(process.env.FAKE_LAUNCHER_DELAY_MS ?? 0);
process.on('SIGTERM', () => {
  appendFileSync(process.env.FAKE_LAUNCHER_SIGNALS, 'x');
  setTimeout(() => {
    const temporary = join(directory, '.result.tmp');
    writeFileSync(temporary, JSON.stringify({ ok: false, error: { code: 'WORKER_STOPPED', message: 'stopped' }, data: { outcome: 'stopped' } }));
    renameSync(temporary, join(directory, 'result.json'));
    process.exit(0);
  }, delayMs);
});
writeFileSync(process.env.FAKE_LAUNCHER_READY, '');
setInterval(() => {}, 1000);
`;

// `worker stop` verifies a live launcher through /proc, so it can only get past
// that check on Linux. Stops that return earlier (finished, dead pid, bad
// arguments) run everywhere.
const LINUX_ONLY_STOP = process.platform !== 'linux' && 'worker stop needs Linux /proc';

const LAUNCH_ID = 'launch-11111111-2222-3333-4444-555555555555';

async function waitFor(check, label) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function exists(path) {
  return stat(path).then(() => true, () => false);
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function launchDirectory(root, id = LAUNCH_ID) {
  const directory = join(await realpath(root), '.tinysdd', 'launches', id);
  await mkdir(directory, { recursive: true });
  return directory;
}

async function writeRequest(directory, pid, id = LAUNCH_ID) {
  await writeFile(join(directory, 'request.json'), JSON.stringify({ schemaVersion: 1, id, taskId: 'one', worker: 'qwen', status: 'running', pid }));
}

// A launch directory whose request.json names `pid`.
async function launch(root, pid, id = LAUNCH_ID) {
  const directory = await launchDirectory(root, id);
  await writeRequest(directory, pid, id);
  return directory;
}

// Starts the fake launcher with the argv `worker start` would give the real one.
async function startFakeLauncher(root, directory, { delayMs = 0 } = {}) {
  const helperDirectory = await mkdtemp(join(canonicalTmpdir, 'tinysdd-fake-launcher-'));
  const script = join(helperDirectory, 'worker-launcher.mjs');
  const ready = join(helperDirectory, 'ready');
  const signals = join(helperDirectory, 'signals');
  await writeFile(script, FAKE_LAUNCHER);
  await writeFile(signals, '');
  const child = spawn(process.execPath, [script, await realpath(root), 'one', 'qwen', directory], {
    stdio: 'ignore',
    env: { ...process.env, FAKE_LAUNCHER_DELAY_MS: String(delayMs), FAKE_LAUNCHER_READY: ready, FAKE_LAUNCHER_SIGNALS: signals },
  });
  await waitFor(() => exists(ready), 'the fake launcher to install its SIGTERM handler');
  return {
    pid: child.pid,
    signals: () => readFile(signals, 'utf8'),
    async dispose() {
      child.kill('SIGKILL');
      await rm(helperDirectory, { recursive: true, force: true });
    },
  };
}

function sleeper() {
  return spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore' });
}

function worker(root, ...args) {
  return exec(process.execPath, [cli.pathname, '--project', root, 'worker', ...args]);
}

async function workerJson(root, ...args) {
  return JSON.parse((await worker(root, '--json', ...args)).stdout);
}

test('worker stop signals the launcher and returns its finalized result', { skip: LINUX_ONLY_STOP }, async () => {
  const root = await project();
  let fake;
  try {
    const directory = await launchDirectory(root);
    fake = await startFakeLauncher(root, directory);
    await writeRequest(directory, fake.pid);
    const stopped = (await workerJson(root, 'stop', '--id', LAUNCH_ID)).data;
    assert.equal(stopped.status, 'finished');
    assert.equal(stopped.stopRequested, true);
    assert.equal(stopped.request.launchStatus, 'running');
    assert.equal(stopped.result.error.code, 'WORKER_STOPPED');
    assert.equal(stopped.result.data.outcome, 'stopped');
    const stop = JSON.parse(await readFile(join(directory, 'stop.json'), 'utf8'));
    assert.deepEqual(Object.keys(stop), ['schemaVersion', 'id', 'requestedAt']);
    assert.equal(stop.schemaVersion, 1);
    assert.equal(stop.id, LAUNCH_ID);
    assert.ok(!Number.isNaN(Date.parse(stop.requestedAt)));
    const status = (await workerJson(root, 'status', '--id', LAUNCH_ID)).data;
    assert.equal(status.status, 'finished');
    assert.equal(status.stopRequestedAt, stop.requestedAt);
  } finally {
    await fake?.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('worker stop reports stopping when the launcher is still finalizing, and never signals twice', { skip: LINUX_ONLY_STOP }, async () => {
  const root = await project();
  let fake;
  try {
    const directory = await launchDirectory(root);
    fake = await startFakeLauncher(root, directory, { delayMs: 1500 });
    await writeRequest(directory, fake.pid);
    const before = (await workerJson(root, 'status', '--id', LAUNCH_ID)).data;
    assert.equal(before.status, 'running');
    assert.equal(Object.hasOwn(before, 'stopRequestedAt'), false);
    const stopping = (await workerJson(root, 'stop', '--id', LAUNCH_ID, '--wait-ms', '200')).data;
    assert.equal(stopping.status, 'stopping');
    assert.equal(stopping.stopRequested, true);
    assert.equal(stopping.statusCommand, `tinysdd worker status --id ${LAUNCH_ID}`);
    assert.equal(Object.hasOwn(stopping, 'result'), false);
    const status = (await workerJson(root, 'status', '--id', LAUNCH_ID)).data;
    assert.equal(status.status, 'stopping');
    assert.equal(typeof status.stopRequestedAt, 'string');
    // A second stop only waits: a second SIGTERM would kill the real launcher
    // (its handler is once-only) before it finalizes.
    const human = (await worker(root, 'stop', '--id', LAUNCH_ID, '--wait-ms', '200')).stdout;
    assert.equal(human, `Launch ${LAUNCH_ID}: stopping; poll: tinysdd worker status --id ${LAUNCH_ID}\n`);
    assert.equal(await fake.signals(), 'x');
    await waitFor(async () => (await workerJson(root, 'status', '--id', LAUNCH_ID)).data.status === 'finished', 'the delayed result');
    const finished = (await workerJson(root, 'status', '--id', LAUNCH_ID)).data;
    assert.equal(finished.stopRequestedAt, status.stopRequestedAt);
    assert.equal(finished.result.data.outcome, 'stopped');
    assert.equal(await fake.signals(), 'x');
  } finally {
    await fake?.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('worker stop refuses to signal a live process that is not this launch\'s launcher', { skip: LINUX_ONLY_STOP }, async () => {
  const root = await project();
  const other = sleeper();
  let lookalike;
  try {
    const directory = await launch(root, other.pid);
    await assert.rejects(worker(root, '--json', 'stop', '--id', LAUNCH_ID), (error) => {
      const result = JSON.parse(error.stdout);
      assert.equal(result.ok, false);
      assert.equal(result.error.code, 'LAUNCH_NOT_OURS');
      return true;
    });
    assert.ok(alive(other.pid));
    assert.equal(await exists(join(directory, 'stop.json')), false);
    // A real launcher, but of another launch: the directory argument must match too.
    const otherId = 'launch-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const otherDirectory = await launchDirectory(root, otherId);
    lookalike = await startFakeLauncher(root, otherDirectory);
    await writeRequest(directory, lookalike.pid);
    await assert.rejects(worker(root, '--json', 'stop', '--id', LAUNCH_ID), (error) => {
      assert.equal(JSON.parse(error.stdout).error.code, 'LAUNCH_NOT_OURS');
      return true;
    });
    assert.ok(alive(lookalike.pid));
    assert.equal(await lookalike.signals(), '');
    assert.equal(await exists(join(directory, 'stop.json')), false);
  } finally {
    other.kill('SIGKILL');
    await lookalike?.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('worker status of a run that stopped at a limit names the command that continues from its candidate', async () => {
  const root = await project();
  const id = 'launch-22222222-3333-4444-5555-666666666666';
  const runId = 'worker-2026-01-01T00-00-00-000Z-abcd';
  try {
    const directory = join(root, '.tinysdd', 'launches', id);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'request.json'), JSON.stringify({ schemaVersion: 1, id, taskId: 'one', worker: 'qwen', status: 'running', pid: 0 }));
    const data = { outcome: 'no_progress', runId, changedPaths: [{ path: 'src/a.txt', change: 'modified' }], scopeViolations: [] };
    await writeFile(join(directory, 'result.json'), JSON.stringify({ ok: false, error: { code: 'WORKER_FAILED', message: 'x' }, data }));
    const { stdout } = await exec(process.execPath, [cli.pathname, '--json', '--project', root, 'worker', 'status', '--id', id]);
    assert.equal(JSON.parse(stdout).data.continueWith, `tinysdd worker start --task one --worker qwen --base-run ${runId}`);
    const human = (await exec(process.execPath, [cli.pathname, '--project', root, 'worker', 'status', '--id', id])).stdout;
    assert.equal(human, `Continue from the candidate: tinysdd worker start --task one --worker qwen --base-run ${runId}\n`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('worker status and worker stop name the profile and project a finished launch was started with (#299)', async () => {
  const root = await project();
  const id = 'launch-44444444-5555-6666-7777-888888888888';
  const runId = 'worker-2026-01-01T00-00-00-000Z-prof';
  try {
    const directory = join(root, '.tinysdd', 'launches', id);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'request.json'), JSON.stringify({ schemaVersion: 1, id, taskId: 'one', worker: 'qwen', profile: 'gemma-v1', project: root, status: 'running', pid: 0 }));
    const data = { outcome: 'timeout', runId, changedPaths: [{ path: 'src/a.txt', change: 'modified' }], scopeViolations: [] };
    await writeFile(join(directory, 'result.json'), JSON.stringify({ ok: false, error: { code: 'WORKER_FAILED', message: 'x' }, data }));
    const expected = `tinysdd worker start --task one --worker qwen --profile gemma-v1 --project ${root} --base-run ${runId}`;
    const status = JSON.parse((await exec(process.execPath, [cli.pathname, '--json', '--project', root, 'worker', 'status', '--id', id])).stdout).data;
    assert.equal(status.continueWith, expected);
    const stopped = JSON.parse((await exec(process.execPath, [cli.pathname, '--json', '--project', root, 'worker', 'stop', '--id', id])).stdout).data;
    assert.equal(stopped.status, 'finished');
    assert.equal(stopped.continueWith, expected);
    const human = (await exec(process.execPath, [cli.pathname, '--project', root, 'worker', 'stop', '--id', id])).stdout;
    assert.match(human, new RegExp(`^Continue from the candidate: ${expected.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}$`, 'mu'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a config problem after a run finished does not hide the run: status and stop keep its result and say the command is unknown (#299)', async () => {
  const root = await project();
  const id = 'launch-55555555-6666-7777-8888-999999999999';
  try {
    const directory = join(root, '.tinysdd', 'launches', id);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'request.json'), JSON.stringify({ schemaVersion: 1, id, taskId: 'one', worker: 'qwen', status: 'running', pid: 0 }));
    const data = { outcome: 'timeout', runId: 'worker-2026-01-01T00-00-00-000Z-cfg', changedPaths: [{ path: 'src/a.txt', change: 'modified' }], scopeViolations: [] };
    await writeFile(join(directory, 'result.json'), JSON.stringify({ ok: false, error: { code: 'WORKER_FAILED', message: 'x' }, data }));
    await writeFile(join(root, '.tinysdd', 'config.json'), JSON.stringify({ schemaVersion: 1, defaultWorker: 'qwen', workers: { qwen: { type: 'pi', provider: 'titan', model: 'm', limits: { timeoutMs: 0 } } } }));
    const status = JSON.parse((await exec(process.execPath, [cli.pathname, '--json', '--project', root, 'worker', 'status', '--id', id])).stdout);
    assert.equal(status.ok, true, JSON.stringify(status));
    assert.equal(status.data.status, 'finished');
    assert.equal(status.data.result.data.runId, 'worker-2026-01-01T00-00-00-000Z-cfg');
    assert.equal(status.data.continueWith, null);
    assert.equal(status.data.continueError.code, 'CONFIG_INVALID');
    const stopped = JSON.parse((await exec(process.execPath, [cli.pathname, '--json', '--project', root, 'worker', 'stop', '--id', id])).stdout);
    assert.equal(stopped.ok, true, JSON.stringify(stopped));
    assert.equal(stopped.data.result.data.runId, 'worker-2026-01-01T00-00-00-000Z-cfg');
    const human = (await exec(process.execPath, [cli.pathname, '--project', root, 'worker', 'status', '--id', id])).stdout;
    assert.match(human, /^The continue command could not be decided: CONFIG_INVALID:/mu);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('worker status of a limit-stopped run with no changes says a fresh start is needed, and gives no command', async () => {
  const root = await project();
  const id = 'launch-33333333-4444-5555-6666-777777777777';
  try {
    const directory = join(root, '.tinysdd', 'launches', id);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'request.json'), JSON.stringify({ schemaVersion: 1, id, taskId: 'one', worker: 'qwen', status: 'running', pid: 0 }));
    const data = { outcome: 'timeout', runId: 'worker-2026-01-01T00-00-00-000Z-none', changedPaths: [], scopeViolations: [] };
    await writeFile(join(directory, 'result.json'), JSON.stringify({ ok: false, error: { code: 'WORKER_FAILED', message: 'x' }, data }));
    const finished = JSON.parse((await exec(process.execPath, [cli.pathname, '--json', '--project', root, 'worker', 'status', '--id', id])).stdout).data;
    assert.equal(finished.continueWith, null);
    assert.equal(finished.continueNote, 'the run changed no files, so there is nothing to continue from');
    const human = (await exec(process.execPath, [cli.pathname, '--project', root, 'worker', 'status', '--id', id])).stdout;
    assert.match(human, /^A fresh start is needed: the run changed no files/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('worker stop on a finished launch returns its result without signaling anything', async () => {
  const root = await project();
  const other = sleeper();
  try {
    const directory = await launch(root, other.pid);
    await writeFile(join(directory, 'result.json'), JSON.stringify({ ok: true, data: { outcome: 'completed' } }));
    const finished = (await workerJson(root, 'stop', '--id', LAUNCH_ID)).data;
    assert.equal(finished.status, 'finished');
    assert.equal(finished.stopRequested, false);
    assert.equal(finished.result.data.outcome, 'completed');
    assert.ok(alive(other.pid));
    assert.equal(await exists(join(directory, 'stop.json')), false);
    const human = (await worker(root, 'stop', '--id', LAUNCH_ID)).stdout;
    assert.equal(human, `Launch ${LAUNCH_ID}: finished (outcome completed)\n`);
  } finally {
    other.kill('SIGKILL');
    await rm(root, { recursive: true, force: true });
  }
});

test('worker stop on a launch whose process is gone reports interrupted', async () => {
  const root = await project();
  try {
    const gone = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    await new Promise((resolve) => gone.once('exit', resolve));
    const directory = await launch(root, gone.pid);
    const interrupted = (await workerJson(root, 'stop', '--id', LAUNCH_ID)).data;
    assert.equal(interrupted.status, 'interrupted');
    assert.equal(interrupted.stopRequested, false);
    assert.equal(Object.hasOwn(interrupted, 'result'), false);
    assert.equal(await exists(join(directory, 'stop.json')), false);
    assert.equal((await worker(root, 'stop', '--id', LAUNCH_ID)).stdout, `Launch ${LAUNCH_ID}: interrupted\n`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('worker stop validates its launch id and --wait-ms before signaling', async () => {
  const root = await project();
  try {
    await assert.rejects(worker(root, '--json', 'stop', '--id', 'launch-00000000-0000-0000-0000-000000000000'), (error) => {
      assert.equal(JSON.parse(error.stdout).error.code, 'LAUNCH_NOT_FOUND');
      return true;
    });
    await assert.rejects(worker(root, '--json', 'stop', '--id', '../outside'), (error) => {
      assert.equal(JSON.parse(error.stdout).error.code, 'INVALID_LAUNCH_ID');
      return true;
    });
    for (const waitMs of ['-1', '1.5', 'soon', '600001']) {
      await assert.rejects(worker(root, '--json', 'stop', '--id', LAUNCH_ID, '--wait-ms', waitMs), (error) => {
        assert.equal(JSON.parse(error.stdout).error.code, 'INVALID_ARGUMENT');
        return true;
      });
    }
    const directory = await launch(root, 0);
    await writeFile(join(directory, 'result.json'), JSON.stringify({ ok: true, data: { outcome: 'completed' } }));
    for (const waitMs of ['0', '600000']) {
      assert.equal((await workerJson(root, 'stop', '--id', LAUNCH_ID, '--wait-ms', waitMs)).data.status, 'finished');
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
