import test from 'node:test';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const CLI = fileURLToPath(new URL('../bin/tinysdd.mjs', import.meta.url));
const canonicalTmpdir = await realpath(tmpdir());
const LAUNCH_ID = 'launch-00000000-0000-4000-8000-000000000001';

function profile(id, route, status = 'baseline') {
  return {
    schemaVersion: 1,
    id,
    status,
    model: { route, contextWindow: 64000, parallel: 2 },
    runtime: { thinking: 'medium', reasoning: true },
    limits: { timeoutMs: 600000 },
    responseBudget: { maxTokens: 16384 },
    instructions: '',
    benchmarks: [],
  };
}

async function sandbox(bundled = []) {
  const root = await mkdtemp(join(canonicalTmpdir, 'tinysdd-worker-config-'));
  const project = join(root, 'project');
  const bundledDir = join(root, 'bundled');
  await mkdir(join(project, 'docs'), { recursive: true });
  await mkdir(bundledDir, { recursive: true });
  await writeFile(join(project, 'docs', 'brief.md'), '# Brief\n');
  for (const entry of bundled) await writeFile(join(bundledDir, `${entry.id}.json`), JSON.stringify(entry));
  const env = { ...process.env, TINYSDD_CONFIG_DIR: join(root, 'config'), TINYSDD_BUNDLED_PROFILES_DIR: bundledDir };
  async function run(args) {
    try {
      const { stdout, stderr } = await exec(process.execPath, [CLI, '--project', project, ...args], { env });
      return { stdout, stderr, code: 0 };
    } catch (error) {
      return { stdout: error.stdout, stderr: error.stderr, code: error.code };
    }
  }
  async function cli(...args) {
    const result = await run(['--json', ...args]);
    return { ...JSON.parse(result.stdout), code: result.code, stderr: result.stderr };
  }
  const configPath = join(project, '.tinysdd', 'config.json');
  const launchers = [];
  return {
    root, project, cli, run, configPath, launchers,
    config: async () => JSON.parse(await readFile(configPath, 'utf8')),
    rawConfig: () => readFile(configPath, 'utf8'),
    cleanup: async () => {
      for (const child of launchers) child.kill();
      await rm(root, { recursive: true, force: true });
    },
  };
}

async function twoWorkers(box) {
  assert.equal((await box.cli('init', '--worker', 'coder', '--provider', 'homelab', '--model', 'titan/gemma')).ok, true);
  assert.equal((await box.cli('worker', 'set', '--worker', 'second', '--provider', 'homelab', '--model', 'titan/qwen')).ok, true);
}

async function addApprovedTask(box, id, worker) {
  const added = await box.cli('task', 'add', '--id', id, '--brief', 'docs/brief.md', '--allow', 'src/a.mjs', ...(worker ? ['--worker', worker] : []));
  assert.equal(added.ok, true, JSON.stringify(added));
  const approved = await box.cli('task', 'approve', '--id', id, '--by', 'op', '--reason', 'fine');
  assert.equal(approved.ok, true, JSON.stringify(approved));
}

// A launch whose request names a live launcher: a stand-in process whose argv
// is worker-launcher.mjs <launch directory>, as the real launcher's is.
async function fakeLaunch(box, worker, extra = {}) {
  const dir = join(box.project, '.tinysdd', 'launches', LAUNCH_ID);
  await mkdir(dir, { recursive: true });
  const script = join(box.root, 'worker-launcher.mjs');
  await writeFile(script, 'setInterval(() => {}, 1000);\n');
  const child = spawn(process.execPath, [script, dir], { stdio: 'ignore' });
  box.launchers.push(child);
  await writeFile(join(dir, 'request.json'), JSON.stringify({ schemaVersion: 1, id: LAUNCH_ID, taskId: 't1', worker, requestedAt: new Date().toISOString(), status: 'running', pid: child.pid, ...extra }));
  return dir;
}

