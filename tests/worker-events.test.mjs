import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { readWorkerEvents } from '../src/worker-events.mjs';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../bin/tinysdd.mjs', import.meta.url));
const openCodeFixture = await readFile(fileURLToPath(new URL('./fixtures/opencode/run-events.jsonl', import.meta.url)), 'utf8');
const canonicalTmpdir = await realpath(tmpdir());

const PI_RUN = 'worker-2026-01-01T00-00-00-000Z-aaaaaaaa';
const OPENCODE_RUN = 'worker-2026-01-01T00-00-01-000Z-bbbbbbbb';
const checkResponse = { results: [{ checkId: 'unit', run: 1, exitCode: 1, signal: null, timedOut: false, durationMs: 5, tail: 'FAIL', truncated: false }], runs: 1, maxCheckRuns: 3 };
const piLines = [
  { type: 'agent_start' },
  { type: 'message_update', message: { role: 'assistant' } },
  { type: 'tool_execution_start', toolName: 'read', args: { path: 'src/a.txt' } },
  { type: 'tool_execution_end', toolName: 'read', isError: false, result: { content: [{ type: 'text', text: 'before' }] } },
  { type: 'message_end', message: { role: 'assistant', timestamp: 1793000000000, content: [{ type: 'thinking', thinking: 'plan' }, { type: 'text', text: 'Editing now.' }, { type: 'toolCall', name: 'edit' }], usage: { input: 10, output: 2, totalTokens: 12 } } },
  { type: 'tool_execution_start', toolName: 'run_checks', args: {} },
  { type: 'tool_execution_end', toolName: 'run_checks', isError: false, result: { content: [{ type: 'text', text: JSON.stringify(checkResponse) }], details: checkResponse } },
  { type: 'brand_new_event', timestamp: 1793000001000 },
].map((event) => JSON.stringify(event));

async function makeProject() {
  return mkdtemp(join(canonicalTmpdir, 'tinysdd-events-'));
}

async function makeRun(project, id, { stdout, adapter, result } = {}) {
  const directory = join(project, '.tinysdd', 'runs', id);
  await mkdir(directory, { recursive: true });
  if (stdout !== undefined) await writeFile(join(directory, 'stdout.jsonl'), stdout);
  if (adapter !== undefined) await writeFile(join(directory, 'runtime.json'), JSON.stringify({ schemaVersion: 1, adapter }));
  if (result !== undefined) await writeFile(join(directory, 'result.json'), JSON.stringify(result));
  return directory;
}

async function listing(root) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries.map((entry) => `${join(entry.parentPath, entry.name)}${entry.isDirectory() ? '/' : ''}`).sort();
}

