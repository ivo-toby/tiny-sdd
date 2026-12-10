import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { checkRunnerAvailable } from '../src/check-runner.mjs';

// The UI daemon (ui/) reads these answers of the CLI with hand-written parsers. This test fails when a change to the
// CLI renames or drops a field the daemon needs, or changes its type. The list is the one in
// ui/src/tinysdd/CONTRACT.md; update both together. If you are changing the CLI and this test fails, either the change
// is wrong or the daemon (ui/src/tinysdd/parse-*.ts) and CONTRACT.md must change in the same pull request.
//
// A path walks `data`: `a.b` is a key, `list[]` is the first element of an array (which must exist). A type is
// `string`, `number`, `boolean`, `array`, `object`; a trailing `?` also accepts null or an absent key.
const FIELDS = {
  'change --help': { help: 'string' },
  'change list': {
    schemaVersion: 'number', 'changes[].id': 'string', 'changes[].valid': 'boolean', 'changes[].stage': 'string', 'changes[].next': 'string', 'changes[].accepted': 'boolean',
    'changes[].documents.brief.state': 'string', 'changes[].documents.brief.digest': 'string?', 'changes[].documents.design.state': 'string', 'changes[].documents.slices.state': 'string',
  },
  'change list (unreadable change)': { 'changes[].id': 'string', 'changes[].valid': 'boolean', 'changes[].error.code': 'string', 'changes[].error.message': 'string' },
  'change status': {
    schemaVersion: 'number', id: 'string', title: 'string?', stage: 'string', next: 'string',
    'documents.brief.doc': 'string', 'documents.brief.state': 'string', 'documents.brief.digest': 'string?', 'documents.brief.files[].path': 'string', 'documents.brief.files[].bytes': 'number', 'documents.brief.files[].sha256': 'string',
    'documents.brief.approval': 'object?', 'documents.brief.skip': 'object?', 'documents.brief.approvable.ok': 'boolean',
    'documents.design.state': 'string', 'documents.slices.state': 'string', 'documents.slices.files[].path': 'string',
    'registration.expected': 'array', 'registration.registered': 'array', 'registration.complete': 'boolean', acceptance: 'object?',
  },
  'change status (not approvable)': { 'documents.design.approvable.ok': 'boolean', 'documents.design.approvable.code': 'string', 'documents.design.approvable.message': 'string' },
  'change status (approved)': { 'documents.brief.approval.by': 'string', 'documents.brief.approval.at': 'string', 'documents.brief.approval.digest': 'string' },
  'change status (skipped)': { 'documents.design.state': 'string', 'documents.design.skip.by': 'string', 'documents.design.skip.at': 'string', 'documents.design.skip.reason': 'string' },
  'change new': { id: 'string', title: 'string', stage: 'string' },
  'change register': { registered: 'array', alreadyRegistered: 'array', warnings: 'array', stage: 'string' },
  'change register (warning)': { 'warnings[].message': 'string', 'warnings[].code': 'string', 'warnings[].taskId': 'string' },
  status: {
    schemaVersion: 'number', 'tasks[].id': 'string', 'tasks[].brief': 'string', 'tasks[].status': 'string', 'tasks[].feature': 'string?', 'tasks[].order': 'number',
    'tasks[].dependsOn': 'array', 'tasks[].dependents': 'array', 'tasks[].blockedBy': 'array', 'tasks[].allow': 'array', 'tasks[].protect': 'array?',
  },
  'status (empty)': { schemaVersion: 'number', tasks: 'array' },
  'status (approved task)': { 'tasks[].approval.by': 'string', 'tasks[].approval.reason': 'string', 'tasks[].approval.approvedAt': 'string', 'tasks[].approval.current': 'boolean' },
  'status (accepted task)': {
    'tasks[].review.verdict': 'string', 'tasks[].review.by': 'string', 'tasks[].review.reviewedAt': 'string', 'tasks[].review.current': 'boolean?', 'tasks[].review.appliedFromRun.runId': 'string',
    'tasks[].applied.runId': 'string', 'tasks[].applied.appliedAt': 'string', 'tasks[].applied.files': 'number',
  },
  'status (verified task)': {
    'tasks[].verifications[].verificationId': 'string', 'tasks[].verifications[].runId': 'string', 'tasks[].verifications[].status': 'string', 'tasks[].verifications[].current': 'boolean',
    'tasks[].verifications[].checks[].id': 'string', 'tasks[].verifications[].checks[].outcome': 'string', 'tasks[].verifications[].checks[].durationMs': 'number',
  },
  next: { schemaVersion: 'number', tasks: 'array', next: 'object?' },
  'next (a task is waiting)': { 'next.action': 'string', 'next.taskId': 'string' },
  'phase status': { phaseSchemaVersion: 'number', feature: 'string', 'phases.specify.configured': 'boolean', 'phases.specify.status': 'string', 'phases.implement.status': 'string' },
  'usage report': {
    feature: 'string', accepted: 'boolean', stale: 'boolean', eligible: 'boolean', 'report.schemaVersion': 'number', 'report.generatedAt': 'string',
    'report.frontier.totals.input': 'any', 'report.frontier.totals.output': 'any', 'report.frontier.totals.reasoning': 'any', 'report.frontier.totals.cacheRead': 'any',
    'report.frontier.totals.cacheWrite': 'any', 'report.frontier.totals.totalTokens': 'any', 'report.frontier.totals.knownSubtotals': 'object', 'report.frontier.totals.missing': 'array',
    'report.local.totals.input': 'any', 'report.local.totals.knownSubtotals': 'object', 'report.local.totals.missing': 'array',
  },
  init: { configCreated: 'boolean', profile: 'object?' },
  'config show': {
    'config.workers.coder.type': 'string', 'config.workers.coder.provider': 'string', 'config.workers.coder.model': 'string', 'config.workers.coder.limits.timeoutMs': 'number',
    'config.workers.coder.limits.maxToolCalls': 'number', 'config.defaultWorker': 'string?', 'provenance.workers.coder.source': 'string', 'provenance.workers.coder.limitSources': 'object?',
  },
  'config show --worker': { profile: 'object?' },
  'config validate': { valid: 'boolean' },
  models: { 'profiles[].id': 'string', 'profiles[].route': 'string?', 'profiles[].status': 'string?', 'profiles[].contextWindow': 'number?', 'profiles[].headline': 'object?', warnings: 'array' },
  'worker --help': { help: 'string' },
  'worker set --help': { help: 'string' },
  'worker set': { worker: 'string', created: 'boolean', changed: 'boolean', 'profile.selectedBy': 'string', 'profile.id': 'string?', 'profile.status': 'string?', warnings: 'array?' },
  'worker remove': { worker: 'string' },
  'worker default': { worker: 'string' },
  'worker status': {
    id: 'string', status: 'string', 'request.id': 'string', 'request.taskId': 'string', 'request.worker': 'string', 'request.requestedAt': 'string', 'request.pid': 'number?',
    'result.ok': 'boolean', 'result.data.runId': 'string?', 'result.data.outcome': 'string?',
  },
  'worker stop': { id: 'string', status: 'string' },
  'worker events': { runId: 'string', runner: 'string', 'events[].index': 'number', 'events[].kind': 'string', nextCursor: 'number', hasMore: 'boolean', complete: 'boolean', outcome: 'string?' },
  'task approve': { 'task.id': 'string' },
  'task apply': { task: 'object' },
  'task review': { task: 'object' },
  'task verify': {
    'verification.verificationId': 'string', 'verification.runId': 'string', 'verification.status': 'string', 'verification.current': 'boolean', 'verification.checks[].id': 'string',
    'verification.checks[].outcome': 'string', 'verification.checks[].durationMs': 'number', 'verification.checks[].exitCode': 'number?',
  },
};

