import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { isRecordedDaemon, runsEntryFile } from './daemon-verify.js';
import { stopDaemon } from './daemon.js';
import { pidFilePath } from './paths.js';
import { makeTempDir } from './testing.js';

const children: ChildProcess[] = [];

function idle(script: string, cwd?: string): ChildProcess {
  const child = spawn(process.execPath, [script], { stdio: 'ignore', ...(cwd === undefined ? {} : { cwd }) });
  children.push(child);
  return child;
}

function portOf(address: string | AddressInfo | null): number {
  return typeof address === 'object' && address !== null ? address.port : 0;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function writePidFile(dataDir: string, pid: number, port: number): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(pidFilePath(dataDir), JSON.stringify({ pid, host: '127.0.0.1', port, startedAt: 'x', version: '0', tinysdd: { version: '0', path: '/x' } }));
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  await new Promise<void>((resolve) => probe.close(() => { resolve(); }));
  return portOf(address);
}

after(() => {
  for (const child of children) {
    child.kill('SIGKILL');
  }
});

describe('stop verification', () => {
  const dir = makeTempDir();
  const script = join(dir, 'idle.mjs');
  writeFileSync(script, 'setInterval(() => {}, 1000);\n');

  it('refuses to signal a pid that is not the daemon and tells how to check by hand', async () => {
    const child = idle(script);
    const dataDir = join(dir, 'data-unverified');
    writePidFile(dataDir, child.pid ?? 0, await freePort());
    const stopped = await stopDaemon(dataDir);
    assert.ok(!stopped.ok);
    assert.equal(stopped.error.code, 'STOP_UNVERIFIED');
    assert.match(stopped.error.message, /ps -p \d+ -o args=/);
    assert.equal(alive(child.pid ?? 0), true);
  });

  it('refuses when /health answers with another pid', async () => {
    const child = idle(script);
    const answering = createServer((_request, response) => {
      response.end(JSON.stringify({ ok: true, pid: (child.pid ?? 0) + 1 }));
    });
    await new Promise<void>((resolve) => answering.listen(0, '127.0.0.1', resolve));
    const address = answering.address();
    const port = portOf(address);
    const dataDir = join(dir, 'data-other-pid');
    writePidFile(dataDir, child.pid ?? 0, port);
    const stopped = await stopDaemon(dataDir);
    answering.close();
    assert.ok(!stopped.ok);
    assert.equal(stopped.error.code, 'STOP_UNVERIFIED');
    assert.equal(alive(child.pid ?? 0), true);
  });

  it('accepts a process that runs the entry file, also when started with a relative path', async () => {
    const absolute = idle(script);
    const relative = idle('idle.mjs', dir);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(runsEntryFile(absolute.pid ?? 0, script), true);
    assert.equal(runsEntryFile(relative.pid ?? 0, script), true);
    assert.equal(runsEntryFile(absolute.pid ?? 0, join(dir, 'other.mjs')), false);
    const info = { pid: absolute.pid ?? 0, host: '127.0.0.1', port: await freePort(), startedAt: 'x', version: '0', tinysdd: { version: '0', path: '/x' } };
    assert.equal(await isRecordedDaemon(info, script), true);
  });
});
