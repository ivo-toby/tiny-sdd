import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute } from 'node:path';
import { parseControllerConfig, type ControllerConfig } from './conversations/settings.js';
import { parseReviewConfig, parseReviewerConfig, type ReviewConfig, type ReviewerConfig } from './review/settings.js';
import type { Locations } from './paths.js';
import { describeError, errnoCode, fail, isRecord, ok, type Result } from './result.js';

export interface Config {
  readonly host: string;
  readonly port: number;
  readonly dataDir: string;
  readonly accessKey: string;
  readonly tinysddBin?: string;
  /** Trust `X-Forwarded-Proto` and `X-Forwarded-For` from a reverse proxy in front of the daemon. Default false. */
  readonly trustProxy?: boolean;
  /** Extra `Host` header values (`host` or `host:port`) the server answers to. */
  readonly allowedHosts?: readonly string[];
  /** Absolute folders the page may register or create projects in. Default: the user's home directory. */
  readonly projectRoots?: readonly string[];
  /** The controlling agent of the page's conversations. Without provider and model (here or per project) a conversation cannot start. */
  readonly controller?: ControllerConfig;
  /** The strong model that reviews runs. There is no default model. */
  readonly reviewer?: ReviewerConfig;
  /** The review loop: off unless `enabled`. */
  readonly review?: ReviewConfig;
  /** The strong model that reviews briefs, designs and slice plans (#257). There is no default model and no fallback to `reviewer`. */
  readonly documentReviewer?: ReviewerConfig;
}

export const DEFAULT_HOST = '127.0.0.1';
// 4873 is Verdaccio's default registry port, so it is avoided on purpose.
export const DEFAULT_PORT = 4817;
const MAX_PORT = 65535;
const ACCESS_KEY_BYTES = 32;
const MIN_ACCESS_KEY_LENGTH = 32;
const PRIVATE_FILE_MODE = 0o600;
const PRIVATE_DIR_MODE = 0o700;
export const KNOWN_KEYS = new Set(['host', 'port', 'dataDir', 'accessKey', 'tinysddBin', 'trustProxy', 'allowedHosts', 'projectRoots', 'controller', 'reviewer', 'review', 'documentReviewer']);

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

function readTrustProxy(raw: Raw): boolean | undefined | Error {
  const value = raw['trustProxy'];
  return value === undefined || typeof value === 'boolean' ? value : new Error('"trustProxy" must be true or false');
}

function readAllowedHosts(raw: Raw): readonly string[] | undefined | Error {
  const value = raw['allowedHosts'];
  if (value === undefined) {
    return undefined;
  }
  const valid = Array.isArray(value) && value.every((item) => typeof item === 'string' && item.trim() !== '');
  return valid ? value.filter((item): item is string => typeof item === 'string') : new Error('"allowedHosts" must be a list of non-empty strings');
}

function readProjectRoots(raw: Raw): readonly string[] | undefined | Error {
  const value = raw['projectRoots'];
  if (value === undefined) {
    return undefined;
  }
  const valid = Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'string' && isAbsolute(item));
  return valid ? value.filter((item): item is string => typeof item === 'string') : new Error('"projectRoots" must be a non-empty list of absolute paths');
}

/** The folders the page may use: `projectRoots`, else the home directory. */
export function effectiveProjectRoots(config: Pick<Config, 'projectRoots'>): readonly string[] {
  return config.projectRoots ?? [homedir()];
}

type Required4 = Pick<Config, 'host' | 'port' | 'dataDir' | 'accessKey'>;
type Optional4 = Pick<Config, 'tinysddBin' | 'trustProxy' | 'allowedHosts' | 'projectRoots'>;

function readRequired(raw: Raw, file: string): Result<Required4> {
  const host = check(readString(raw, 'host', nonBlank), file);
  const port = check(readPort(raw), file);
  const dataDir = check(readString(raw, 'dataDir', absolutePath), file);
  const accessKey = check(readString(raw, 'accessKey', longEnough), file);
  if (!host.ok) {
    return host;
  }
  if (!port.ok) {
    return port;
  }
  if (!dataDir.ok) {
    return dataDir;
  }
  return accessKey.ok ? ok({ host: host.value, port: port.value, dataDir: dataDir.value, accessKey: accessKey.value }) : accessKey;
}