test('worker set creates the first worker of a project without one and makes it the default', async () => {
  const box = await sandbox([profile('gemma-v1', 'titan/gemma')]);
  try {
    assert.equal((await box.cli('init')).ok, true);
    const result = await box.cli('worker', 'set', '--worker', 'coder', '--provider', 'homelab', '--model', 'titan/gemma');
    assert.equal(result.ok, true);
    assert.equal(result.data.created, true);
    assert.equal(result.data.defaultWorker, 'coder');
    assert.equal(result.data.profile.id, 'gemma-v1');
    assert.equal(result.data.profile.selectedBy, 'route');
    assert.equal(result.data.profile.measured, true);
    assert.deepEqual(result.data.config.workers.coder, { type: 'pi', provider: 'homelab', model: 'titan/gemma', profile: 'gemma-v1' });
    assert.deepEqual(await box.config(), result.data.config);
    assert.equal((await box.cli('config', 'validate')).ok, true);
  } finally {
    await box.cleanup();
  }
});

test('worker set changes the model, takes the profile of the new route and keeps other keys', async () => {
  const box = await sandbox([profile('gemma-v1', 'titan/gemma'), profile('qwen-v1', 'titan/qwen')]);
  try {
    await box.cli('init', '--worker', 'coder', '--provider', 'homelab', '--model', 'titan/gemma');
    const document = await box.config();
    document.workers.coder.limits = { timeoutMs: 120000 };
    document.semanticGate = { mode: 'off' };
    await writeFile(box.configPath, `${JSON.stringify(document, null, 2)}\n`);
    const result = await box.cli('worker', 'set', '--worker', 'coder', '--model', 'titan/qwen');
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.data.created, false);
    assert.equal(result.data.changed, true);
    assert.deepEqual(result.data.previous, { type: 'pi', provider: 'homelab', model: 'titan/gemma', profile: 'gemma-v1', limits: { timeoutMs: 120000 } });
    assert.equal(result.data.profile.id, 'qwen-v1');
    assert.equal(result.data.profile.previous, 'gemma-v1');
    const after = await box.config();
    assert.equal(after.workers.coder.model, 'titan/qwen');
    assert.equal(after.workers.coder.profile, 'qwen-v1');
    assert.equal(after.workers.coder.provider, 'homelab');
    assert.deepEqual(after.workers.coder.limits, { timeoutMs: 120000 });
    assert.deepEqual(after.semanticGate, { mode: 'off' });
  } finally {
    await box.cleanup();
  }
});

test('a model without a profile drops the old profile, says so and invents no settings', async () => {
  const box = await sandbox([profile('gemma-v1', 'titan/gemma')]);
  try {
    await box.cli('init', '--worker', 'coder', '--provider', 'homelab', '--model', 'titan/gemma');
    const result = await box.cli('worker', 'set', '--worker', 'coder', '--model', 'titan/unmeasured');
    assert.equal(result.ok, true);
    assert.deepEqual(result.data.profile, { selectedBy: 'none', status: null, measured: false, previous: 'gemma-v1' });
    assert.match(result.data.warnings.join('\n'), /no profile matches model titan\/unmeasured/u);
    assert.match(result.data.warnings.join('\n'), /profiles new/u);
    assert.deepEqual((await box.config()).workers.coder, { type: 'pi', provider: 'homelab', model: 'titan/unmeasured' });
  } finally {
    await box.cleanup();
  }
});

test('worker set without a new model keeps the profile and reports its state', async () => {
  const box = await sandbox([profile('gemma-v1', 'titan/gemma', 'proposed')]);
  try {
    await box.cli('init', '--worker', 'coder', '--provider', 'homelab', '--model', 'titan/gemma');
    const result = await box.cli('worker', 'set', '--worker', 'coder', '--provider', 'other');
    assert.equal(result.ok, true);
    assert.equal(result.data.profile.selectedBy, 'config');
    assert.equal(result.data.profile.status, 'proposed');
    assert.equal(result.data.profile.measured, false);
    assert.equal((await box.config()).workers.coder.profile, 'gemma-v1');
    const same = await box.cli('worker', 'set', '--worker', 'coder', '--provider', 'other');
    assert.equal(same.data.changed, false);
  } finally {
    await box.cleanup();
  }
});