async function withProject(fn) {
  const project = await makeProject();
  try {
    await fn(project);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
}

test('normalizes a Pi run into kinds, fields and stable 1-based indexes', () => withProject(async (project) => {
  await makeRun(project, PI_RUN, { stdout: `${piLines.join('\n')}\n`, adapter: 'pi', result: { outcome: 'completed' } });
  const data = await readWorkerEvents(project, PI_RUN);
  assert.deepEqual(data.events.map((event) => [event.index, event.kind]), [
    [1, 'tool_call'], [2, 'tool_result'], [3, 'reasoning'], [4, 'assistant_text'], [5, 'usage'],
    [6, 'tool_call'], [7, 'check_run'], [8, 'other'], [9, 'outcome'],
  ]);
  assert.deepEqual(data.events[0], { index: 1, time: null, kind: 'tool_call', tool: 'read', path: 'src/a.txt' });
  assert.deepEqual(data.events[3], { index: 4, time: new Date(1793000000000).toISOString(), kind: 'assistant_text', text: 'Editing now.', truncated: false });
  assert.deepEqual(data.events[4], { index: 5, time: new Date(1793000000000).toISOString(), kind: 'usage', input: 10, output: 2, reasoning: null, totalTokens: 12 });
  assert.deepEqual(data.events[6], { index: 7, time: null, kind: 'check_run', checkId: 'unit', run: 1, exitCode: 1, timedOut: false, passed: false, text: 'FAIL', truncated: false });
  assert.equal(data.events[7].type, 'brand_new_event');
  assert.equal(data.events[7].time, new Date(1793000001000).toISOString());
  assert.equal(data.runner, 'pi');
  assert.equal(data.complete, true);
  assert.equal(data.outcome, 'completed');
  assert.equal(data.nextCursor, 9);
  assert.equal(data.hasMore, false);
}));

test('normalizes an OpenCode run from the recorded fixture', () => withProject(async (project) => {
  await makeRun(project, OPENCODE_RUN, { stdout: openCodeFixture, adapter: 'opencode' });
  const data = await readWorkerEvents(project, OPENCODE_RUN);
  assert.equal(data.runner, 'opencode');
  assert.deepEqual(data.events.map((event) => event.kind), [
    'tool_call', 'tool_result', 'assistant_text', 'tool_call', 'tool_result', 'usage',
    'tool_call', 'tool_result', 'assistant_text', 'usage',
  ]);
  assert.deepEqual(data.events[0], { index: 1, time: new Date(1793000000400).toISOString(), kind: 'tool_call', tool: 'read', path: 'src/allowed.txt' });
  assert.deepEqual(data.events[7], { index: 8, time: new Date(1793000001300).toISOString(), kind: 'tool_result', tool: 'shell', ok: false, text: 'Permission denied: shell', truncated: false });
  assert.equal(data.events[5].input, 812);
  assert.equal(data.complete, false);
  assert.equal(data.outcome, null);
}));

test('an OpenCode run_checks call becomes check_run events', () => withProject(async (project) => {
  const line = JSON.stringify({ type: 'tool_use', timestamp: 1793000000400, part: { type: 'tool', tool: 'run_checks', state: { status: 'completed', input: {}, output: JSON.stringify(checkResponse) } } });
  await makeRun(project, OPENCODE_RUN, { stdout: `${line}\n`, adapter: 'opencode' });
  const data = await readWorkerEvents(project, OPENCODE_RUN);
  assert.deepEqual(data.events.map((event) => event.kind), ['tool_call', 'check_run']);
  assert.equal(data.events[1].checkId, 'unit');
  assert.equal(data.events[1].passed, false);
}));

test('a run without a recorded runner is read as Pi, an unregistered runner is refused', () => withProject(async (project) => {
  await makeRun(project, PI_RUN, { stdout: `${piLines[2]}\n` });
  assert.equal((await readWorkerEvents(project, PI_RUN)).runner, 'pi');
  await makeRun(project, OPENCODE_RUN, { stdout: '{}\n', adapter: 'nope' });
  await assert.rejects(readWorkerEvents(project, OPENCODE_RUN), { code: 'RUN_RUNNER_UNKNOWN' });
}));

test('bounds long text and flags it as truncated', () => withProject(async (project) => {
  const long = 'x'.repeat(5000);
  const line = JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: long }] } });
  await makeRun(project, PI_RUN, { stdout: `${line}\n`, adapter: 'pi' });
  const [event] = (await readWorkerEvents(project, PI_RUN)).events;
  assert.equal(event.text.length, 4000);
  assert.equal(event.truncated, true);
}));

test('--after and --limit page through the events with a cursor', () => withProject(async (project) => {
  await makeRun(project, PI_RUN, { stdout: `${piLines.join('\n')}\n`, adapter: 'pi', result: { outcome: 'completed' } });
  const first = await readWorkerEvents(project, PI_RUN, { limit: 4 });
  assert.deepEqual(first.events.map((event) => event.index), [1, 2, 3, 4]);
  assert.equal(first.hasMore, true);
  assert.equal(first.complete, false);
  assert.equal(first.nextCursor, 4);
  const second = await readWorkerEvents(project, PI_RUN, { after: first.nextCursor, limit: 4 });
  assert.deepEqual(second.events.map((event) => event.index), [5, 6, 7, 8]);
  assert.equal(second.hasMore, true);
  const last = await readWorkerEvents(project, PI_RUN, { after: second.nextCursor, limit: 4 });
  assert.deepEqual(last.events.map((event) => event.kind), ['outcome']);
  assert.equal(last.hasMore, false);
  assert.equal(last.complete, true);
  const none = await readWorkerEvents(project, PI_RUN, { after: 9 });
  assert.deepEqual(none.events, []);
  assert.equal(none.nextCursor, 9);
  assert.equal(none.complete, true);
}));

