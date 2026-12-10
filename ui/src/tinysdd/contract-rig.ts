// What the contract tests share: a real project to run the real CLI on, and the helpers to read a Result.
// The commands and fields they cover are listed in CONTRACT.md next to this file.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareFixture } from '../features/engine-rig.js';
import { isRecord, type Result } from '../result.js';
import { makeTempDir } from '../testing.js';
import { createTinysddClient, type TinysddClient } from './client.js';
import type { ChangeStatus, DocName } from './change-types.js';
import { REAL_CLI } from './stub-binary.js';

export const CHANGE_ID = 'broker-recut';
export const OPERATOR = 'contract-operator';
const CLI_TIMEOUT_MS = 60_000;

/** The real CLI of this checkout, through the daemon's own client. A LOCKED answer is not retried: a test sees it. */
export function contractClient(): TinysddClient {
  return createTinysddClient({ binary: REAL_CLI, timeoutMs: CLI_TIMEOUT_MS, lockedRetries: 0 });
}

/**
 * Points the CLI's profile registry and Pi's agent folder at empty places, so `models` and the preflight of
 * `worker start` do not depend on what is installed on the machine. The client passes this process's environment on.
 */
export function isolateMachine(): void {
  const home = makeTempDir();
  process.env['TINYSDD_CONFIG_DIR'] = join(home, 'config');
  const agent = join(home, 'pi-agent');
  mkdirSync(agent, { recursive: true });
  writeFileSync(join(agent, 'models.json'), JSON.stringify({ providers: {} }));
  process.env['PI_CODING_AGENT_DIR'] = agent;
}

/** Runs a command of the real CLI outside the daemon's client, for the setup a test needs (`task add`); returns the whole envelope. */
export function envelopeOf(repo: string, ...args: string[]): Record<string, unknown> {
  const out = execFileSync(process.execPath, [REAL_CLI, '--json', '--project', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const envelope: unknown = JSON.parse(out);
  assert.ok(isRecord(envelope) && envelope['ok'] === true, out);
  return envelope;
}

/** The `data` of a setup command. */
export function setupCli(repo: string, ...args: string[]): unknown {
  return envelopeOf(repo, ...args)['data'];
}

export function valueOf<T>(result: Result<T>): T {
  if (!result.ok) {
    assert.fail(`${result.error.code}: ${result.error.message}`);
  }
  return result.value;
}

/** The CLI's own error code of a refused command; fails the test when the command did not fail with one. */
export function cliCodeOf(result: Result<unknown>): string {
  if (result.ok) {
    assert.fail('expected the CLI to refuse the command');
  }
  const code = result.error.cli?.code;
  assert.ok(code !== undefined, `expected a CLI error, got ${result.error.code}: ${result.error.message}`);
  return code;
}

function git(repo: string, ...args: string[]): void {
  execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
}

export interface ProjectOptions {
  /** Runs on the copied example before `init`, to give it the shape a test needs. */
  readonly prepare?: (repo: string) => void;
  /** False for a folder that is no project yet: no `init`. */
  readonly init?: boolean;
}

/** A git project holding the artifact-format example (a change `broker-recut` with six slices) at project-relative paths. */
export function makeChangeProject(options: ProjectOptions = {}): string {
  const root = makeTempDir();
  const repo = join(root, 'repo');
  cpSync(prepareFixture(root), repo, { recursive: true });
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 'contract@example.test');
  git(repo, 'config', 'user.name', 'contract');
  options.prepare?.(repo);
  if (options.init !== false) {
    execFileSync(process.execPath, [REAL_CLI, '--json', '--project', repo, 'init'], { stdio: 'ignore' });
  }
  return repo;
}

/** An empty initialised project, for the commands that need no change. */
export function makeEmptyProject(): string {
  const repo = join(makeTempDir(), 'repo');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q');
  execFileSync(process.execPath, [REAL_CLI, '--json', '--project', repo, 'init'], { stdio: 'ignore' });
  return repo;
}

export async function statusOf(client: TinysddClient, repo: string, id = CHANGE_ID): Promise<ChangeStatus> {
  return valueOf(await client.changeStatus(repo, id));
}

/** Approves one document the way the daemon does: the digest it was shown, by an operator label. */
export async function approveDoc(client: TinysddClient, repo: string, doc: DocName, id = CHANGE_ID): Promise<void> {
  const digest = (await statusOf(client, repo, id)).documents[doc].digest;
  assert.ok(digest !== null, `${doc} has no digest`);
  valueOf(await client.changeApprove(repo, { id, doc, by: OPERATOR, digest }));
}

export async function approveAll(client: TinysddClient, repo: string, id = CHANGE_ID): Promise<void> {
  for (const doc of ['brief', 'design', 'slices'] as const) {
    await approveDoc(client, repo, doc, id);
  }
}

export function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value));
}