test('worker set refuses to guess between profiles and an unknown or foreign profile, and writes nothing', async () => {
  const box = await sandbox([profile('a-v1', 'titan/gemma'), profile('b-v1', 'titan/gemma'), profile('q-v1', 'titan/qwen')]);
  try {
    await box.cli('init', '--worker', 'coder', '--provider', 'homelab', '--model', 'titan/qwen');
    const before = await box.rawConfig();
    const ambiguous = await box.cli('worker', 'set', '--worker', 'coder', '--model', 'titan/gemma');
    assert.equal(ambiguous.error.code, 'PROFILE_MATCH_AMBIGUOUS');
    assert.deepEqual(ambiguous.error.details.candidates, ['a-v1', 'b-v1']);
    const foreign = await box.cli('worker', 'set', '--worker', 'coder', '--profile', 'a-v1');
    assert.equal(foreign.error.code, 'PROFILE_ROUTE_MISMATCH');
    const unknown = await box.cli('worker', 'set', '--worker', 'coder', '--profile', 'nope-v1');
    assert.equal(unknown.ok, false);
    assert.equal(await box.rawConfig(), before);
    const picked = await box.cli('worker', 'set', '--worker', 'coder', '--model', 'titan/gemma', '--profile', 'b-v1');
    assert.equal(picked.ok, true);
    assert.equal(picked.data.profile.selectedBy, 'argument');
  } finally {
    await box.cleanup();
  }
});

test('worker set argument errors', async () => {
  const box = await sandbox();
  try {
    await box.cli('init');
    assert.equal((await box.cli('worker', 'set', '--worker', 'coder', '--model', 'm')).error.code, 'INVALID_ARGUMENT');
    await box.cli('worker', 'set', '--worker', 'coder', '--provider', 'p', '--model', 'm');
    assert.equal((await box.cli('worker', 'set', '--worker', 'coder')).error.code, 'INVALID_ARGUMENT');
    assert.equal((await box.cli('worker', 'set', '--worker', 'Bad Name', '--provider', 'p', '--model', 'm')).error.code, 'INVALID_TASK_ID');
    const missing = await box.run(['--json', 'worker', 'set', '--provider', 'p']);
    assert.notEqual(missing.code, 0);
    assert.match(missing.stdout, /--worker requires a value/u);
  } finally {
    await box.cleanup();
  }
});

test('the worker commands need a project with a config', async () => {
  const box = await sandbox();
  try {
    for (const args of [['set', '--provider', 'p', '--model', 'm'], ['remove'], ['default']]) {
      const result = await box.cli('worker', args[0], '--worker', 'coder', ...args.slice(1));
      assert.equal(result.error.code, 'CONFIG_MISSING');
    }
  } finally {
    await box.cleanup();
  }
});

test('worker set is refused while a launch of that worker runs, not for another worker', async () => {
  const box = await sandbox();
  try {
    await twoWorkers(box);
    const dir = await fakeLaunch(box, 'coder');
    const before = await box.rawConfig();
    const refused = await box.cli('worker', 'set', '--worker', 'coder', '--model', 'titan/other');
    assert.equal(refused.error.code, 'WORKER_LAUNCH_RUNNING');
    assert.match(refused.error.message, new RegExp(`worker stop --id ${LAUNCH_ID}`, 'u'));
    assert.equal(await box.rawConfig(), before);
    assert.equal((await box.cli('worker', 'remove', '--worker', 'coder')).error.code, 'WORKER_LAUNCH_RUNNING');
    assert.equal((await box.cli('worker', 'set', '--worker', 'second', '--model', 'titan/other')).ok, true);
    await writeFile(join(dir, 'result.json'), JSON.stringify({ outcome: 'completed' }));
    assert.equal((await box.cli('worker', 'set', '--worker', 'coder', '--model', 'titan/other')).ok, true);
  } finally {
    await box.cleanup();
  }
});

test('a launch whose pid is now an unrelated live process does not block a change', async () => {
  const box = await sandbox();
  try {
    await twoWorkers(box);
    await fakeLaunch(box, 'coder', { pid: process.pid });
    assert.equal((await box.cli('worker', 'set', '--worker', 'coder', '--model', 'titan/other')).ok, true);
  } finally {
    await box.cleanup();
  }
});

test('a launch whose launcher is gone does not block a change', async () => {
  const box = await sandbox();
  try {
    await twoWorkers(box);
    await fakeLaunch(box, 'coder', { pid: 2 ** 22 + 12345 });
    assert.equal((await box.cli('worker', 'set', '--worker', 'coder', '--model', 'titan/other')).ok, true);
  } finally {
    await box.cleanup();
  }
});