function readOptional(raw: Raw, file: string): Result<Optional4> {
  const tinysddBin = raw['tinysddBin'] === undefined ? ok(undefined) : check(readString(raw, 'tinysddBin', nonBlank), file);
  const trustProxy = check(readTrustProxy(raw), file);
  const allowedHosts = check(readAllowedHosts(raw), file);
  const projectRoots = check(readProjectRoots(raw), file);
  if (!tinysddBin.ok) {
    return tinysddBin;
  }
  if (!trustProxy.ok) {
    return trustProxy;
  }
  if (!allowedHosts.ok) {
    return allowedHosts;
  }
  if (!projectRoots.ok) {
    return projectRoots;
  }
  return ok({
    ...(tinysddBin.value === undefined ? {} : { tinysddBin: tinysddBin.value }),
    ...(trustProxy.value === undefined ? {} : { trustProxy: trustProxy.value }),
    ...(allowedHosts.value === undefined ? {} : { allowedHosts: allowedHosts.value }),
    ...(projectRoots.value === undefined ? {} : { projectRoots: projectRoots.value }),
  });
}

export function validateConfig(raw: unknown, file: string): Result<Config> {
  if (!isRecord(raw)) {
    return invalid(file, 'the top level must be a JSON object');
  }
  const unknownKey = Object.keys(raw).find((key) => !KNOWN_KEYS.has(key));
  if (unknownKey !== undefined) {
    return invalid(file, `unknown key "${unknownKey}"`);
  }
  const required = readRequired(raw, file);
  if (!required.ok) {
    return required;
  }
  const optional = readOptional(raw, file);
  if (!optional.ok) {
    return optional;
  }
  const controller = check(parseControllerConfig(raw['controller']), file);
  if (!controller.ok) {
    return controller;
  }
  const reviewing = readReviewing(raw, file);
  if (!reviewing.ok) {
    return reviewing;
  }
  return ok({ ...required.value, ...optional.value, ...(controller.value === undefined ? {} : { controller: controller.value }), ...reviewing.value });
}

function readReviewing(raw: Raw, file: string): Result<Pick<Config, 'reviewer' | 'review' | 'documentReviewer'>> {
  const reviewer = check(parseReviewerConfig(raw['reviewer']), file);
  const review = check(parseReviewConfig(raw['review']), file);
  const documentReviewer = check(parseReviewerConfig(raw['documentReviewer'], 'documentReviewer'), file);
  if (!reviewer.ok) {
    return reviewer;
  }
  if (!review.ok) {
    return review;
  }
  if (!documentReviewer.ok) {
    return documentReviewer;
  }
  return ok({
    ...(reviewer.value === undefined ? {} : { reviewer: reviewer.value }),
    ...(review.value === undefined ? {} : { review: review.value }),
    ...(documentReviewer.value === undefined ? {} : { documentReviewer: documentReviewer.value }),
  });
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

const WILDCARD_HOSTS = new Set(['0.0.0.0', '::']);

/** A daemon on every interface needs named hosts, or a page on another site could reach it by DNS rebinding. */
export function checkExposure(config: Config, configFile: string): Result<void> {
  if (!WILDCARD_HOSTS.has(config.host) || (config.allowedHosts ?? []).length > 0) {
    return ok(undefined);
  }
  return fail(
    'CONFIG_INVALID',
    `"host" is ${config.host}, which listens on every network interface, and "allowedHosts" is empty. ` +
      'Without it the daemon cannot tell its own name from a hostile page that resolves to this machine (DNS rebinding). ' +
      `Add the names you reach it by to "allowedHosts" in ${configFile} (for example ["tinysdd.example.net:4817"]), or set "host" to 127.0.0.1.`,
  );
}
