import { fail, isRecord, ok, type Result } from '../result.js';
import { splitCommandLine } from './command-line.js';
import type { ServerSpec } from './config-file.js';

/** The body of "add a server": every refusal is one plain sentence that names the field. */
export interface AddRequest {
  readonly name: string;
  readonly spec: ServerSpec;
  /** Also put the name in `controller.mcpServers`. */
  readonly allow: boolean;
  /** Overwrite a server of that name. */
  readonly replace: boolean;
}

export const SERVER_NAME = /^[A-Za-z0-9_-]{1,64}$/u;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const HEADER_NAME = /^[A-Za-z0-9-]+$/u;
const MAX_TEXT = 2000;
const MAX_ENTRIES = 50;
const SPACE_CODE = 32;
const DELETE_CODE = 127;

function plain(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < SPACE_CODE || code === DELETE_CODE) {
      return false;
    }
  }
  return true;
}

function text(body: Record<string, unknown>, key: string, label: string): Result<string> {
  const value = body[key];
  if (typeof value !== 'string' || value.trim() === '') {
    return fail('MCP_INVALID', `${label} is required.`);
  }
  return value.length > MAX_TEXT || !plain(value) ? fail('MCP_INVALID', `${label} is too long or has a line break in it.`) : ok(value.trim());
}

function optionalText(body: Record<string, unknown>, key: string, label: string): Result<string | undefined> {
  if (body[key] === undefined || body[key] === null || body[key] === '') {
    return ok(undefined);
  }
  return text(body, key, label);
}

function pairs(body: Record<string, unknown>, key: string, label: string, names: RegExp): Result<Record<string, string>> {
  const value = body[key];
  if (value === undefined) {
    return ok({});
  }
  if (!isRecord(value) || Object.keys(value).length > MAX_ENTRIES) {
    return fail('MCP_INVALID', `${label} must be a list of NAME=value pairs, at most ${String(MAX_ENTRIES)}.`);
  }
  for (const [name, item] of Object.entries(value)) {
    if (!names.test(name)) {
      return fail('MCP_INVALID', `${label}: "${name}" is not a valid name.`);
    }
    if (typeof item !== 'string' || item.length > MAX_TEXT || !plain(item)) {
      return fail('MCP_INVALID', `${label}: the value of ${name} must be text without a line break.`);
    }
  }
  return ok(Object.fromEntries(Object.entries(value).map(([name, item]) => [name, String(item)])));
}

function extraArgs(given: unknown): Result<string[]> {
  if (given === undefined) {
    return ok([]);
  }
  const list: unknown[] = Array.isArray(given) ? given : [];
  const words = list.filter((item): item is string => typeof item === 'string' && plain(item));
  return Array.isArray(given) && words.length === list.length ? ok(words) : fail('MCP_INVALID', 'The arguments must be a list of text.');
}

function commandSpec(body: Record<string, unknown>, description: string | undefined): Result<ServerSpec> {
  const line = text(body, 'command', 'The command');
  const words = line.ok ? splitCommandLine(line.value) : line;
  const extra = extraArgs(body['args']);
  const env = pairs(body, 'env', 'The variables', ENV_NAME);
  if (!words.ok) {
    return words;
  }
  if (!extra.ok) {
    return extra;
  }
  if (!env.ok) {
    return env;
  }
  const [command, ...args] = words.value;
  if (command === undefined || command.startsWith('-')) {
    return fail('MCP_INVALID', 'The command must start with the program to run, not with an option.');
  }
  return ok({ kind: 'command', command, args: [...args, ...extra.value], env: env.value, ...(description === undefined ? {} : { description }) });
}

function urlSpec(body: Record<string, unknown>, description: string | undefined): Result<ServerSpec> {
  const address = text(body, 'url', 'The URL');
  if (!address.ok) {
    return address;
  }
  if (!/^https?:\/\/[^\s/]+/iu.test(address.value) || !URL.canParse(address.value)) {
    return fail('MCP_INVALID', 'The URL must start with http:// or https:// and name a host.');
  }
  const headers = pairs(body, 'headers', 'The headers', HEADER_NAME);
  return headers.ok ? ok({ kind: 'url', url: address.value, headers: headers.value, ...(description === undefined ? {} : { description }) }) : headers;
}

export function parseAddBody(body: unknown): Result<AddRequest> {
  if (!isRecord(body)) {
    return fail('INVALID_BODY', 'Send a JSON object.');
  }
  const name = body['name'];
  if (typeof name !== 'string' || !SERVER_NAME.test(name)) {
    return fail('MCP_INVALID', 'The name must be 1 to 64 letters, digits, "_" or "-".');
  }
  const description = optionalText(body, 'description', 'The description');
  if (!description.ok) {
    return description;
  }
  const kind = body['kind'];
  if (kind !== 'command' && kind !== 'url') {
    return fail('MCP_INVALID', 'The kind must be "command" or "url".');
  }
  const spec = kind === 'command' ? commandSpec(body, description.value) : urlSpec(body, description.value);
  return spec.ok ? ok({ name, spec: spec.value, allow: body['allow'] === true, replace: body['replace'] === true }) : spec;
}

export function parseAllowBody(body: unknown): Result<boolean> {
  return isRecord(body) && typeof body['allowed'] === 'boolean' ? ok(body['allowed']) : fail('INVALID_BODY', 'Send {"allowed": true} or {"allowed": false}.');
}