test('a growing file: a partial last line waits until it is complete and indexes stay stable', () => withProject(async (project) => {
  const directory = await makeRun(project, PI_RUN, { stdout: `${piLines[2]}\n${piLines[4].slice(0, 40)}`, adapter: 'pi' });
  const first = await readWorkerEvents(project, PI_RUN);
  assert.deepEqual(first.events.map((event) => event.kind), ['tool_call']);
  assert.equal(first.complete, false);
  await appendFile(join(directory, 'stdout.jsonl'), `${piLines[4].slice(40)}\n`);
  const second = await readWorkerEvents(project, PI_RUN, { after: first.nextCursor });
  assert.deepEqual(second.events.map((event) => [event.index, event.kind]), [[2, 'reasoning'], [3, 'assistant_text'], [4, 'usage']]);
  assert.equal(second.complete, false);
  await writeFile(join(directory, 'result.json'), JSON.stringify({ outcome: 'failed' }));
  const third = await readWorkerEvents(project, PI_RUN, { after: second.nextCursor });
  assert.deepEqual(third.events.map((event) => [event.index, event.kind, event.outcome]), [[5, 'outcome', 'failed']]);
  assert.equal(third.complete, true);
}));

test('errors: unknown run, missing output, rejected run ids', () => withProject(async (project) => {
  await assert.rejects(readWorkerEvents(project, PI_RUN), { code: 'RUN_NOT_FOUND' });
  await makeRun(project, PI_RUN, { adapter: 'pi' });
  await assert.rejects(readWorkerEvents(project, PI_RUN), { code: 'RUN_OUTPUT_MISSING' });
  for (const id of ['../x', 'worker-a/../../b', 'worker-a/b', '..', '', 'launch-0123', 'worker-', undefined]) {
    await assert.rejects(readWorkerEvents(project, id), { code: 'INVALID_RUN_ID' }, String(id));
  }
}));

test('a symlinked stdout.jsonl is refused', () => withProject(async (project) => {
  const directory = await makeRun(project, PI_RUN, { adapter: 'pi' });
  await writeFile(join(project, 'elsewhere.jsonl'), `${piLines[2]}\n`);
  await symlink(join(project, 'elsewhere.jsonl'), join(directory, 'stdout.jsonl'));
  await assert.rejects(readWorkerEvents(project, PI_RUN), { code: 'INVALID_FILE' });
}));

test('reading creates no files or directories, also in a project without runs', () => withProject(async (project) => {
  const empty = await listing(project);
  await assert.rejects(readWorkerEvents(project, PI_RUN), { code: 'RUN_NOT_FOUND' });
  assert.deepEqual(await listing(project), empty);
  await makeRun(project, PI_RUN, { stdout: `${piLines.join('\n')}\n`, adapter: 'pi', result: { outcome: 'completed' } });
  const before = await listing(project);
  await readWorkerEvents(project, PI_RUN);
  await readWorkerEvents(project, PI_RUN, { after: 3, limit: 2 });
  assert.deepEqual(await listing(project), before);
}));

async function invoke(...args) {
  try {
    const result = await exec(process.execPath, [cli, ...args], { env: { ...process.env, TYPESAFE_API_KEY: 'stub' } });
    return { status: 0, ...result };
  } catch (error) {
    return { status: error.code, stdout: error.stdout, stderr: error.stderr };
  }
}

test('CLI: worker events of a run that ended with tool_limit still succeeds', () => withProject(async (project) => {
  await makeRun(project, PI_RUN, { stdout: `${piLines.join('\n')}\n`, adapter: 'pi', result: { outcome: 'tool_limit' } });
  const result = await invoke('--json', '--project', project, 'worker', 'events', '--run', PI_RUN);
  assert.equal(result.status, 0);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.data.outcome, 'tool_limit');
  assert.equal(parsed.data.events.length, 9);
}));

