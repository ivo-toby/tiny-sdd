import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { applyTask, approveTask, controllerStatus, resolveTaskPacket, reviewTask } from '../../src/controller.mjs';
import { sha256 } from '../../src/fs-utils.mjs';

export const EVIDENCE = '.tinysdd/reviews/evidence.md';

// Run ids must look like the ones workers write; the counter keeps them unique.
let runCounter = 0;
export const nextRun = () => `worker-2026-09-02T10-00-00-000Z-${String(runCounter += 1).padStart(8, '0')}`;

export async function writeFiles(root, files) {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
}

export async function rawState(root) {
  return JSON.parse(await readFile(join(root, '.tinysdd', 'runs', 'controller.json'), 'utf8'));
}

export async function taskOf(root, id) {
  return (await controllerStatus(root)).tasks.find((task) => task.id === id);
}

export const statusOf = async (root, id) => (await taskOf(root, id)).status;

// A retained run: workspace-before and workspace-after hold the trees, result.json names the task.
export async function fakeRun(root, run, { taskId, before = {}, after = {} }) {
  const directory = join(root, '.tinysdd', 'runs', run);
  await mkdir(join(directory, 'workspace-before'), { recursive: true });
  await mkdir(join(directory, 'workspace-after'), { recursive: true });
  await writeFiles(join(directory, 'workspace-before'), before);
  await writeFiles(join(directory, 'workspace-after'), after);
  const snapshot = (files) => {
    const result = Object.create(null);
    for (const [path, content] of Object.entries(files)) {
      const parts = path.split('/');
      for (let index = 1; index < parts.length; index += 1) result[parts.slice(0, index).join('/')] ??= { kind: 'directory', sha256: null, size: null };
      result[path] = { kind: 'file', sha256: sha256(Buffer.from(content)), size: Buffer.byteLength(content) };
    }
    return result;
  };
  await writeFile(join(directory, 'before-snapshot.json'), JSON.stringify(snapshot(before)));
  await writeFile(join(directory, 'after-snapshot.json'), JSON.stringify(snapshot(after)));
  await writeFile(join(directory, 'packet.json'), JSON.stringify(await resolveTaskPacket(root, taskId)));
  const identity = (content) => (content === undefined ? null : { kind: 'file', sha256: sha256(Buffer.from(content)), size: Buffer.byteLength(content) });
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort().flatMap((path) => {
    if (before[path] === after[path]) return [];
    const change = after[path] === undefined ? 'deleted' : before[path] === undefined ? 'created' : 'modified';
    return [{ path, change, before: identity(before[path]), after: identity(after[path]) }];
  });
  await writeFile(join(directory, 'result.json'), JSON.stringify({
    schemaVersion: 1,
    runId: run,
    taskId,
    outcome: 'completed',
    changedPaths: changed,
    scopeViolations: [],
    fileScope: { mode: 'ordinary-create-modify', actualPaths: changed.map(({ path }) => path).sort(), ordinaryCreateModify: true, deletions: false },
  }));
}

// Approve (unless ready), apply a fake run that writes the slice's candidate file, and accept it.
// The retained tree also holds the change's design, unchanged, as a real worker run does.
export async function accept(root, id) {
  if ((await taskOf(root, id)).status !== 'ready') await approveTask(root, { id, by: 'operator', reason: 'scope' });
  const allow = (await rawState(root)).tasks[id].allow;
  const run = nextRun();
  const designPath = `changes/${(await rawState(root)).tasks[id].feature}/design.md`;
  const design = await readFile(join(root, designPath), 'utf8').catch(() => null);
  const shared = design === null ? {} : { [designPath]: design };
  // A candidate the project already holds starts from its current bytes.
  const held = {};
  for (const path of allow) {
    const content = await readFile(join(root, path), 'utf8').catch(() => undefined);
    if (content !== undefined) held[path] = content;
  }
  await fakeRun(root, run, { taskId: id, before: { ...shared, ...held }, after: { ...shared, ...Object.fromEntries(allow.map((path) => [path, `${id}\n`])) } });
  await applyTask(root, { id, run, by: 'operator' });
  await reviewTask(root, { id, verdict: 'accepted', evidence: EVIDENCE, by: 'reviewer' });
}