test('worker remove deletes a worker that nothing needs', async () => {
  const box = await sandbox();
  try {
    await twoWorkers(box);
    const result = await box.cli('worker', 'remove', '--worker', 'second');
    assert.equal(result.ok, true);
    assert.equal(result.data.removed, true);
    assert.deepEqual(Object.keys((await box.config()).workers), ['coder']);
    assert.equal((await box.cli('worker', 'remove', '--worker', 'second')).error.code, 'WORKER_NOT_FOUND');
  } finally {
    await box.cleanup();
  }
});

test('worker remove refuses the default worker and says what to do first', async () => {
  const box = await sandbox();
  try {
    await twoWorkers(box);
    const refused = await box.cli('worker', 'remove', '--worker', 'coder');
    assert.equal(refused.error.code, 'WORKER_IS_DEFAULT');
    assert.match(refused.error.message, /worker default --worker second/u);
    await box.cli('worker', 'remove', '--worker', 'second');
    const only = await box.cli('worker', 'remove', '--worker', 'coder');
    assert.equal(only.error.code, 'WORKER_IS_DEFAULT');
    assert.match(only.error.message, /only worker/u);
    assert.deepEqual(Object.keys((await box.config()).workers), ['coder']);
  } finally {
    await box.cleanup();
  }
});

test('worker remove refuses a worker an open task names, until the task is closed', async () => {
  const box = await sandbox();
  try {
    await twoWorkers(box);
    await addApprovedTask(box, 't1', 'second');
    const refused = await box.cli('worker', 'remove', '--worker', 'second');
    assert.equal(refused.error.code, 'WORKER_IN_USE');
    assert.deepEqual(refused.error.details.tasks, ['t1']);
    assert.match(refused.error.message, /task update --worker/u);
    const closed = await box.cli('task', 'close', '--id', 't1', '--by', 'op', '--reason', 'not needed');
    assert.equal(closed.ok, true, JSON.stringify(closed));
    assert.equal((await box.cli('worker', 'remove', '--worker', 'second')).ok, true);
  } finally {
    await box.cleanup();
  }
});

test('worker remove refuses a worker that workerTiers or a phase gate names', async () => {
  const box = await sandbox();
  try {
    await twoWorkers(box);
    const document = await box.config();
    document.workerTiers = ['coder', 'second'];
    await writeFile(box.configPath, JSON.stringify(document));
    const refused = await box.cli('worker', 'remove', '--worker', 'second');
    assert.equal(refused.error.code, 'WORKER_REFERENCED');
    assert.deepEqual(refused.error.details.references, ['config.workerTiers']);
    delete document.workerTiers;
    document.phaseGates = { research: { mode: 'auto', producer: 'second' } };
    await writeFile(box.configPath, JSON.stringify(document));
    const gate = await box.cli('worker', 'remove', '--worker', 'second');
    assert.equal(gate.error.code, 'WORKER_REFERENCED', JSON.stringify(gate));
  } finally {
    await box.cleanup();
  }
});

test('a worker that config.local.json overrides cannot be changed from config.json', async () => {
  const box = await sandbox();
  try {
    await twoWorkers(box);
    await writeFile(join(box.project, '.tinysdd', 'config.local.json'), JSON.stringify({ defaultWorker: 'second', workers: { coder: { type: 'pi', provider: 'x', model: 'y' } } }));
    assert.equal((await box.cli('worker', 'set', '--worker', 'coder', '--model', 'z')).error.code, 'WORKER_LOCAL_OVERRIDE');
    assert.equal((await box.cli('worker', 'remove', '--worker', 'coder')).error.code, 'WORKER_LOCAL_OVERRIDE');
    assert.equal((await box.cli('worker', 'default', '--worker', 'coder')).error.code, 'WORKER_LOCAL_OVERRIDE');
    await writeFile(join(box.project, '.tinysdd', 'config.local.json'), JSON.stringify({ workers: { only: { type: 'pi', provider: 'x', model: 'y' } } }));
    assert.equal((await box.cli('worker', 'default', '--worker', 'only')).error.code, 'WORKER_NOT_FOUND');
  } finally {
    await box.cleanup();
  }
});

