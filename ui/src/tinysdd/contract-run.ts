// A project with one registered task and runs faked on disk the way tests/task-verify.test.mjs fakes them: the worker
// itself needs a model (a gap, see CONTRACT.md), but `task apply`, `task verify` and `task review` only read the run folder.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { envelopeOf, makeEmptyProject, setupCli, writeJson } from './contract-rig.js';

export const TASK = 'one';
export const FEATURE = 'feat-one';
export const RUN_PASSING = 'worker-2026-12-01T10-00-05-000Z-aaaa1111';
export const RUN_FAILING = 'worker-2026-12-01T11-00-05-000Z-bbbb2222';
export const RUN_MISSING = 'worker-2026-12-01T12-00-05-000Z-cccc3333';
const CHECKS = '.tinysdd/tasks/one.checks.json';
const CANDIDATE = 'src/check.mjs';
const CHECK_TIMEOUT_MS = 20_000;

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function snapshotOf(files: Readonly<Record<string, string>>): Record<string, unknown> {
  const entries: Record<string, unknown> = {};
  for (const [path, text] of Object.entries(files)) {
    const parts = path.split('/');
    for (let index = 1; index < parts.length; index += 1) {
      entries[parts.slice(0, index).join('/')] ??= { kind: 'directory', sha256: null, size: null };
    }
    entries[path] = { kind: 'file', sha256: sha256(text), size: Buffer.byteLength(text) };
  }
  return entries;
}

/** A run that ended `completed` with one candidate file; `exitCode` is what the check `node src/check.mjs` will return. */
export function fakeRun(repo: string, runId: string, exitCode: number): void {
  const directory = join(repo, '.tinysdd', 'runs', runId);
  const files = { [CANDIDATE]: `process.exit(${String(exitCode)});\n` };
  mkdirSync(join(directory, 'workspace-before'), { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, 'workspace-after', path)), { recursive: true });
    writeFileSync(join(directory, 'workspace-after', path), text);
  }
  writeFileSync(join(directory, 'before-snapshot.json'), '{}');
  writeJson(join(directory, 'after-snapshot.json'), snapshotOf(files));
  writeJson(join(directory, 'packet.json'), setupCli(repo, 'task', 'packet', `--id=${TASK}`));
  writeJson(join(directory, 'result.json'), {
    schemaVersion: 1,
    runId,
    taskId: TASK,
    outcome: 'completed',
    changedPaths: Object.entries(files).map(([path, text]) => ({ path, change: 'created', before: null, after: { kind: 'file', sha256: sha256(text), size: Buffer.byteLength(text) } })),
    scopeViolations: [],
    fileScope: { mode: 'ordinary-create-modify', actualPaths: Object.keys(files), ordinaryCreateModify: true, deletions: false },
  });
}

/**
 * An initialised project with task `one` of feature `feat-one`, approved, and its two faked runs: one whose check passes
 * and one whose check fails. `onApproved` gets the envelope `task approve` printed.
 */
export function makeTaskProject(onApproved?: (envelope: Record<string, unknown>) => void): string {
  const repo = addTaskProject();
  const approved = envelopeOf(repo, 'task', 'approve', `--id=${TASK}`, '--by=contract-operator', '--reason=contract test');
  onApproved?.(approved);
  fakeRun(repo, RUN_PASSING, 0);
  fakeRun(repo, RUN_FAILING, 1);
  return repo;
}

/** The same project before the approval: task `one` is pending. */
export function addTaskProject(): string {
  const repo = makeEmptyProject();
  mkdirSync(join(repo, 'docs'));
  mkdirSync(join(repo, '.tinysdd', 'tasks'), { recursive: true });
  writeFileSync(join(repo, 'docs', 'brief.md'), '# Brief\n');
  writeJson(join(repo, CHECKS), { schemaVersion: 1, dependencyMounts: [], checks: [{ id: 'unit', argv: ['node', CANDIDATE], timeoutMs: CHECK_TIMEOUT_MS }] });
  setupCli(repo, 'task', 'add', `--id=${TASK}`, '--brief=docs/brief.md', `--checks=${CHECKS}`, `--allow=${CANDIDATE}`, `--feature=${FEATURE}`);
  return repo;
}
