import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, normalize } from 'node:path';
import type { Fingerprint } from './guard.js';
import type { StoredDocLoop } from './store.js';

const GIT_TIMEOUT_MS = 30_000;

/**
 * The feature tests of a plan. TinySDD's validator wants every file in `featureTests` of `change.json` to exist before the plan
 * is approved: the model that writes the plan writes them, and the workers may never change them. They lie in the project's
 * test folder, so they are the one thing the writer of the slices may write outside `changes/<id>/`.
 */
export function plannedTests(projectPath: string, featureId: string): readonly string[] {
  try {
    const plan: unknown = JSON.parse(readFileSync(join(projectPath, 'changes', featureId, 'change.json'), 'utf8'));
    const listed: unknown = typeof plan === 'object' && plan !== null ? Object.entries(plan).find(([key]) => key === 'featureTests')?.[1] : undefined;
    const names: unknown[] = Array.isArray(listed) ? listed : [];
    return names.filter((name): name is string => typeof name === 'string' && safe(name));
  } catch {
    return [];
  }
}

/** A plain project-relative path: no way out of the project, not into git's or TinySDD's own folders, not into the changes. */
function safe(name: string): boolean {
  const clean = normalize(name);
  return clean === name && !name.startsWith('/') && !name.startsWith('..') && !/^(?:\.git|\.tinysdd|changes)(?:\/|$)/u.test(name);
}

/** Which of the paths git tracks: files of the project that were committed, which the writer may never change. */
function tracked(projectPath: string, paths: readonly string[]): Promise<ReadonlySet<string> | null> {
  return new Promise((resolve) => {
    execFile('git', ['-c', 'core.quotepath=off', 'ls-files', '-z', '--', ...paths], { cwd: projectPath, timeout: GIT_TIMEOUT_MS, encoding: 'utf8' }, (error, stdout) => {
      resolve(error === null ? new Set(stdout.split('\0').filter((name) => name !== '')) : null);
    });
  });
}

/** The test files earlier turns of this document were allowed to write. */
export function writtenTests(loop: StoredDocLoop | undefined): ReadonlySet<string> {
  return new Set((loop?.rounds ?? []).flatMap((round) => round.writer.tests ?? []));
}

export interface TestWrites {
  /** Changes outside the change's folder that are feature tests the writer may write. */
  readonly accepted: readonly string[];
  /** Every other change outside: these stop the stage. */
  readonly refused: readonly string[];
}

/**
 * Sorts what a writer turn changed outside the change's folder. A path is accepted only when the plan names it as a feature
 * test, git does not track it (so it is no file of the project), and it is new in this turn or was written by an earlier turn
 * of this document (so it is no uncommitted file of the operator).
 */
export async function sortTestWrites(input: { readonly projectPath: string; readonly featureId: string; readonly outside: readonly string[]; readonly baseline: Fingerprint; readonly earlier: ReadonlySet<string> }): Promise<TestWrites> {
  const planned = new Set(plannedTests(input.projectPath, input.featureId));
  const candidates = input.outside.filter((path) => planned.has(path) && (!input.baseline.has(path) || input.earlier.has(path)));
  const known = candidates.length === 0 ? new Set<string>() : await tracked(input.projectPath, candidates);
  // Without an answer from git nothing is accepted: the guard fails closed.
  const accepted = known === null ? [] : candidates.filter((path) => !known.has(path));
  return { accepted, refused: input.outside.filter((path) => !accepted.includes(path)) };
}
