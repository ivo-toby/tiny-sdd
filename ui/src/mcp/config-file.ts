import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { McpServerEntry } from '../api/mcp-contract.js';
import { writeFileAtomic } from '../projects/registry.js';
import { describeError, errnoCode, fail, isRecord, ok, type Result } from '../result.js';

/**
 * Pi's `mcp.json`, read and written directly. Whatever the daemon does not know (other servers, unknown fields,
 * other top-level keys) is kept as it is. No value of `env` or `headers` leaves this module except in `secretValues`,
 * which the check uses to blank them out of Pi's error text.
 */
type Raw = Record<string, unknown>;

const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const DEFAULT_EXPOSURE = 'codemode';

export function mcpFilePath(agentDir: string): string {
  return join(agentDir, 'mcp.json');
}

/** What a server of the page is: a command with its arguments and variables, or a URL with its headers. */
export type ServerSpec =
  | { readonly kind: 'command'; readonly command: string; readonly args: readonly string[]; readonly env: Readonly<Record<string, string>>; readonly description?: string }
  | { readonly kind: 'url'; readonly url: string; readonly headers: Readonly<Record<string, string>>; readonly description?: string };

/** The whole document; a missing or empty file is an empty one. */
export function readMcpFile(file: string): Result<Raw> {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    return errnoCode(error) === 'ENOENT' ? ok({}) : fail('MCP_IO', `Pi's mcp.json cannot be read: ${describeError(error)}`);
  }
  if (text.trim() === '') {
    return ok({});
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fail('MCP_FILE_INVALID', "Pi's mcp.json is not valid JSON. Fix it by hand; the page does not change a file it cannot read.");
  }
  if (!isRecord(parsed) || (parsed['mcpServers'] !== undefined && !isRecord(parsed['mcpServers']))) {
    return fail('MCP_FILE_INVALID', 'Pi\'s mcp.json must be an object with an "mcpServers" object. Fix it by hand.');
  }
  return ok(parsed);
}

/** Temp file, fsync, rename, mode 0600; the folder is created when missing. */
export function writeMcpFile(file: string, raw: Raw): Result<void> {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: DIR_MODE });
    writeFileAtomic(file, `${JSON.stringify(raw, null, 2)}\n`, undefined, FILE_MODE);
    return ok(undefined);
  } catch (error) {
    return fail('MCP_IO', `Pi's mcp.json cannot be written: ${describeError(error)}`);
  }
}

export function serversOf(raw: Raw): Raw {
  const servers = raw['mcpServers'];
  return isRecord(servers) ? servers : {};
}

function withServers(raw: Raw, servers: Raw): Raw {
  return { ...raw, mcpServers: servers };
}

/** Pi counts names that differ only in "-" and "_" as one server. */
export function sameServer(left: string, right: string): boolean {
  return left.replaceAll('-', '_') === right.replaceAll('-', '_');
}

/** The name the file already uses for this one, if any. */
export function existingName(raw: Raw, name: string): string | undefined {
  return Object.keys(serversOf(raw)).find((key) => sameServer(key, name));
}

const SHAPE_KEYS = ['type', 'command', 'args', 'env', 'url', 'headers'];

function specFields(spec: ServerSpec): Raw {
  return spec.kind === 'command'
    ? { command: spec.command, ...(spec.args.length > 0 ? { args: [...spec.args] } : {}), ...(Object.keys(spec.env).length > 0 ? { env: { ...spec.env } } : {}) }
    : { url: spec.url, ...(Object.keys(spec.headers).length > 0 ? { headers: { ...spec.headers } } : {}) };
}

/** The entry for `spec`: fields the page does not manage (timeout, toolExposure, ...) survive a replace. Always exposure `direct`. */
export function buildEntry(previous: unknown, spec: ServerSpec): Raw {
  const kept = isRecord(previous) ? Object.fromEntries(Object.entries(previous).filter(([key]) => !SHAPE_KEYS.includes(key))) : {};
  const description = spec.description === undefined || spec.description === '' ? {} : { description: spec.description };
  return { ...kept, ...specFields(spec), ...description, exposure: 'direct' };
}

