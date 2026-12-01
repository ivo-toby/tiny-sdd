import assert from 'node:assert/strict';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { acquirePidFile, inspectPidFile, isProcessAlive, releasePidFile, type PidInfo } from './pidfile.js';
import { makeTempDir } from './testing.js';

const DEAD_PID = 2 ** 22 + 12345;

function info(pid: number): PidInfo {
  return { pid, host: '127.0.0.1', port: 4817, startedAt: '2026-01-01T00:00:00.000Z', version: '0.17.3', tinysdd: { version: '0.17.3', path: '/t' } };
}

describe('isProcessAlive', () => {
  it('is true for this process and false for a pid that does not exist', () => {
    assert.equal(isProcessAlive(process.pid), true);
    assert.equal(isProcessAlive(DEAD_PID), false);
  });
});

describe('pid file', () => {
  it('is absent before it is written', () => {
    assert.deepEqual(inspectPidFile(join(makeTempDir(), 'x.pid')), { ok: true, value: { state: 'absent' } });
  });

  it('is written with mode 0600 and read back as running', () => {
    const file = join(makeTempDir(), 'nested', 'x.pid');
    assert.equal(acquirePidFile(file, info(process.pid)).ok, true);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(inspectPidFile(file), { ok: true, value: { state: 'running', info: info(process.pid) } });
  });

  it('leaves no temporary file behind', () => {
    const dir = makeTempDir();
    acquirePidFile(join(dir, 'x.pid'), info(process.pid));
    assert.equal(existsSync(join(dir, `x.pid.${String(process.pid)}.tmp`)), false);
  });

  it('refuses a second acquire while a live process owns it, and keeps the first owner', () => {
    const file = join(makeTempDir(), 'x.pid');
    acquirePidFile(file, info(process.pid));
    const second = acquirePidFile(file, { ...info(process.ppid), port: 9999 });
    assert.deepEqual(second.ok ? undefined : second.error, {
      code: 'ALREADY_RUNNING',
      message: `tiny-sdd-ui is already running (pid ${String(process.pid)}, http://127.0.0.1:4817).`,
    });
    assert.deepEqual(inspectPidFile(file), { ok: true, value: { state: 'running', info: info(process.pid) } });
  });

  it('reports a pid file of a dead process as stale and replaces it', () => {
    const file = join(makeTempDir(), 'x.pid');
    writeFileSync(file, JSON.stringify(info(DEAD_PID)));
    assert.deepEqual(inspectPidFile(file), { ok: true, value: { state: 'stale' } });
    assert.equal(acquirePidFile(file, info(process.pid)).ok, true);
    assert.deepEqual(inspectPidFile(file), { ok: true, value: { state: 'running', info: info(process.pid) } });
  });

  it('treats a corrupt file as stale and replaces it', () => {
    const file = join(makeTempDir(), 'x.pid');
    writeFileSync(file, 'garbage');
    assert.deepEqual(inspectPidFile(file), { ok: true, value: { state: 'stale' } });
    assert.equal(acquirePidFile(file, info(process.pid)).ok, true);
  });

  it('is removed by its owner but not by another pid', () => {
    const file = join(makeTempDir(), 'x.pid');
    acquirePidFile(file, info(process.pid));
    releasePidFile(file, DEAD_PID);
    assert.equal(existsSync(file), true);
    releasePidFile(file, process.pid);
    assert.equal(existsSync(file), false);
  });
});
