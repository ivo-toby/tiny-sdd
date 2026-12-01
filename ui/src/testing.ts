import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ACCESS_KEY_HEX_LENGTH = 64;
const EXECUTABLE_MODE = 0o755;

export const TEST_ACCESS_KEY = 'a'.repeat(ACCESS_KEY_HEX_LENGTH);

export function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'tiny-sdd-ui-test-'));
}

/** An executable that prints `output` for any arguments, or exits 1 when `exitCode` is 1. */
export function writeStubBinary(directory: string, name: string, output: string, exitCode = 0): string {
  const path = join(directory, name);
  writeFileSync(path, `#!/bin/sh\necho '${output}'\nexit ${String(exitCode)}\n`);
  chmodSync(path, EXECUTABLE_MODE);
  return path;
}