test('worker default chooses another worker and refuses an unknown one', async () => {
  const box = await sandbox();
  try {
    await twoWorkers(box);
    const result = await box.cli('worker', 'default', '--worker', 'second');
    assert.equal(result.ok, true);
    assert.equal(result.data.previous, 'coder');
    assert.equal(result.data.changed, true);
    assert.equal((await box.config()).defaultWorker, 'second');
    assert.equal((await box.cli('worker', 'default', '--worker', 'second')).data.changed, false);
    assert.equal((await box.cli('worker', 'default', '--worker', 'ghost')).error.code, 'WORKER_NOT_FOUND');
    assert.equal((await box.cli('worker', 'remove', '--worker', 'coder')).ok, true);
  } finally {
    await box.cleanup();
  }
});

test('changing a worker keeps approvals of its tasks current and the next start uses the new model', async () => {
  const box = await sandbox([profile('gemma-v1', 'titan/gemma')]);
  try {
    await twoWorkers(box);
    await addApprovedTask(box, 't1', 'coder');
    const result = await box.cli('worker', 'set', '--worker', 'coder', '--model', 'titan/gemma');
    assert.equal(result.ok, true);
    assert.match(result.data.warnings.join('\n'), /t1/u);
    const status = await box.cli('status');
    const task = status.data.tasks.find((entry) => entry.id === 't1');
    assert.equal(task.approval.current, true);
    assert.equal(task.status, 'ready');
    const shown = await box.cli('config', 'show', '--worker', 'coder');
    assert.equal(shown.data.worker.model, 'titan/gemma');
    await box.cli('worker', 'default', '--worker', 'second');
    assert.equal((await box.cli('status')).data.tasks.find((entry) => entry.id === 't1').approval.current, true);
  } finally {
    await box.cleanup();
  }
});

test('human output is short and the commands are in the help', async () => {
  const box = await sandbox([profile('gemma-v1', 'titan/gemma')]);
  try {
    await box.cli('init');
    const set = await box.run(['worker', 'set', '--worker', 'coder', '--provider', 'p', '--model', 'titan/gemma']);
    assert.match(set.stdout, /Added worker coder \(pi\): p \/ titan\/gemma, profile gemma-v1 \(measured\)/u);
    const help = await box.run(['help', 'worker']);
    for (const name of ['set', 'remove', 'default']) assert.match(help.stdout, new RegExp(`^\\s+${name}\\s`, 'mu'));
    const usage = await box.run(['worker', 'set', '--help']);
    assert.match(usage.stdout, /worker set --worker NAME \[--type pi\|opencode\] \[--provider ID\] \[--model ID\] \[--opencode-config PATH\] \[--profile ID\|PATH\]/u);
  } finally {
    await box.cleanup();
  }
});

test('worker set makes an OpenCode worker, keeps its config file and can change its type', async () => {
  const box = await sandbox([profile('gemma-v1', 'titan/gemma')]);
  const file = join(box.root, 'opencode.json');
  const other = join(box.root, 'other.json');
  try {
    await box.cli('init');
    const created = await box.cli('worker', 'set', '--worker', 'oc', '--type', 'opencode', '--opencode-config', file, '--provider', 'lab', '--model', 'titan/gemma');
    assert.equal(created.ok, true, JSON.stringify(created));
    assert.deepEqual(created.data.current, { type: 'opencode', provider: 'lab', model: 'titan/gemma', opencodeConfig: file, profile: 'gemma-v1' });
    assert.equal(created.data.profile.id, 'gemma-v1');
    assert.equal((await box.cli('config', 'validate')).ok, true);
    const moved = await box.cli('worker', 'set', '--worker', 'oc', '--opencode-config', other);
    assert.equal(moved.data.config.workers.oc.opencodeConfig, other);
    assert.equal(moved.data.config.workers.oc.type, 'opencode');
    const toPi = await box.cli('worker', 'set', '--worker', 'oc', '--type', 'pi');
    assert.equal(toPi.ok, true, JSON.stringify(toPi));
    assert.deepEqual(toPi.data.config.workers.oc, { type: 'pi', provider: 'lab', model: 'titan/gemma', profile: 'gemma-v1' });
    assert.match(toPi.data.warnings.join('\n'), /opencodeConfig is removed/u);
    const back = await box.cli('worker', 'set', '--worker', 'oc', '--type', 'opencode');
    assert.equal(back.error.code, 'INVALID_ARGUMENT');
    const again = await box.cli('worker', 'set', '--worker', 'oc', '--type', 'opencode', '--opencode-config', file);
    assert.equal(again.data.config.workers.oc.opencodeConfig, file);
    assert.equal((await box.cli('config', 'validate')).ok, true);
  } finally {
    await box.cleanup();
  }
});

