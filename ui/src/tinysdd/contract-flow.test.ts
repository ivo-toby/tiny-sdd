// The whole path of a change on the real CLI, with the shapes real plans have (#276 passed every test on a smaller shape).
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { isRecord } from '../result.js';
import { approveAll, CHANGE_ID, contractClient, makeChangeProject, OPERATOR, readJson, statusOf, valueOf, writeJson } from './contract-rig.js';
import { parseChangeRegistered } from './parse-change.js';

const client = contractClient();
const SLICES = join('changes', CHANGE_ID, 'slices');
/** An existing file a slice protects and no slice cites as an interface (#276). */
const PROTECTED_ONLY = 'src/legacy-config.mjs';
const PROTECTED_ONLY_TEXT = 'export const legacy = true;\n';
/** A file that is an interface of other slices and protected by this one. */
const INTERFACE_PROTECTED = 'src/entrypoint.mjs';
const PARTS = ['broker-s1', 'broker-s2', 'broker-s3', 'broker-s4', 'broker-s5a', 'broker-s5b'];

function editJson(path: string, key: string, edit: (current: unknown) => unknown): void {
  const value = readJson(path);
  assert.ok(isRecord(value));
  writeJson(path, { ...value, [key]: edit(value[key]) });
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/** s1 protects a file nobody cites, s3 protects an interface file, s2 declares a dependency mount; s5b already depends on s5a. */
function realisticPlan(repo: string, options: { readonly mountExists: boolean }): void {
  writeFileSync(join(repo, PROTECTED_ONLY), PROTECTED_ONLY_TEXT);
  editJson(join(repo, SLICES, 's1', 'slice.json'), 'protect', (protect) => [...strings(protect), PROTECTED_ONLY]);
  editJson(join(repo, SLICES, 's3', 'slice.json'), 'protect', (protect) => [...strings(protect), INTERFACE_PROTECTED]);
  editJson(join(repo, SLICES, 's2', 'checks.json'), 'dependencyMounts', () => ['node_modules']);
  if (options.mountExists) {
    mkdirSync(join(repo, 'node_modules'));
    writeFileSync(join(repo, 'node_modules', 'present.txt'), 'installed\n');
  }
}

const mounted = (project: string): void => {
  realisticPlan(project, { mountExists: true });
};
const unmounted = (project: string): void => {
  realisticPlan(project, { mountExists: false });
};

describe('contract: brief, design and slices to registered parts', () => {
  it('registers every part of a realistic plan with its protected files and dependencies', async () => {
    const repo = makeChangeProject({ prepare: mounted });
    await approveAll(client, repo);
    const registered = valueOf(await client.changeRegister(repo, CHANGE_ID));
    assert.deepEqual(registered.registered, PARTS);
    assert.deepEqual([registered.warnings, registered.stage], [[], 'build']);
    assert.equal((await statusOf(client, repo)).registration.complete, true);

    const status = valueOf(await client.status(repo, CHANGE_ID));
    assert.deepEqual(status.tasks.map((task) => task.id), PARTS);
    const byId = new Map(status.tasks.map((task) => [task.id, task]));
    assert.deepEqual(byId.get('broker-s1')?.protect.filter((path) => path === PROTECTED_ONLY), [PROTECTED_ONLY]);
    assert.deepEqual(byId.get('broker-s3')?.protect.filter((path) => path === INTERFACE_PROTECTED), [INTERFACE_PROTECTED]);
    const preparation = byId.get('broker-s1')?.raw['preparation'];
    assert.ok(Array.isArray(preparation));
    const entry = preparation.find((item): item is Record<string, unknown> => isRecord(item) && item['path'] === PROTECTED_ONLY);
    assert.deepEqual([entry?.['exists'], entry?.['bytes']], [true, PROTECTED_ONLY_TEXT.length]);
    const last = byId.get('broker-s5b');
    assert.deepEqual([last?.dependsOn, last?.blockedBy, last?.status], [['broker-s5a'], ['broker-s5a'], 'blocked']);
    assert.ok(status.tasks.filter((task) => task.id !== 'broker-s5b').every((task) => task.blockedBy.length === 0));
    assert.ok(status.tasks.every((task) => task.feature === CHANGE_ID));
  });

  it('makes the first part ready once the operator approves it', async () => {
    const repo = makeChangeProject({ prepare: mounted });
    await approveAll(client, repo);
    valueOf(await client.changeRegister(repo, CHANGE_ID));
    assert.deepEqual(valueOf(await client.next(repo)).next, { action: 'pending_approval', taskId: 'broker-s1' });
    valueOf(await client.approveTask(repo, { taskId: 'broker-s1', by: OPERATOR, reason: 'contract test' }));
    const ready = valueOf(await client.next(repo));
    assert.equal(ready.tasks.find((task) => task.id === 'broker-s1')?.status, 'ready');
    assert.deepEqual(ready.next, { action: 'ready', taskId: 'broker-s1' });
  });

  it('DEPENDENCY_MOUNT_MISSING: a declared mount whose folder is missing is a register warning, not a refusal (#278)', async () => {
    const repo = makeChangeProject({ prepare: unmounted });
    await approveAll(client, repo);
    const raw = valueOf(await client.run(repo, ['change', 'register', `--id=${CHANGE_ID}`]));
    assert.ok(isRecord(raw) && Array.isArray(raw['warnings']) && Array.isArray(raw['registered']));
    assert.equal(raw['registered'].length, PARTS.length);
    const warning = raw['warnings'].find((item): item is Record<string, unknown> => isRecord(item) && item['code'] === 'DEPENDENCY_MOUNT_MISSING');
    assert.ok(warning !== undefined, JSON.stringify(raw['warnings']));
    assert.equal(warning['taskId'], 'broker-s2');
    assert.match(String(warning['message']), /node_modules/u);
    // The daemon's parser drops the code and keeps the sentence; the page tells the two apart by the launch's error code instead.
    const parsed = valueOf(parseChangeRegistered(raw));
    assert.deepEqual(parsed.warnings, [warning['message']]);
  });
});
