import { readFileSync } from 'node:fs';
import { fail, isRecord, ok, type Result } from './result.js';

export interface Semver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: boolean;
}

const SEMVER_PATTERN = /(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?/;

export function parseSemver(text: string): Semver | undefined {
  const match = SEMVER_PATTERN.exec(text);
  if (match === null) {
    return undefined;
  }
  const [, major, minor, patch, prerelease] = match;
  if (major === undefined || minor === undefined || patch === undefined) {
    return undefined;
  }
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    prerelease: prerelease !== undefined,
  };
}

/** Negative when a < b, zero when equal, positive when a > b. A prerelease sorts below its release. */
export function compareSemver(a: Semver, b: Semver): number {
  const differences = [
    a.major - b.major,
    a.minor - b.minor,
    a.patch - b.patch,
    Number(!a.prerelease) - Number(!b.prerelease),
  ];
  return differences.find((difference) => difference !== 0) ?? 0;
}

export function readOwnVersion(): Result<string> {
  const file = new URL('../package.json', import.meta.url);
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (isRecord(parsed) && typeof parsed['version'] === 'string') {
      return ok(parsed['version']);
    }
  } catch {
    return fail('START_FAILED', 'Cannot read the daemon version from its package.json.');
  }
  return fail('START_FAILED', 'The daemon package.json has no version.');
}