test('a worker whose type changes takes the new type\'s idle default, unless it set one', async () => {
  const box = await sandbox([profile('gemma-v1', 'titan/gemma')]);
  const file = join(box.root, 'opencode.json');
  try {
    await box.cli('init');
    await box.cli('worker', 'set', '--worker', 'oc', '--type', 'opencode', '--opencode-config', file, '--provider', 'lab', '--model', 'titan/gemma');
    const oc = await box.cli('config', 'show');
    assert.equal(oc.data.config.workers.oc.limits.idleMs, 2700000);
    assert.deepEqual(oc.data.provenance.workers.oc.idleDefault, { type: 'opencode', default: 2700000, effective: 2700000 });
    await box.cli('worker', 'set', '--worker', 'oc', '--idle-ms', '600000');
    assert.equal((await box.cli('config', 'show')).data.config.workers.oc.limits.idleMs, 600000);
    assert.equal((await box.cli('config', 'show')).data.provenance.workers.oc.idleDefault, undefined);
    await box.cli('worker', 'set', '--worker', 'oc', '--idle-ms', 'default');
    const toPi = await box.cli('worker', 'set', '--worker', 'oc', '--type', 'pi');
    assert.equal(toPi.ok, true, JSON.stringify(toPi));
    const back = await box.cli('config', 'show');
    assert.equal(back.data.config.workers.oc.limits.idleMs, 900000);
    assert.deepEqual(back.data.provenance.workers.oc.idleDefault, { type: 'pi', default: 900000, effective: 900000 });
  } finally {
    await box.cleanup();
  }
});

test('worker set refuses a bad type, a relative config path and a config file on a Pi worker, and writes nothing', async () => {
  const box = await sandbox();
  try {
    await box.cli('init');
    await box.cli('worker', 'set', '--worker', 'pi1', '--provider', 'p', '--model', 'm');
    const before = await box.rawConfig();
    const file = join(box.root, 'opencode.json');
    const attempts = [
      ['--worker', 'pi1', '--type', 'claude'],
      ['--worker', 'pi1', '--opencode-config', file],
      ['--worker', 'pi1', '--type', 'opencode', '--opencode-config', 'relative.json'],
      ['--worker', 'new', '--type', 'pi', '--opencode-config', file, '--provider', 'p', '--model', 'm'],
      ['--worker', 'new', '--type', 'opencode', '--provider', 'p', '--model', 'm'],
    ];
    for (const args of attempts) assert.equal((await box.cli('worker', 'set', ...args)).error.code, 'INVALID_ARGUMENT', args.join(' '));
    assert.equal(await box.rawConfig(), before);
    const help = await box.run(['worker', 'set', '--help']);
    assert.match(help.stdout, /--opencode-config PATH/u);
  } finally {
    await box.cleanup();
  }
});

test('worker set writes the time limit and the tool-call limit, keeps other limit keys, and "default" removes one', async () => {
  const box = await sandbox();
  try {
    assert.equal((await box.cli('init', '--worker', 'coder', '--provider', 'homelab', '--model', 'titan/gemma')).ok, true);
    const doc = await box.config();
    doc.workers.coder.limits = { maxCheckRuns: 5 };
    await writeFile(box.configPath, `${JSON.stringify(doc, null, 2)}\n`);
    const set = await box.cli('worker', 'set', '--worker', 'coder', '--timeout-ms', '1800000', '--max-tool-calls', '250');
    assert.equal(set.ok, true, JSON.stringify(set));
    assert.equal(set.data.changed, true);
    assert.deepEqual((await box.config()).workers.coder.limits, { maxCheckRuns: 5, timeoutMs: 1800000, maxToolCalls: 250 });
    const shown = await box.cli('config', 'show');
    assert.deepEqual(shown.data.config.workers.coder.limits, { timeoutMs: 1800000, maxToolCalls: 250, maxCheckRuns: 5, idleMs: 900000 });
    assert.deepEqual(shown.data.provenance.workers.coder.limitSources, { timeoutMs: 'worker', maxToolCalls: 'worker', maxCheckRuns: 'worker', idleMs: 'default' });
    const cleared = await box.cli('worker', 'set', '--worker', 'coder', '--timeout-ms', 'default');
    assert.equal(cleared.ok, true);
    assert.deepEqual((await box.config()).workers.coder.limits, { maxCheckRuns: 5, maxToolCalls: 250 });
    const after = await box.cli('config', 'show');
    assert.equal(after.data.config.workers.coder.limits.timeoutMs, 3600000);
    assert.equal(after.data.provenance.workers.coder.limitSources.timeoutMs, 'default');
    await box.cli('worker', 'set', '--worker', 'coder', '--max-tool-calls', 'default');
    const doc2 = await box.config();
    doc2.workers.coder.limits = { timeoutMs: 700000 };
    await writeFile(box.configPath, `${JSON.stringify(doc2)}\n`);
    await box.cli('worker', 'set', '--worker', 'coder', '--timeout-ms', 'default');
    assert.equal('limits' in (await box.config()).workers.coder, false);
  } finally {
    await box.cleanup();
  }
});

