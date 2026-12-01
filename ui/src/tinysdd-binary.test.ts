import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  locateBinary,
  readBinaryVersion,
  requireMinimumVersion,
  resolveBinary,
} from './tinysdd-binary.js';
import { makeTempDir, writeStubBinary } from './testing.js';

interface Fixture {
  readonly configured: string;
  readonly fromEnv: string;
  readonly sibling: string;
  readonly onPathDir: string;
  readonly onPath: string;
  readonly missing: string;
}

function makeFixture(): Fixture {
  const root = makeTempDir();
  return {
    configured: writeStubBinary(root, 'configured', '1.0.0'),
    fromEnv: writeStubBinary(root, 'from-env', '2.0.0'),
    sibling: writeStubBinary(root, 'sibling', '3.0.0'),
    onPathDir: join(root, 'pathdir'),
    onPath: writeStubBinary(makeTempDir(), 'tinysdd', '4.0.0'),
    missing: join(root, 'does-not-exist'),
  };
}

function located(sources: Parameters<typeof locateBinary>[0]): string | undefined {
  const result = locateBinary(sources);
  return result.ok ? result.value : undefined;
}

describe('locateBinary order', () => {
  it('prefers the configured path over everything else', () => {
    const f = makeFixture();
    const env = { TINYSDD_BIN: f.fromEnv, PATH: join(f.onPath, '..') };
    assert.equal(located({ configured: f.configured, env, siblingPath: f.sibling }), f.configured);
  });

  it('uses TINYSDD_BIN when nothing is configured', () => {
    const f = makeFixture();
    const env = { TINYSDD_BIN: f.fromEnv, PATH: join(f.onPath, '..') };
    assert.equal(located({ env, siblingPath: f.sibling }), f.fromEnv);
  });

  it('uses the sibling checkout before PATH', () => {
    const f = makeFixture();
    assert.equal(located({ env: { PATH: join(f.onPath, '..') }, siblingPath: f.sibling }), f.sibling);
  });

  it('falls back to tinysdd on PATH', () => {
    const f = makeFixture();
    const env = { PATH: `${f.onPathDir}:${join(f.onPath, '..')}` };
    assert.equal(located({ env, siblingPath: f.missing }), f.onPath);
  });

  it('fails with BINARY_NOT_FOUND when nothing is found', () => {
    const f = makeFixture();
    const result = locateBinary({ env: { PATH: f.onPathDir }, siblingPath: f.missing });
    assert.equal(result.ok ? undefined : result.error.code, 'BINARY_NOT_FOUND');
  });

  it('does not fall through when a named binary is missing', () => {
    const f = makeFixture();
    const configured = locateBinary({ configured: f.missing, env: { TINYSDD_BIN: f.fromEnv }, siblingPath: f.sibling });
    assert.equal(configured.ok ? undefined : configured.error.message, `The tinysdd binary named by tinysddBin in the config does not exist: ${f.missing}`);
    const fromEnv = locateBinary({ env: { TINYSDD_BIN: f.missing }, siblingPath: f.sibling });
    assert.equal(fromEnv.ok ? undefined : fromEnv.error.message, `The tinysdd binary named by TINYSDD_BIN does not exist: ${f.missing}`);
  });
});

describe('readBinaryVersion and requireMinimumVersion', () => {
  it('reads the version from --version output', async () => {
    const path = writeStubBinary(makeTempDir(), 'tinysdd', '0.17.3');
    const result = await readBinaryVersion(path);
    assert.deepEqual(result, { ok: true, value: { path, version: '0.17.3' } });
  });

  it('runs .mjs files through node', async () => {
    const result = await resolveBinary({ env: {}, siblingPath: new URL('../../bin/tinysdd.mjs', import.meta.url).pathname });
    assert.ok(result.ok);
    assert.match(result.value.version, /^\d+\.\d+\.\d+$/);
  });

  it('fails with BINARY_UNUSABLE when the output has no version or the exit code is non-zero', async () => {
    const dir = makeTempDir();
    const noVersion = await readBinaryVersion(writeStubBinary(dir, 'a', 'hello'));
    assert.equal(noVersion.ok ? undefined : noVersion.error.code, 'BINARY_UNUSABLE');
    const crashing = await readBinaryVersion(writeStubBinary(dir, 'b', '1.0.0', 1));
    assert.equal(crashing.ok ? undefined : crashing.error.code, 'BINARY_UNUSABLE');
  });

  it('accepts an equal or newer binary', () => {
    assert.equal(requireMinimumVersion({ path: '/p', version: '0.17.3' }, '0.17.3').ok, true);
    assert.equal(requireMinimumVersion({ path: '/p', version: '0.18.0' }, '0.17.3').ok, true);
  });

  it('rejects an older binary with BINARY_TOO_OLD', () => {
    const result = requireMinimumVersion({ path: '/p', version: '0.9.9' }, '0.17.3');
    assert.deepEqual(result.ok ? undefined : result.error, {
      code: 'BINARY_TOO_OLD',
      message: 'The tinysdd CLI at /p is version 0.9.9; tiny-sdd-ui 0.17.3 needs 0.17.3 or newer.',
    });
  });
});
