import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { Result } from '../result.js';
import { makeTempDir } from '../testing.js';
import { createTinysddClient } from './client.js';
import { parseChangeHelp, parseChangeList, parseChangeStatus } from './parse-change.js';
import { REAL_CLI } from './stub-binary.js';

function value<T>(result: Result<T>): T {
  if (!result.ok) {
    assert.fail(`${result.error.code}: ${result.error.message}`);
  }
  return result.value;
}

describe('the change commands against the real CLI of this checkout', () => {
  const client = createTinysddClient({ binary: REAL_CLI, timeoutMs: 20_000 });

  function project(): string {
    const root = makeTempDir();
    execFileSync(process.execPath, [REAL_CLI, '--json', '--project', root, 'init'], { stdio: 'ignore' });
    return root;
  }

  it('lists the six subcommands this loop needs', async () => {
    const names = value(await client.changeCommands(project()));
    for (const name of ['new', 'list', 'status', 'approve', 'skip', 'register']) {
      assert.ok(names.includes(name), name);
    }
  });

  it('creates a change, lists it, reads its status, and approves, skips and registers through the CLI only', async () => {
    const root = project();
    assert.deepEqual(value(await client.changeNew(root, 'login', 'Login')), { id: 'login', title: 'Login', stage: 'idea' });
    const [entry] = value(await client.changeList(root));
    assert.equal(entry?.id, 'login');
    assert.equal(entry.documents?.brief.state, 'missing');
    const missing = await client.changeStatus(root, 'nothing');
    assert.ok(!missing.ok);
    assert.equal(missing.error.cli?.code, 'CHANGE_NOT_FOUND');
    mkdirSync(join(root, 'changes', 'login'), { recursive: true });
    writeFileSync(join(root, 'changes', 'login', 'proposal.md'), '# Login\n\nUsers can sign in.\n');
    const status = value(await client.changeStatus(root, 'login'));
    assert.equal(status.documents.brief.state, 'draft');
    assert.deepEqual(status.documents.brief.approvable, { ok: true });
    const digest = status.documents.brief.digest ?? '';
    const stale = await client.changeApprove(root, { id: 'login', doc: 'brief', by: 'ivo', digest: '0'.repeat(64) });
    assert.ok(!stale.ok);
    assert.equal(stale.error.cli?.code, 'CHANGE_DIGEST_MISMATCH');
    value(await client.changeApprove(root, { id: 'login', doc: 'brief', by: 'ivo', digest }));
    assert.equal(value(await client.changeStatus(root, 'login')).documents.brief.approval?.by, 'ivo');
    value(await client.changeSkip(root, { id: 'login', by: 'ivo', reason: 'small' }));
    assert.equal(value(await client.changeStatus(root, 'login')).documents.design.state, 'skipped');
    const registered = await client.changeRegister(root, 'login');
    assert.ok(!registered.ok);
    assert.equal(registered.error.cli?.code, 'CHANGE_DOC_NOT_APPROVED');
  });

  it('passes a value that starts with a dash as a value, never as a flag', async () => {
    const root = project();
    assert.equal(value(await client.changeNew(root, 'dash', '--help')).title, '--help');
  });
});

describe('the change parsers refuse output they do not understand', () => {
  it('names the field that is wrong and keeps the error code', () => {
    for (const result of [parseChangeStatus({ schemaVersion: 1 }), parseChangeList({ schemaVersion: 1, changes: 'x' }), parseChangeHelp({})]) {
      assert.ok(!result.ok);
      assert.equal(result.error.code, 'TINYSDD_INVALID_OUTPUT');
    }
  });
});