test('worker set refuses limits outside the config rules and writes nothing', async () => {
  const box = await sandbox();
  try {
    await box.cli('init', '--worker', 'coder', '--provider', 'p', '--model', 'm');
    const before = await box.rawConfig();
    for (const args of [['--timeout-ms', '0'], ['--timeout-ms', '14400001'], ['--timeout-ms', '1.5'], ['--timeout-ms', 'soon'], ['--max-tool-calls', '10001'], ['--max-tool-calls', '-1']]) {
      const refused = await box.cli('worker', 'set', '--worker', 'coder', ...args);
      assert.equal(refused.error.code, 'INVALID_ARGUMENT', args.join(' '));
    }
    assert.equal((await box.cli('worker', 'set', '--worker', 'coder', '--timeout-ms', '3600000')).ok, true);
    const unchanged = await box.cli('worker', 'set', '--worker', 'coder', '--timeout-ms', '3600000');
    assert.equal(unchanged.data.changed, false);
    assert.notEqual(await box.rawConfig(), before);
  } finally {
    await box.cleanup();
  }
});

test('worker set refuses a limit that conflicts with the profile, the same way config show would, and writes nothing', async () => {
  const slow = { ...profile('slow-v1', 'titan/slow'), limits: { firstWriteMs: 300000, timeoutMs: 600000 } };
  const box = await sandbox([slow, profile('gemma-v1', 'titan/gemma')]);
  try {
    assert.equal((await box.cli('init', '--worker', 'coder', '--provider', 'homelab', '--model', 'titan/slow')).ok, true);
    const before = await box.rawConfig();
    const conflict = await box.cli('worker', 'set', '--worker', 'coder', '--timeout-ms', '60000');
    assert.equal(conflict.error.code, 'PROFILE_LIMIT_CONFLICT');
    assert.match(conflict.error.message, /firstWriteMs 300000 must stay below timeoutMs 60000/u);
    assert.equal(await box.rawConfig(), before);
    assert.equal((await box.cli('config', 'show')).ok, true);

    assert.equal((await box.cli('worker', 'set', '--worker', 'coder', '--model', 'titan/gemma', '--timeout-ms', '900000')).ok, true);
    const explicit = await box.rawConfig();
    const moved = await box.cli('worker', 'set', '--worker', 'coder', '--model', 'titan/slow', '--timeout-ms', '60000');
    assert.equal(moved.error.code, 'PROFILE_LIMIT_CONFLICT');
    assert.equal(await box.rawConfig(), explicit);
    assert.equal((await box.cli('config', 'validate')).ok, true);
  } finally {
    await box.cleanup();
  }
});