/** The document with the server added or replaced; a replaced one keeps its place and its name as the file spells it. */
export function withServer(raw: Raw, name: string, spec: ServerSpec): Raw {
  const servers = serversOf(raw);
  const key = existingName(raw, name) ?? name;
  return withServers(raw, { ...servers, [key]: buildEntry(servers[key], spec) });
}

export function withoutServer(raw: Raw, name: string): Raw {
  const key = existingName(raw, name);
  return withServers(raw, Object.fromEntries(Object.entries(serversOf(raw)).filter(([candidate]) => candidate !== key)));
}

/** Only `exposure` changes. */
export function withDirect(raw: Raw, name: string): Raw {
  const key = existingName(raw, name) ?? name;
  const servers = serversOf(raw);
  const entry = servers[key];
  return withServers(raw, { ...servers, [key]: { ...(isRecord(entry) ? entry : {}), exposure: 'direct' } });
}

function keysOf(value: unknown): string[] {
  return isRecord(value) ? Object.keys(value) : [];
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function argsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

const QUOTED = /[\s"']/u;

function quoteWord(word: string): string {
  if (word !== '' && !QUOTED.test(word)) {
    return word;
  }
  return word.includes('"') ? `'${word}'` : `"${word}"`;
}

/** The URL as the page shows it: no credentials, no query, no fragment. */
export function publicUrl(value: string): string {
  try {
    const url = new URL(value);
    const query = url.search !== '' || url.hash !== '' ? '?…' : '';
    return `${url.protocol}//${url.host}${url.pathname === '/' ? '' : url.pathname}${query}`;
  } catch {
    return 'an address that is not a valid URL';
  }
}

function kindOf(entry: Raw): McpServerEntry['kind'] {
  if (text(entry['command']) !== null) {
    return 'command';
  }
  return text(entry['url']) === null ? null : 'url';
}

function view(name: string, entry: Raw, allowed: boolean): McpServerEntry {
  const command = text(entry['command']);
  const url = text(entry['url']);
  const exposure = text(entry['exposure']) ?? DEFAULT_EXPOSURE;
  return {
    name,
    missing: false,
    kind: kindOf(entry),
    command: command === null ? null : [command, ...argsOf(entry['args'])].map(quoteWord).join(' '),
    url: url === null ? null : publicUrl(url),
    envKeys: keysOf(entry['env']),
    headerKeys: keysOf(entry['headers']),
    exposure,
    direct: exposure === 'direct',
    enabled: entry['enabled'] !== false,
    description: text(entry['description']),
    allowed,
  };
}

function missing(name: string): McpServerEntry {
  return { name, missing: true, kind: null, command: null, url: null, envKeys: [], headerKeys: [], exposure: null, direct: false, enabled: false, description: null, allowed: true };
}

/** The servers of the file, then the allowed names that have no server in it. */
export function listServers(raw: Raw, allowed: readonly string[]): McpServerEntry[] {
  const servers = Object.entries(serversOf(raw)).map(([name, entry]) => view(name, isRecord(entry) ? entry : {}, allowed.some((item) => sameServer(item, name))));
  const lost = allowed.filter((item) => existingName(raw, item) === undefined).map(missing);
  return [...servers, ...lost];
}

const MIN_WORD = 8;

/** A value, and the longer words in it ("Bearer <token>" is also leaked as the token alone). */
function pieces(value: string): string[] {
  return [value, ...value.split(/\s+/u).filter((word) => word.length >= MIN_WORD && word !== value)];
}

/** Every value of `env` and `headers`, so the check can blank them out of Pi's error text. */
export function secretValues(raw: Raw): string[] {
  const values: string[] = [];
  for (const entry of Object.values(serversOf(raw))) {
    if (!isRecord(entry)) {
      continue;
    }
    for (const group of [entry['env'], entry['headers']]) {
      values.push(...(isRecord(group) ? Object.values(group) : []).filter((value): value is string => typeof value === 'string').flatMap(pieces));
    }
  }
  return [...new Set(values)];
}