test('CLI: worker events in JSON and human mode, and its argument errors', () => withProject(async (project) => {
  await makeRun(project, PI_RUN, { stdout: `${piLines.join('\n')}\n`, adapter: 'pi', result: { outcome: 'completed' } });
  const json = await invoke('--json', '--project', project, 'worker', 'events', '--run', PI_RUN, '--after', '5', '--limit', '2');
  assert.equal(json.status, 0);
  const lines = json.stdout.trim().split('\n');
  assert.equal(lines.length, 1);
  const parsed = JSON.parse(lines[0]);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.data.events.map((event) => event.index), [6, 7]);
  assert.equal(parsed.data.nextCursor, 7);
  assert.equal(parsed.data.hasMore, true);

  const human = await invoke('--project', project, 'worker', 'events', '--run', PI_RUN);
  assert.equal(human.status, 0);
  const rows = human.stdout.trimEnd().split('\n');
  assert.equal(rows.length, 10);
  assert.match(rows[0], /^1 --:--:-- tool_call read src\/a\.txt$/u);
  assert.equal(rows[3], `4 ${new Date(1793000000000).toISOString().slice(11, 19)} assistant_text Editing now.`);
  assert.match(rows[6], /^7 --:--:-- check_run unit failed \(exit 1\)$/u);
  assert.equal(rows[9], 'next --after 9 (complete, outcome completed)');

  const clamped = await invoke('--json', '--project', project, 'worker', 'events', '--run', PI_RUN, '--limit', '99999');
  assert.equal(JSON.parse(clamped.stdout).data.events.length, 9);
  for (const bad of [['--after', '-1'], ['--after', 'x'], ['--limit', '0'], ['--limit', '1.5']]) {
    const result = await invoke('--json', '--project', project, 'worker', 'events', '--run', PI_RUN, ...bad);
    assert.equal(result.status, 1, bad.join(' '));
    assert.equal(JSON.parse(result.stdout).error.code, 'INVALID_ARGUMENT', bad.join(' '));
  }
  const unknown = await invoke('--json', '--project', project, 'worker', 'events', '--run', 'worker-nope');
  assert.equal(JSON.parse(unknown.stdout).error.code, 'RUN_NOT_FOUND');
  const rejected = await invoke('--json', '--project', project, 'worker', 'events', '--run', '../x');
  assert.equal(JSON.parse(rejected.stdout).error.code, 'INVALID_RUN_ID');
  const missing = await invoke('--json', '--project', project, 'worker', 'events');
  assert.equal(JSON.parse(missing.stdout).error.code, 'INVALID_ARGUMENT');
}));

test('CLI: worker-written control characters and line breaks never split or fake a printed event', () => withProject(async (project) => {
  const lines = [
    { type: 'tool_execution_start', toolName: 'read', args: { path: 'src/a\nunit passed' } },
    { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Editing\u001b[31m now\u0007 and\u202e reversed' }] } },
  ].map((event) => JSON.stringify(event));
  await makeRun(project, PI_RUN, { stdout: `${lines.join('\n')}\n`, adapter: 'pi', result: { outcome: 'completed' } });
  const human = await invoke('--project', project, 'worker', 'events', '--run', PI_RUN);
  assert.equal(human.status, 0);
  assert.deepEqual(human.stdout.split('\n'), [
    '1 --:--:-- tool_call read src/a unit passed',
    '2 --:--:-- assistant_text Editing [31m now and reversed',
    '3 --:--:-- outcome completed',
    'next --after 3 (complete, outcome completed)',
    '',
  ]);
  const json = await invoke('--json', '--project', project, 'worker', 'events', '--run', PI_RUN);
  const parsed = JSON.parse(json.stdout);
  assert.equal(parsed.data.events[0].path, 'src/a\nunit passed');
  assert.equal(parsed.data.events[1].text, 'Editing\u001b[31m now\u0007 and\u202e reversed');
}));
