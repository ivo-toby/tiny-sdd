import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeStubBinary } from '../testing.js';

export const VALID_OUTPUT = '{"ok":true,"data":{"valid":true}}';
export const INVALID_OUTPUT = '{"ok":false,"error":{"code":"CONFIG_INVALID","message":"worker demo has no model"}}';

export function stubOk(directory: string): string {
  return writeStubBinary(directory, 'tinysdd-ok', VALID_OUTPUT);
}

export function stubInvalid(directory: string): string {
  return writeStubBinary(directory, 'tinysdd-invalid', INVALID_OUTPUT, 1);
}

export interface ProjectOptions {
  readonly git?: boolean;
  readonly initialised?: boolean;
}

/** A real folder under `root`, `git init`-ed and holding .tinysdd/config.json unless opted out. */
export function makeProjectDir(root: string, name: string, options: ProjectOptions = {}): string {
  const path = join(root, name);
  mkdirSync(path, { recursive: true });
  if (options.git !== false) {
    execFileSync('git', ['init', '-q', path]);
  }
  if (options.initialised !== false) {
    mkdirSync(join(path, '.tinysdd'));
    writeFileSync(join(path, '.tinysdd', 'config.json'), '{"schemaVersion":1}\n');
  }
  return path;
}