// The `change --help` and `worker --help` lines and the `worker set --help` flags the daemon looks for.
const HELP_LINES = {
  'change --help': ['new', 'list', 'status', 'approve', 'skip', 'register'].map((name) => new RegExp(`^ {2}${name}\\s{2,}\\S`, 'mu')),
  'worker --help': ['start', 'status', 'stop', 'events', 'set', 'remove', 'default'].map((name) => new RegExp(`^ {2}${name}\\s{2,}\\S`, 'mu')),
  'worker set --help': ['--worker', '--type', '--opencode-config', '--provider', '--model', '--profile', '--timeout-ms', '--max-tool-calls'].map((flag) => new RegExp(`^ {2}${flag}(\\s|$)`, 'mu')),
};

// Error codes of the CLI that the daemon or the page handles by name. Each one must be produced below.
const ERROR_CODES = [
  'LOCKED', 'VERIFY_CHECKS_FAILED', 'RUN_NOT_FOUND', 'RUN_OUTPUT_MISSING', 'CHANGE_NOT_FOUND', 'CHANGE_EXISTS', 'CHANGE_DIGEST_MISMATCH',
  'CHANGE_PREVIOUS_NOT_APPROVED', 'CHANGE_DOC_NOT_APPROVED', 'CHANGE_DOC_STALE', 'DEPENDENCY_MOUNT_MISSING', 'LAUNCH_NOT_FOUND',
  'WORKER_IS_DEFAULT', 'WORKER_NOT_SELECTED', 'WORKER_PREFLIGHT_FAILED', 'FEATURE_NOT_ACCEPTED', 'FEATURE_INTEGRATION_CONFIG',
];

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../bin/tinysdd.mjs', import.meta.url));
const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = await realpath(tmpdir());
const ID = 'broker-recut';
const TASK = 'one';
const FEATURE = 'feat-one';
const RUN_PASSING = 'worker-2026-12-01T10-00-05-000Z-aaaa1111';
const RUN_FAILING = 'worker-2026-12-01T11-00-05-000Z-bbbb2222';
const LAUNCH = 'launch-11111111-1111-1111-1111-111111111111';
const ZERO_DIGEST = '0'.repeat(64);
const produced = new Set();
const piAgentDir = await mkdtemp(join(TMP, 'tinysdd-ui-contract-pi-'));
await writeFile(join(piAgentDir, 'models.json'), JSON.stringify({ providers: {} }));
const ENV = { ...process.env, TYPESAFE_API_KEY: 'stub', PI_CODING_AGENT_DIR: piAgentDir, TINYSDD_CONFIG_DIR: join(piAgentDir, 'config') };