test('worker set checks profile limits with the default timeout, so it refuses what config show would reject', async () => {
  const tight = { ...profile('tight-v1', 'titan/tight'), limits: { firstWriteMs: 600000 } };
  const box = await sandbox([tight, profile('gemma-v1', 'titan/gemma')]);
  try {
    assert.equal((await box.cli('init', '--worker', 'coder', '--provider', 'homelab', '--model', 'titan/gemma')).ok, true);
    const before = await box.rawConfig();
    const defaulted = await box.cli('worker', 'set', '--worker', 'coder', '--model', 'titan/tight');
    assert.equal(defaulted.error.code, 'PROFILE_LIMIT_CONFLICT');
    assert.match(defaulted.error.message, /firstWriteMs 600000 must stay below timeoutMs 600000/u);
    assert.equal(await box.rawConfig(), before);
    assert.equal((await box.cli('config', 'show')).ok, true);

    assert.equal((await box.cli('worker', 'set', '--worker', 'coder', '--model', 'titan/tight', '--timeout-ms', '900000')).ok, true);
    const explicit = await box.rawConfig();
    const reverted = await box.cli('worker', 'set', '--worker', 'coder', '--timeout-ms', 'default');
    assert.equal(reverted.error.code, 'PROFILE_LIMIT_CONFLICT');
    assert.equal(await box.rawConfig(), explicit);
    assert.equal((await box.cli('config', 'validate')).ok, true);
  } finally {
    await box.cleanup();
  }
});

test('worker set can repair a worker whose configuration already conflicts, and another broken worker does not block it', async () => {
  const slow = { ...profile('slow-v1', 'titan/slow'), limits: { firstWriteMs: 300000, timeoutMs: 600000 } };
  const box = await sandbox([slow, profile('gemma-v1', 'titan/gemma')]);
  try {
    assert.equal((await box.cli('init', '--worker', 'coder', '--provider', 'homelab', '--model', 'titan/gemma')).ok, true);
    assert.equal((await box.cli('worker', 'set', '--worker', 'other', '--provider', 'homelab', '--model', 'titan/slow')).ok, true);
    const document = await box.config();
    document.workers.coder.profile = 'slow-v1';
    document.workers.coder.limits = { timeoutMs: 60000 };
    document.workers.other.limits = { timeoutMs: 60000 };
    await writeFile(box.configPath, `${JSON.stringify(document, null, 2)}\n`);
    assert.equal((await box.cli('config', 'show')).error.code, 'PROFILE_LIMIT_CONFLICT');

    const repaired = await box.cli('worker', 'set', '--worker', 'coder', '--timeout-ms', '900000');
    assert.equal(repaired.ok, true, JSON.stringify(repaired));
    assert.equal(repaired.data.changed, true);
    assert.equal((await box.config()).workers.coder.limits.timeoutMs, 900000);
    const stillBroken = await box.cli('config', 'show');
    assert.equal(stillBroken.error.code, 'PROFILE_LIMIT_CONFLICT');
    assert.match(stillBroken.error.message, /^worker other:/u);
    assert.equal((await box.cli('worker', 'set', '--worker', 'other', '--timeout-ms', '900000')).ok, true);
    const shown = await box.cli('config', 'show');
    assert.equal(shown.ok, true, JSON.stringify(shown));
    assert.equal(shown.data.config.workers.coder.limits.timeoutMs, 900000);
  } finally {
    await box.cleanup();
  }
});

test('worker set reports the configured limits in previous and current, so a limits-only change is visible', async () => {
  const box = await sandbox();
  try {
    await box.cli('init', '--worker', 'coder', '--provider', 'homelab', '--model', 'titan/gemma');
    const first = await box.cli('worker', 'set', '--worker', 'coder', '--timeout-ms', '120000');
    assert.equal(first.ok, true);
    assert.equal(first.data.changed, true);
    assert.equal(first.data.previous.limits, undefined);
    assert.deepEqual(first.data.current.limits, { timeoutMs: 120000 });
    const second = await box.cli('worker', 'set', '--worker', 'coder', '--timeout-ms', '240000');
    assert.equal(second.data.changed, true);
    assert.deepEqual(second.data.previous.limits, { timeoutMs: 120000 });
    assert.deepEqual(second.data.current.limits, { timeoutMs: 240000 });
    const human = await box.run(['worker', 'set', '--worker', 'coder', '--timeout-ms', 'default']);
    assert.equal(human.code, 0, human.stderr);
    assert.match(human.stdout, /Changed worker coder \(pi\): homelab \/ titan\/gemma, .* limits back to defaults\./u);
    const again = await box.run(['worker', 'set', '--worker', 'coder', '--max-tool-calls', '50']);
    assert.match(again.stdout, /limits maxToolCalls 50\./u);
  } finally {
    await box.cleanup();
  }
});
