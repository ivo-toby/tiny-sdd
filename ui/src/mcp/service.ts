import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import type { McpCheckData, McpListData } from '../api/mcp-contract.js';
import { controllerEnv, DEFAULT_PI_BIN } from '../conversations/settings.js';
import { fail, ok, type Result } from '../result.js';
import type { SettingsService } from '../settings/service.js';
import { parseAddBody, parseAllowBody, SERVER_NAME } from './body.js';
import { checkServers } from './check.js';
import { existingName, listServers, mcpFilePath, readMcpFile, secretValues, sameServer, withDirect, withServer, withoutServer, writeMcpFile } from './config-file.js';

/**
 * Pi's MCP servers as the Settings page manages them: the file `mcp.json` in Pi's folder, and the names in
 * `controller.mcpServers` (saved through the settings service, so they apply live).
 */
export interface McpService {
  list(): Result<McpListData>;
  add(body: unknown): Result<McpListData>;
  remove(name: string): Result<McpListData>;
  setDirect(name: string): Result<McpListData>;
  allow(name: string, body: unknown): Result<McpListData>;
  check(): Promise<Result<McpCheckData>>;
}

export interface McpServiceOptions {
  readonly agentDir: string;
  readonly settings: Pick<SettingsService, 'global' | 'updateGlobal'>;
  /** The daemon's environment; the check passes on only what the controller's Pi processes get. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly checkTimeoutMs?: number;
}

const DEFAULT_CHECK_TIMEOUT_MS = 90_000;
type Names = readonly string[];

function notFound(name: string): Result<never> {
  return fail('MCP_NOT_FOUND', `There is no server named "${name}" in Pi's mcp.json.`);
}

function badName(name: string): Result<never> | undefined {
  return SERVER_NAME.test(name) ? undefined : fail('MCP_INVALID', 'The name must be 1 to 64 letters, digits, "_" or "-".');
}

interface Context {
  readonly file: string;
  readonly settings: McpServiceOptions['settings'];
  readonly options: McpServiceOptions;
}

type Raw = Record<string, unknown>;

function allowedNames(ctx: Context): Result<Names> {
  const saved = ctx.settings.global();
  return saved.ok ? ok(saved.value.controller.mcpServers ?? []) : saved;
}

function view(ctx: Context): Result<McpListData> {
  const raw = readMcpFile(ctx.file);
  if (!raw.ok) {
    return raw;
  }
  const allowed = allowedNames(ctx);
  return allowed.ok ? ok({ file: ctx.file, servers: listServers(raw.value, allowed.value) }) : allowed;
}

function same(left: Names, right: Names): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

/** Puts a name in `controller.mcpServers` or takes it out, through the settings service; nothing is written when nothing changes. */
function changeAllowed(ctx: Context, name: string, allowed: boolean): Result<void> {
  const current = allowedNames(ctx);
  if (!current.ok) {
    return current;
  }
  const others = current.value.filter((item) => !sameServer(item, name));
  const next = allowed ? [...others, name] : others;
  if (same(next, current.value)) {
    return ok(undefined);
  }
  const saved = ctx.settings.updateGlobal({ controller: { mcpServers: next.length === 0 ? null : next } });
  return saved.ok ? ok(undefined) : saved;
}

function mutate(ctx: Context, change: (raw: Raw) => Raw): Result<void> {
  const raw = readMcpFile(ctx.file);
  return raw.ok ? writeMcpFile(ctx.file, change(raw.value)) : raw;
}

/** The list after `done`, or why it failed. */
function then(ctx: Context, done: Result<void>): Result<McpListData> {
  return done.ok ? view(ctx) : done;
}

function add(ctx: Context, body: unknown): Result<McpListData> {
  const request = parseAddBody(body);
  if (!request.ok) {
    return request;
  }
  const { name, spec, allow, replace } = request.value;
  const raw = readMcpFile(ctx.file);
  if (!raw.ok) {
    return raw;
  }
  const taken = existingName(raw.value, name);
  if (taken !== undefined && !replace) {
    return fail('MCP_EXISTS', `A server named "${taken}" already exists. Remove it first, or choose another name.`);
  }
  const written = writeMcpFile(ctx.file, withServer(raw.value, name, spec));
  return then(ctx, written.ok && allow ? changeAllowed(ctx, name, true) : written);
}

function remove(ctx: Context, name: string): Result<McpListData> {
  const bad = badName(name);
  if (bad !== undefined) {
    return bad;
  }
  const raw = readMcpFile(ctx.file);
  const listed = allowedNames(ctx);
  if (!raw.ok) {
    return raw;
  }
  if (!listed.ok) {
    return listed;
  }
  const inFile = existingName(raw.value, name) !== undefined;
  if (!inFile && !listed.value.some((item) => sameServer(item, name))) {
    return notFound(name);
  }
  const written = inFile ? mutate(ctx, (document) => withoutServer(document, name)) : ok(undefined);
  return then(ctx, written.ok ? changeAllowed(ctx, name, false) : written);
}

function setDirect(ctx: Context, name: string): Result<McpListData> {
  const raw = readMcpFile(ctx.file);
  if (!raw.ok) {
    return raw;
  }
  return existingName(raw.value, name) === undefined ? notFound(name) : then(ctx, mutate(ctx, (document) => withDirect(document, name)));
}

function allow(ctx: Context, name: string, body: unknown): Result<McpListData> {
  const wanted = parseAllowBody(body);
  if (!wanted.ok) {
    return wanted;
  }
  const raw = readMcpFile(ctx.file);
  if (!raw.ok) {
    return raw;
  }
  const key = existingName(raw.value, name);
  if (wanted.value && key === undefined) {
    return notFound(name);
  }
  return then(ctx, changeAllowed(ctx, key ?? name, wanted.value));
}

async function check(ctx: Context): Promise<Result<McpCheckData>> {
  const saved = ctx.settings.global();
  if (!saved.ok) {
    return saved;
  }
  const { options } = ctx;
  const { controller } = saved.value;
  const raw = readMcpFile(ctx.file);
  return checkServers({
    piBin: controller.piBin ?? DEFAULT_PI_BIN,
    env: controllerEnv({ ...(options.env ?? process.env), PI_CODING_AGENT_DIR: options.agentDir }, controller.envPassthrough ?? []),
    cwd: existsSync(options.agentDir) ? options.agentDir : homedir(),
    timeoutMs: options.checkTimeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS,
    secrets: raw.ok ? secretValues(raw.value) : [],
  });
}

export function createMcpService(options: McpServiceOptions): McpService {
  const ctx: Context = { file: mcpFilePath(options.agentDir), settings: options.settings, options };
  return {
    list: () => view(ctx),
    add: (body) => add(ctx, body),
    remove: (name) => remove(ctx, name),
    setDirect: (name) => setDirect(ctx, name),
    allow: (name, body) => allow(ctx, name, body),
    check: () => check(ctx),
  };
}