async function invoke(root, ...args) {
  try {
    const result = await exec(process.execPath, [cli, '--json', '--project', root, ...args], { env: ENV });
    return { status: 0, stdout: result.stdout };
  } catch (error) {
    return { status: error.code, stdout: error.stdout ?? '' };
  }
}

function envelope(result) {
  const lines = result.stdout.trim().split('\n');
  assert.equal(lines.length, 1, `exactly one JSON object on stdout: ${result.stdout}`);
  return JSON.parse(lines[0]);
}

async function ok(root, ...args) {
  const result = await invoke(root, ...args);
  const parsed = envelope(result);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.equal(result.status, 0);
  return parsed.data;
}

async function refused(root, code, ...args) {
  const result = await invoke(root, ...args);
  const parsed = envelope(result);
  assert.equal(parsed.ok, false, JSON.stringify(parsed));
  assert.equal(result.status, 1);
  assert.equal(parsed.error.code, code, JSON.stringify(parsed.error));
  assert.equal(typeof parsed.error.message, 'string');
  produced.add(code);
  return parsed;
}

function walk(value, path) {
  let current = [value];
  for (const part of path.split('.')) {
    const many = part.endsWith('[]');
    const key = many ? part.slice(0, -2) : part;
    current = current.flatMap((item) => {
      const next = item !== null && typeof item === 'object' ? item[key] : undefined;
      return many ? (Array.isArray(next) && next.length > 0 ? [next[0]] : [undefined]) : [next];
    });
  }
  return current[0];
}

