import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import type { Locations } from './paths.js';
import { describeError, errnoCode, fail, isRecord, ok, type Result } from './result.js';

export interface Config {
  readonly host: string;
  readonly port: number;
  readonly dataDir: string;
  readonly accessKey: string;
  readonly tinysddBin?: string;
}

export const DEFAULT_HOST = '127.0.0.1';
// 4873 is Verdaccio's default registry port, so it is avoided on purpose.
export const DEFAULT_PORT = 4817;
const MAX_PORT = 65535;
const ACCESS_KEY_BYTES = 32;
const MIN_ACCESS_KEY_LENGTH = 32;
const PRIVATE_FILE_MODE = 0o600;
const PRIVATE_DIR_MODE = 0o700;
const KNOWN_KEYS = new Set(['host', 'port', 'dataDir', 'accessKey', 'tinysddBin']);

type Raw = Record<string, unknown>;

function invalid(file: string, problem: string): Result<never> {
  return fail('CONFIG_INVALID', `Invalid config ${file}: ${problem}`);
}

function check<T>(value: T | Error, file: string): Result<T> {
  return value instanceof Error ? invalid(file, value.message) : ok(value);
}

function readString(raw: Raw, key: string, rule: (value: string) => string | undefined): string | Error {
  const value = raw[key];
  if (typeof value !== 'string') {
    return new Error(`"${key}" must be a string`);
  }
  const problem = rule(value);
  return problem === undefined ? value : new Error(`"${key}" ${problem}`);
}

const nonBlank = (value: string): string | undefined => (value.trim() === '' ? 'must not be empty' : undefined);
const absolutePath = (value: string): string | undefined => (isAbsolute(value) ? undefined : 'must be an absolute path');
const longEnough = (value: string): string | undefined =>
  value.length < MIN_ACCESS_KEY_LENGTH ? `must be at least ${String(MIN_ACCESS_KEY_LENGTH)} characters` : undefined;

function readPort(raw: Raw): number | Error {
  const port = raw['port'];
  const isPort = typeof port === 'number' && Number.isInteger(port) && port >= 0 && port <= MAX_PORT;
  return isPort ? port : new Error(`"port" must be an integer from 0 to ${String(MAX_PORT)} (0 picks a free port)`);
}

export function validateConfig(raw: unknown, file: string): Result<Config> {
  if (!isRecord(raw)) {
    return invalid(file, 'the top level must be a JSON object');
  }
  const unknownKey = Object.keys(raw).find((key) => !KNOWN_KEYS.has(key));
  if (unknownKey !== undefined) {
    return invalid(file, `unknown key "${unknownKey}"`);
  }
  const host = check(readString(raw, 'host', nonBlank), file);
  const port = check(readPort(raw), file);
  const dataDir = check(readString(raw, 'dataDir', absolutePath), file);
  const accessKey = check(readString(raw, 'accessKey', longEnough), file);
  const binRaw = raw['tinysddBin'];
  const tinysddBin = binRaw === undefined ? ok(undefined) : check(readString(raw, 'tinysddBin', nonBlank), file);
  if (!host.ok) {
    return host;
  }
  if (!port.ok) {
    return port;
  }
  if (!dataDir.ok) {
    return dataDir;
  }
  if (!accessKey.ok) {
    return accessKey;
  }
  if (!tinysddBin.ok) {
    return tinysddBin;
  }
  const base = { host: host.value, port: port.value, dataDir: dataDir.value, accessKey: accessKey.value };
  return ok(tinysddBin.value === undefined ? base : { ...base, tinysddBin: tinysddBin.value });
}

function applyOverrides(config: Config, locations: Locations): Config {
  return locations.dataDirOverride === undefined ? config : { ...config, dataDir: locations.dataDirOverride };
}

/** Returns ok(undefined) when the file does not exist. */
export function loadConfig(locations: Locations): Result<Config | undefined> {
  let text: string;
  try {
    text = readFileSync(locations.configFile, 'utf8');
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') {
      return ok(undefined);
    }
    return fail('CONFIG_IO', `Cannot read config ${locations.configFile}: ${describeError(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // The parser message quotes file content, which may include the access key.
    return invalid(locations.configFile, 'not valid JSON');
  }
  const validated = validateConfig(parsed, locations.configFile);
  return validated.ok ? ok(applyOverrides(validated.value, locations)) : validated;
}

function createConfig(locations: Locations): Result<Config> {
  const config: Config = {
    host: DEFAULT_HOST,
    port: DEFAULT_PORT,
    dataDir: locations.defaultDataDir,
    accessKey: randomBytes(ACCESS_KEY_BYTES).toString('hex'),
  };
  try {
    mkdirSync(dirname(locations.configFile), { recursive: true, mode: PRIVATE_DIR_MODE });
    writeFileSync(locations.configFile, `${JSON.stringify(config, null, 2)}\n`, {
      mode: PRIVATE_FILE_MODE,
      flag: 'wx',
    });
  } catch (error) {
    return fail('CONFIG_IO', `Cannot create config ${locations.configFile}: ${describeError(error)}`);
  }
  return ok(applyOverrides(config, locations));
}

export interface LoadedConfig {
  readonly config: Config;
  readonly created: boolean;
}

export function loadOrCreateConfig(locations: Locations): Result<LoadedConfig> {
  const existing = loadConfig(locations);
  if (!existing.ok) {
    return existing;
  }
  if (existing.value !== undefined) {
    return ok({ config: existing.value, created: false });
  }
  const created = createConfig(locations);
  return created.ok ? ok({ config: created.value, created: true }) : created;
}
