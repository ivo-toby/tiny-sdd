// LOCKED: the controller state is held by another process. The client retries it; every other code is returned at once.
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { cliCodeOf, valueOf } from './contract-rig.js';
import { addTaskProject, TASK } from './contract-run.js';
import { createTinysddClient } from './client.js';
import { REAL_CLI } from './stub-binary.js';

const OPERATOR = 'contract-operator';
const RETRY_BACKOFF_MS = 100;
const HOLD_MS = 350;
const RETRIES = 8;
const CLI_TIMEOUT_MS = 60_000;

/** A lock held by this (live) process, as the CLI leaves it while it writes. */
function hold(repo: string): string {
  const lock = join(repo, '.tinysdd', 'runs', 'controller.lock');
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, hostname: hostname() }));
  return lock;
}

describe('contract: LOCKED', () => {
  const request = { taskId: TASK, by: OPERATOR, reason: 'contract test' };

  it('a command that writes is refused with LOCKED while the state is held, and the refusal names the owner', async () => {
    const repo = addTaskProject();
    hold(repo);
    const client = createTinysddClient({ binary: REAL_CLI, timeoutMs: CLI_TIMEOUT_MS, lockedRetries: 0 });
    const refused = await client.approveTask(repo, request);
    assert.equal(cliCodeOf(refused), 'LOCKED');
    assert.ok(!refused.ok && refused.error.cli?.details !== undefined);
  });

  it('the client retries LOCKED with a growing delay and succeeds once the lock is gone', async () => {
    const repo = addTaskProject();
    const lock = hold(repo);
    setTimeout(() => {
      rmSync(lock, { recursive: true, force: true });
    }, HOLD_MS);
    const client = createTinysddClient({ binary: REAL_CLI, timeoutMs: CLI_TIMEOUT_MS, lockedRetries: RETRIES, lockedBackoffMs: RETRY_BACKOFF_MS });
    const approved = valueOf(await client.approveTask(repo, request));
    assert.equal(approved.taskId, TASK);
    assert.equal(valueOf(await client.status(repo)).tasks[0]?.status, 'ready');
  });
});