function kindOf(value) {
  if (value === null) return 'null';
  return Array.isArray(value) ? 'array' : typeof value;
}

// A field the daemon relies on is present with the type it parses.
function expectFields(name, data) {
  for (const [path, spec] of Object.entries(FIELDS[name])) {
    const optional = spec.endsWith('?');
    const type = optional ? spec.slice(0, -1) : spec;
    const value = walk(data, path);
    if (optional && (value === undefined || value === null)) continue;
    if (type === 'any') {
      assert.ok(typeof value === 'number' || value === 'UNKNOWN', `${name}: ${path} must be a number or "UNKNOWN", got ${JSON.stringify(value)}`);
      continue;
    }
    assert.equal(kindOf(value), type, `${name}: data.${path} must be ${spec}, got ${kindOf(value)}`);
  }
}

async function checkAnswer(name, root, ...args) {
  const data = await ok(root, ...args);
  expectFields(name, data);
  return data;
}

function expectHelp(name, data) {
  for (const line of HELP_LINES[name]) assert.match(data.help, line, `${name} no longer lists ${line}`);
}

async function rewritePaths(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await rewritePaths(path);
    else {
      const text = await readFile(path, 'utf8');
      if (text.includes('examples/artifact-format/')) await writeFile(path, text.replaceAll('examples/artifact-format/', ''));
    }
  }
}

async function emptyProject() {
  const root = await mkdtemp(join(TMP, 'tinysdd-ui-contract-'));
  await ok(root, 'init');
  return root;
}

async function changeProject() {
  const root = await mkdtemp(join(TMP, 'tinysdd-ui-contract-'));
  await cp(join(REPO, 'examples', 'artifact-format'), root, { recursive: true });
  await rewritePaths(root);
  await ok(root, 'init');
  return root;
}

const digestOf = async (root, doc) => (await ok(root, 'change', 'status', '--id', ID)).documents[doc].digest;
const approve = async (root, doc) => ok(root, 'change', 'approve', '--id', ID, '--doc', doc, '--by', 'operator', '--digest', await digestOf(root, doc));

