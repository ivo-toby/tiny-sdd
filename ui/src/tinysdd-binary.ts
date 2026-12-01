import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, extname, join } from 'node:path';
import type { Env } from './paths.js';
import { describeError, fail, ok, type Result } from './result.js';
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
const SCRIPT_EXTENSIONS = new Set(['.mjs', '.js', '.cjs']);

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

function runVersion(path: string): Promise<Result<string>> {
  const isScript = SCRIPT_EXTENSIONS.has(extname(path));
  const command = isScript ? process.execPath : path;
  const args = isScript ? [path, '--version'] : ['--version'];
  return new Promise((resolve) => {
    execFile(command, args, { timeout: VERSION_TIMEOUT_MS, encoding: 'utf8' }, (error, stdout) => {
      resolve(
        error === null
          ? ok(stdout)
          : fail('BINARY_UNUSABLE', `Running "${path} --version" failed: ${describeError(error)}`),
      );
    });
  });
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
