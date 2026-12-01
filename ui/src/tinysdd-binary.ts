import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { Env } from './paths.js';
import { fail, ok, type Result } from './result.js';
import { runTinysddProcess } from './tinysdd/process.js';
import { compareSemver, parseSemver } from './version.js';

export interface TinysddBinary {
  readonly path: string;
  readonly version: string;
}

export interface BinarySources {
  /** `tinysddBin` from the config file. */
  readonly configured?: string;
  readonly env: Env;
  /** `bin/tinysdd.mjs` next to this package when it runs from a checkout. */
  readonly siblingPath: string;
}

const VERSION_TIMEOUT_MS = 10_000;
const BINARY_NAME = 'tinysdd';

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return isFile(path);
  } catch {
    return false;
  }
}

function findOnPath(pathVariable: string | undefined): string | undefined {
  const directories = (pathVariable ?? '').split(delimiter).filter((entry) => entry !== '');
  return directories.map((directory) => join(directory, BINARY_NAME)).find(isExecutable);
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === '' ? undefined : value;
}

/**
 * Order: config, TINYSDD_BIN, sibling checkout, PATH. An explicitly named
 * binary that does not exist is an error, not a reason to fall through.
 */
export function locateBinary(sources: BinarySources): Result<string> {
  const explicit = nonEmpty(sources.configured) ?? nonEmpty(sources.env['TINYSDD_BIN']);
  if (explicit !== undefined) {
    const origin = nonEmpty(sources.configured) === undefined ? 'TINYSDD_BIN' : 'tinysddBin in the config';
    return isFile(explicit) ? ok(explicit) : fail('BINARY_NOT_FOUND', `The tinysdd binary named by ${origin} does not exist: ${explicit}`);
  }
  if (isFile(sources.siblingPath)) {
    return ok(sources.siblingPath);
  }
  const onPath = findOnPath(sources.env['PATH']);
  if (onPath !== undefined) {
    return ok(onPath);
  }
  return fail(
    'BINARY_NOT_FOUND',
    'Cannot find the tinysdd CLI. Install it, put it on PATH, or set tinysddBin in the config or TINYSDD_BIN.',
  );
}

async function runVersion(path: string): Promise<Result<string>> {
  const ran = await runTinysddProcess(path, ['--version'], VERSION_TIMEOUT_MS);
  if (!ran.ok) {
    return fail('BINARY_UNUSABLE', `Running "${path} --version" failed: ${ran.error.message}`);
  }
  return ran.value.exitCode === 0
    ? ok(ran.value.stdout)
    : fail('BINARY_UNUSABLE', `Running "${path} --version" failed: exit code ${String(ran.value.exitCode)}`);
}

export async function readBinaryVersion(path: string): Promise<Result<TinysddBinary>> {
  const output = await runVersion(path);
  if (!output.ok) {
    return output;
  }
  const parsed = parseSemver(output.value);
  if (parsed === undefined) {
    return fail('BINARY_UNUSABLE', `"${path} --version" did not print a version.`);
  }
  return ok({ path, version: `${String(parsed.major)}.${String(parsed.minor)}.${String(parsed.patch)}` });
}

export async function resolveBinary(sources: BinarySources): Promise<Result<TinysddBinary>> {
  const located = locateBinary(sources);
  return located.ok ? readBinaryVersion(located.value) : located;
}

export function requireMinimumVersion(binary: TinysddBinary, minimum: string): Result<TinysddBinary> {
  const found = parseSemver(binary.version);
  const required = parseSemver(minimum);
  if (found === undefined || required === undefined || compareSemver(found, required) < 0) {
    return fail(
      'BINARY_TOO_OLD',
      `The tinysdd CLI at ${binary.path} is version ${binary.version}; tiny-sdd-ui ${minimum} needs ${minimum} or newer.`,
    );
  }
  return ok(binary);
}