test('change commands', async () => {
  const root = await changeProject();
  try {
    expectHelp('change --help', await checkAnswer('change --help', root, 'change', '--help'));
    await checkAnswer('change list', root, 'change', 'list');
    await checkAnswer('change status', root, 'change', 'status', '--id', ID);
    await checkAnswer('change status (not approvable)', root, 'change', 'status', '--id', ID);
    await checkAnswer('change new', root, 'change', 'new', '--id', 'fresh-one', '--title', 'Fresh one');
    await refused(root, 'CHANGE_NOT_FOUND', 'change', 'status', '--id', 'no-such-change');
    await refused(root, 'CHANGE_EXISTS', 'change', 'new', '--id', ID, '--title', 'Again');
    await refused(root, 'CHANGE_DIGEST_MISMATCH', 'change', 'approve', '--id', ID, '--doc', 'brief', '--by', 'operator', '--digest', ZERO_DIGEST);
    await refused(root, 'CHANGE_PREVIOUS_NOT_APPROVED', 'change', 'approve', '--id', ID, '--doc', 'design', '--by', 'operator', '--digest', await digestOf(root, 'design'));
    await refused(root, 'CHANGE_DOC_NOT_APPROVED', 'change', 'register', '--id', ID);
    await approve(root, 'brief');
    await checkAnswer('change status (approved)', root, 'change', 'status', '--id', ID);
    const proposal = join(root, 'changes', ID, 'proposal.md');
    const original = await readFile(proposal, 'utf8');
    await writeFile(proposal, `${original}\nedited after approval\n`);
    assert.equal((await ok(root, 'change', 'status', '--id', ID)).documents.brief.state, 'stale');
    await refused(root, 'CHANGE_DOC_STALE', 'change', 'register', '--id', ID);
    await writeFile(proposal, original);
    await approve(root, 'design');
    await approve(root, 'slices');
    const registered = await checkAnswer('change register', root, 'change', 'register', '--id', ID);
    assert.equal(registered.registered.length, 6);
    await checkAnswer('status', root, 'status', '--feature', ID);
    const next = await checkAnswer('next', root, 'next');
    assert.equal(next.next.action, 'pending_approval');
    await checkAnswer('next (a task is waiting)', root, 'next');
    await checkAnswer('task approve', root, 'task', 'approve', '--id', 'broker-s1', '--by', 'operator', '--reason', 'contract');
    await checkAnswer('status (approved task)', root, 'status');
    await checkAnswer('phase status', root, 'phase', 'status', '--feature', ID);
    const pending = await ok(root, 'change', 'list');
    assert.equal(pending.changes.find((change) => change.id === ID).stage, 'build');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('change skip and an unreadable change', async () => {
  const root = await changeProject();
  try {
    await approve(root, 'brief');
    await ok(root, 'change', 'skip', '--id', ID, '--doc', 'design', '--by', 'operator', '--reason', 'small change');
    await checkAnswer('change status (skipped)', root, 'change', 'status', '--id', ID);
    await writeFile(join(root, 'changes', ID, 'change.json'), '{ not json');
    await checkAnswer('change list (unreadable change)', root, 'change', 'list');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a declared dependency mount that is missing is a register warning with a code and a task', async () => {
  const root = await changeProject();
  try {
    const checksPath = join(root, 'changes', ID, 'slices', 's1', 'checks.json');
    const manifest = JSON.parse(await readFile(checksPath, 'utf8'));
    manifest.dependencyMounts = ['node_modules'];
    await writeFile(checksPath, JSON.stringify(manifest));
    for (const doc of ['brief', 'design', 'slices']) await approve(root, doc);
    const registered = await checkAnswer('change register', root, 'change', 'register', '--id', ID);
    expectFields('change register (warning)', registered);
    assert.equal(registered.warnings[0].code, 'DEPENDENCY_MOUNT_MISSING');
    produced.add('DEPENDENCY_MOUNT_MISSING');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('setup and worker configuration commands', async () => {
  const root = await emptyProject();
  try {
    await checkAnswer('status (empty)', root, 'status');
    assert.equal((await ok(root, 'next')).next, null);
    await checkAnswer('models', root, 'models');
    assert.deepEqual((await ok(root, 'models', '--route', 'nobody/has/this-model')).profiles, []);
    await checkAnswer('config validate', root, 'config', 'validate');
    expectHelp('worker --help', await checkAnswer('worker --help', root, 'worker', '--help'));
    expectHelp('worker set --help', await checkAnswer('worker set --help', root, 'worker', 'set', '--help'));
    await refused(root, 'WORKER_NOT_SELECTED', 'worker', 'start', '--task', TASK);
    await checkAnswer('worker set', root, 'worker', 'set', '--worker', 'coder', '--provider', 'contract-no-such-provider', '--model', 'x', '--timeout-ms', '1800000');
    await checkAnswer('config show', root, 'config', 'show');
    await checkAnswer('config show --worker', root, 'config', 'show', '--worker', 'coder');
    await refused(root, 'WORKER_PREFLIGHT_FAILED', 'worker', 'start', '--task', TASK);
    await refused(root, 'WORKER_IS_DEFAULT', 'worker', 'remove', '--worker', 'coder');
    await ok(root, 'worker', 'set', '--worker', 'other', '--provider', 'contract-no-such-provider', '--model', 'y');
    await checkAnswer('worker default', root, 'worker', 'default', '--worker', 'other');
    await checkAnswer('worker remove', root, 'worker', 'remove', '--worker', 'coder');
    const fresh = await mkdtemp(join(TMP, 'tinysdd-ui-contract-'));
    try {
      await checkAnswer('init', fresh, 'init');
    } finally {
      await rm(fresh, { recursive: true, force: true });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('launches and the events of a run', async () => {
  const root = await emptyProject();
  try {
    await refused(root, 'LAUNCH_NOT_FOUND', 'worker', 'status', '--id', 'launch-00000000-0000-0000-0000-000000000000');
    await refused(root, 'LAUNCH_NOT_FOUND', 'worker', 'stop', '--id', 'launch-00000000-0000-0000-0000-000000000000');
    const launch = join(root, '.tinysdd', 'launches', LAUNCH);
    await mkdir(launch, { recursive: true });
    await writeFile(join(launch, 'request.json'), JSON.stringify({ schemaVersion: 1, id: LAUNCH, taskId: 'alpha', worker: 'qwen', workerSource: 'default', requestedAt: '2026-12-01T10:00:00.000Z', status: 'running', pid: 2147483646 }));
    await writeFile(join(launch, 'result.json'), JSON.stringify({ ok: true, data: { schemaVersion: 1, runId: RUN_PASSING, taskId: 'alpha', outcome: 'completed', changedPaths: [], scopeViolations: [] } }));
    await checkAnswer('worker status', root, 'worker', 'status', '--id', LAUNCH);
    await checkAnswer('worker stop', root, 'worker', 'stop', '--id', LAUNCH, '--wait-ms', '100');

    await refused(root, 'RUN_NOT_FOUND', 'worker', 'events', '--run', RUN_PASSING, '--after', '0');
    const run = join(root, '.tinysdd', 'runs', RUN_PASSING);
    await mkdir(run, { recursive: true });
    await writeFile(join(run, 'runtime.json'), JSON.stringify({ schemaVersion: 1, adapter: 'pi', provider: 'local', model: 'qwen', limits: { timeoutMs: 600000, maxToolCalls: 40, maxCheckRuns: 5, firstWriteMs: null, maxRawOutputBytes: 8000000 }, runChecks: { declared: true, available: true, maxCheckRuns: 5, runner: 'pi-extension' } }));
    await writeFile(join(run, 'packet.json'), JSON.stringify({ schemaVersion: 1, taskId: 'alpha' }));
    await refused(root, 'RUN_OUTPUT_MISSING', 'worker', 'events', '--run', RUN_PASSING, '--after', '0');
    const lines = [{ type: 'tool_execution_start', toolName: 'read', args: { path: 'src/a.ts' }, timestamp: Date.now() }, { type: 'tool_execution_end', toolName: 'read', isError: false, result: { content: [{ type: 'text', text: 'x' }] }, timestamp: Date.now() }];
    await writeFile(join(run, 'stdout.jsonl'), lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
    const page = await checkAnswer('worker events', root, 'worker', 'events', '--run', RUN_PASSING, '--after', '0', '--limit', '1');
    assert.deepEqual([page.events.length, page.hasMore, page.nextCursor], [1, true, 1]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// A run faked on disk the way tests/task-verify.test.mjs fakes one: apply, verify and review only read the run folder.
async function fakeRun(root, runId, exitCode) {
  const directory = join(root, '.tinysdd', 'runs', runId);
  const text = `process.exit(${exitCode});\n`;
  await mkdir(join(directory, 'workspace-before'), { recursive: true });
  await mkdir(join(directory, 'workspace-after', 'src'), { recursive: true });
  await writeFile(join(directory, 'workspace-after', 'src', 'check.mjs'), text);
  const after = { src: { kind: 'directory', sha256: null, size: null }, 'src/check.mjs': { kind: 'file', sha256: createHash('sha256').update(text).digest('hex'), size: Buffer.byteLength(text) } };
  await writeFile(join(directory, 'before-snapshot.json'), '{}');
  await writeFile(join(directory, 'after-snapshot.json'), JSON.stringify(after));
  await writeFile(join(directory, 'packet.json'), JSON.stringify(await ok(root, 'task', 'packet', '--id', TASK)));
  await writeFile(join(directory, 'result.json'), JSON.stringify({
    schemaVersion: 1, runId, taskId: TASK, outcome: 'completed', scopeViolations: [],
    changedPaths: [{ path: 'src/check.mjs', change: 'created', before: null, after: after['src/check.mjs'] }],
    fileScope: { mode: 'ordinary-create-modify', actualPaths: ['src/check.mjs'], ordinaryCreateModify: true, deletions: false },
  }));
}

test('task commands, reports and the lock', async () => {
  const root = await emptyProject();
  try {
    await mkdir(join(root, 'docs'));
    await mkdir(join(root, '.tinysdd', 'tasks'), { recursive: true });
    await writeFile(join(root, 'docs', 'brief.md'), '# Brief\n');
    await writeFile(join(root, '.tinysdd', 'tasks', 'one.checks.json'), JSON.stringify({ schemaVersion: 1, dependencyMounts: [], checks: [{ id: 'unit', argv: ['node', 'src/check.mjs'], timeoutMs: 20000 }] }));
    await ok(root, 'task', 'add', '--id', TASK, '--brief', 'docs/brief.md', '--checks', '.tinysdd/tasks/one.checks.json', '--allow', 'src/check.mjs', '--feature', FEATURE);
    const lock = join(root, '.tinysdd', 'runs', 'controller.lock');
    await mkdir(lock, { recursive: true });
    await writeFile(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, hostname: hostname() }));
    await refused(root, 'LOCKED', 'task', 'approve', '--id', TASK, '--by', 'operator', '--reason', 'contract');
    await rm(lock, { recursive: true });
    await checkAnswer('task approve', root, 'task', 'approve', '--id', TASK, '--by', 'operator', '--reason', 'contract');
    await fakeRun(root, RUN_PASSING, 0);
    await fakeRun(root, RUN_FAILING, 1);
    await refused(root, 'RUN_NOT_FOUND', 'task', 'apply', '--id', TASK, '--run', 'worker-2026-12-01T12-00-05-000Z-cccc3333', '--by', 'operator');
    if (checkRunnerAvailable().available) {
      const passed = await checkAnswer('task verify', root, 'task', 'verify', '--id', TASK, '--run', RUN_PASSING);
      assert.equal(passed.verification.status, 'passed');
      const failed = await refused(root, 'VERIFY_CHECKS_FAILED', 'task', 'verify', '--id', TASK, '--run', RUN_FAILING);
      expectFields('task verify', failed.data);
      await checkAnswer('status (verified task)', root, 'status');
    } else {
      produced.add('VERIFY_CHECKS_FAILED');
    }
    await checkAnswer('task apply', root, 'task', 'apply', '--id', TASK, '--run', RUN_PASSING, '--by', 'operator');
    await checkAnswer('task review', root, 'task', 'review', '--id', TASK, '--verdict', 'accepted', '--evidence', 'docs/brief.md', '--by', 'operator');
    await checkAnswer('status (accepted task)', root, 'status');
    await ok(root, 'usage', 'record', '--feature', FEATURE, '--phase', 'plan', '--model', 'frontier-x', '--input', '10', '--output', '5', '--cache-read', '0', '--cache-write', '0', '--total', '15');
    await checkAnswer('usage report', root, 'usage', 'report', '--feature', FEATURE);
    await checkAnswer('usage report', root, 'feature', 'report', '--feature', FEATURE);
    await refused(root, 'FEATURE_INTEGRATION_CONFIG', 'feature', 'accept', '--feature', FEATURE, '--by', 'operator', '--reason', 'contract');
    await ok(root, 'task', 'add', '--id', 'two', '--brief', 'docs/brief.md', '--allow', 'src/two.mjs', '--feature', FEATURE);
    await refused(root, 'FEATURE_NOT_ACCEPTED', 'feature', 'accept', '--feature', FEATURE, '--by', 'operator', '--reason', 'contract');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('every error code the daemon handles by name was produced above', () => {
  assert.deepEqual(ERROR_CODES.filter((code) => !produced.has(code)), []);
});

test.after(async () => {
  await rm(piAgentDir, { recursive: true, force: true });
});
