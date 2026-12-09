import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fail, isRecord, ok, type Result } from '../result.js';
import type { AgentKind } from './harness.js';

/** The `controller` key of the daemon config. Every key is optional; provider and model must exist after merging with a project's override. */
export interface ControllerConfig {
  /** `pi` (default) or `claude`. With `claude`, `provider` and `piBin` are not used and `model` is a Claude model id or alias. */
  readonly agent?: AgentKind;
  readonly piBin?: string;
  readonly provider?: string;
  readonly model?: string;
  readonly thinking?: string;
  readonly skillPath?: string;
  /** Names of daemon environment variables handed to the agent process, nothing else is. */
  readonly envPassthrough?: readonly string[];
  /** Names of MCP servers from Pi's own `mcp.json` that the agent may use (web search, for one). Without any, MCP is off. */
  readonly mcpServers?: readonly string[];
  /** Minutes without activity before an idle agent process is stopped. Default 15. */
  readonly idleMinutes?: number;
  /** Most agent processes running at once. Default 4. */
  readonly maxProcesses?: number;
}

/** What a project may override, stored with the project in the registry. */
export interface ControllerOverride {
  readonly agent?: AgentKind;
  readonly provider?: string;
  readonly model?: string;
  readonly thinking?: string;
}

export const DEFAULT_PI_BIN = 'pi';
export const DEFAULT_IDLE_MINUTES = 15;
export const DEFAULT_MAX_PROCESSES = 4;
const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const SERVER_NAME = /^[A-Za-z0-9_-]{1,64}$/u;
const MAX_VALUE = 200;
const MAX_IDLE_MINUTES = 1440;
const MAX_PROCESSES = 64;
const SPACE_CODE = 32;
const PREFIX = 'controller.';
const CONTROLLER_KEYS = ['agent', 'piBin', 'provider', 'model', 'thinking', 'skillPath', 'envPassthrough', 'mcpServers', 'idleMinutes', 'maxProcesses'];
const OVERRIDE_KEYS = ['agent', 'provider', 'model', 'thinking'];

type Raw = Record<string, unknown>;

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) < SPACE_CODE) {
      return true;
    }
  }
  return false;
}

/** A value that cannot be mistaken for a flag and holds no control character. */
function plainText(raw: Raw, key: string): string | undefined | Error {
  const value = raw[key];
  if (value === undefined) {
    return undefined;
  }
  const clean = typeof value === 'string' && value.trim() !== '' && value.length <= MAX_VALUE && !value.startsWith('-') && !hasControlCharacter(value);
  return clean ? value : new Error(`"${PREFIX}${key}" must be a non-empty string without control characters that does not start with "-"`);
}

export const AGENT_KINDS: readonly AgentKind[] = ['pi', 'claude'];

function agentKind(raw: Raw): AgentKind | undefined | Error {
  const value = raw['agent'];
  if (value === undefined) {
    return undefined;
  }
  return value === 'pi' || value === 'claude' ? value : new Error(`"${PREFIX}agent" must be one of ${AGENT_KINDS.join(', ')}`);
}

function thinkingLevel(raw: Raw): string | undefined | Error {
  const value = plainText(raw, 'thinking');
  if (value === undefined || value instanceof Error) {
    return value;
  }
  return THINKING_LEVELS.includes(value) ? value : new Error(`"${PREFIX}thinking" must be one of ${THINKING_LEVELS.join(', ')}`);
}

function integer(raw: Raw, key: string, max: number): number | undefined | Error {
  const value = raw[key];
  if (value === undefined) {
    return undefined;
  }
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max ? value : new Error(`"${PREFIX}${key}" must be a whole number from 1 to ${String(max)}`);
}

function names(raw: Raw): readonly string[] | undefined | Error {
  const value = raw['envPassthrough'];
  if (value === undefined) {
    return undefined;
  }
  const valid = Array.isArray(value) && value.every((item) => typeof item === 'string' && ENV_NAME.test(item));
  return valid ? value.filter((item): item is string => typeof item === 'string') : new Error(`"${PREFIX}envPassthrough" must be a list of environment variable names (letters, digits and underscore)`);
}

function servers(raw: Raw): readonly string[] | undefined | Error {
  const value = raw['mcpServers'];
  if (value === undefined) {
    return undefined;
  }
  const valid = Array.isArray(value) && value.every((item) => typeof item === 'string' && SERVER_NAME.test(item));
  return valid ? value.filter((item): item is string => typeof item === 'string') : new Error(`"${PREFIX}mcpServers" must be a list of MCP server names (letters, digits, "_" and "-")`);
}

function absolute(raw: Raw, key: string): string | undefined | Error {
  const value = plainText(raw, key);
  if (value === undefined || value instanceof Error) {
    return value;
  }
  return key === 'piBin' || isAbsolute(value) ? value : new Error(`"${PREFIX}${key}" must be an absolute path`);
}

function firstError(values: readonly unknown[]): Error | undefined {
  return values.find((value): value is Error => value instanceof Error);
}

/** The value, or undefined for a missing one or an error (already reported by the caller). */
function settled<T extends string | number | readonly string[]>(value: T | undefined | Error): T | undefined {
  return value instanceof Error ? undefined : value;
}

function unknownKey(raw: Raw, known: readonly string[]): Error | undefined {
  const key = Object.keys(raw).find((candidate) => !known.includes(candidate));
  return key === undefined ? undefined : new Error(`unknown key "${PREFIX}${key}"`);
}

/** Parses the `controller` value of the daemon config. A problem is a message for `CONFIG_INVALID`. */
export function parseControllerConfig(value: unknown): ControllerConfig | undefined | Error {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    return new Error('"controller" must be an object');
  }
  const parts = {
    agent: agentKind(value),
    piBin: absolute(value, 'piBin'),
    provider: plainText(value, 'provider'),
    model: plainText(value, 'model'),
    thinking: thinkingLevel(value),
    skillPath: absolute(value, 'skillPath'),
    envPassthrough: names(value),
    mcpServers: servers(value),
    idleMinutes: integer(value, 'idleMinutes', MAX_IDLE_MINUTES),
    maxProcesses: integer(value, 'maxProcesses', MAX_PROCESSES),
  };
  const problem = unknownKey(value, CONTROLLER_KEYS) ?? firstError(Object.values(parts));
  if (problem !== undefined) {
    return problem;
  }
  const text = { agent: settled(parts.agent), piBin: settled(parts.piBin), provider: settled(parts.provider), model: settled(parts.model), thinking: settled(parts.thinking), skillPath: settled(parts.skillPath) };
  const mcpServers = settled(parts.mcpServers);
  return { ...textSettings(text), ...limitSettings(settled(parts.envPassthrough), settled(parts.idleMinutes), settled(parts.maxProcesses)), ...(mcpServers === undefined ? {} : { mcpServers }) };
}

type TextSettings = Pick<ControllerConfig, 'agent' | 'piBin' | 'provider' | 'model' | 'thinking' | 'skillPath'>;

function textSettings(text: { readonly [K in keyof TextSettings]: TextSettings[K] | undefined }): TextSettings {
  return {
    ...(text.agent === undefined ? {} : { agent: text.agent }),
    ...(text.piBin === undefined ? {} : { piBin: text.piBin }),
    ...(text.provider === undefined ? {} : { provider: text.provider }),
    ...(text.model === undefined ? {} : { model: text.model }),
    ...(text.thinking === undefined ? {} : { thinking: text.thinking }),
    ...(text.skillPath === undefined ? {} : { skillPath: text.skillPath }),
  };
}

function limitSettings(envPassthrough: readonly string[] | undefined, idleMinutes: number | undefined, maxProcesses: number | undefined): Pick<ControllerConfig, 'envPassthrough' | 'idleMinutes' | 'maxProcesses'> {
  return {
    ...(envPassthrough === undefined ? {} : { envPassthrough }),
    ...(idleMinutes === undefined ? {} : { idleMinutes }),
    ...(maxProcesses === undefined ? {} : { maxProcesses }),
  };
}

/** Parses the optional `controller` object of a registry entry. */
export function parseControllerOverride(value: unknown): ControllerOverride | undefined | Error {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    return new Error('"controller" must be an object');
  }
  const parts = { agent: agentKind(value), provider: plainText(value, 'provider'), model: plainText(value, 'model'), thinking: thinkingLevel(value) };
  const problem = unknownKey(value, OVERRIDE_KEYS) ?? firstError(Object.values(parts));
  if (problem !== undefined) {
    return problem;
  }
  const { agent, provider, model, thinking } = { agent: settled(parts.agent), provider: settled(parts.provider), model: settled(parts.model), thinking: settled(parts.thinking) };
  return {
    ...(agent === undefined ? {} : { agent }),
    ...(provider === undefined ? {} : { provider }),
    ...(model === undefined ? {} : { model }),
    ...(thinking === undefined ? {} : { thinking }),
  };
}

/** What one conversation starts its agent with. */
export interface EffectiveController {
  readonly agent: AgentKind;
  readonly piBin: string;
  readonly provider: string;
  readonly model: string;
  readonly thinking: string | undefined;
  readonly skillPath: string;
  readonly envPassthrough: readonly string[];
  readonly mcpServers: readonly string[];
}

export function defaultSkillPath(home: string = homedir()): string {
  return join(home, '.agents', 'tinysdd', 'skills', 'tinysdd');
}

function notConfigured(missing: readonly string[], agent: AgentKind): Result<never> {
  const names = missing.map((name) => `"${PREFIX}${name}"`).join(' and ');
  const example = agent === 'claude' ? '{"controller": {"agent": "claude", "model": "opus"}}' : '{"controller": {"provider": "anthropic", "model": "claude-sonnet-4-5"}}';
  return fail(
    'CONTROLLER_NOT_CONFIGURED',
    `The controlling agent has no ${names}. Set ${names} in the daemon config (for example ${example}), or give this project a "controller" override in projects.json, or set it on the Settings page. A saved value applies to the next conversation; no restart is needed.`,
  );
}

type Chosen = 'provider' | 'model' | 'thinking';

function pick(key: Chosen, override: ControllerOverride | undefined, config: ControllerConfig | undefined): string | undefined {
  return override?.[key] ?? config?.[key];
}

/** What stands in for the provider of a Claude agent, which has none: it keeps `provider/model` readable on the page. */
export const CLAUDE_PROVIDER = 'claude';

function missingKeys(provider: string | undefined, model: string | undefined): string[] {
  return [...(provider === undefined ? ['provider'] : []), ...(model === undefined ? ['model'] : [])];
}

function kindOf(config: ControllerConfig | undefined, override: ControllerOverride | undefined): AgentKind {
  return override?.agent ?? config?.agent ?? 'pi';
}

/** The project's override wins over the daemon config. Provider and model have no default; a Claude agent needs no provider. */
export function resolveController(config: ControllerConfig | undefined, override: ControllerOverride | undefined, home?: string): Result<EffectiveController> {
  const agent = kindOf(config, override);
  const provider = agent === 'claude' ? CLAUDE_PROVIDER : pick('provider', override, config);
  const model = pick('model', override, config);
  if (provider === undefined || model === undefined) {
    return notConfigured(missingKeys(provider, model), agent);
  }
  return ok({ agent, provider, model, thinking: pick('thinking', override, config), ...fixedSettings(config ?? {}, home) });
}

function fixedSettings(base: ControllerConfig, home: string | undefined): Pick<EffectiveController, 'piBin' | 'skillPath' | 'envPassthrough' | 'mcpServers'> {
  return { piBin: base.piBin ?? DEFAULT_PI_BIN, skillPath: base.skillPath ?? defaultSkillPath(home), envPassthrough: base.envPassthrough ?? [], mcpServers: base.mcpServers ?? [] };
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The skill folder must exist and hold a SKILL.md; the message names the config key to change. */
export function checkSkillPath(skillPath: string, custom: boolean): Result<void> {
  if (isFile(join(skillPath, 'SKILL.md'))) {
    return ok(undefined);
  }
  const hint = custom ? 'Fix "controller.skillPath" in the daemon config.' : 'Install the TinySDD skill bundle with "tinysdd setup", or set "controller.skillPath" in the daemon config.';
  return fail('CONTROLLER_SKILL_MISSING', `The tinysdd skill was not found at ${skillPath} (no SKILL.md). ${hint}`);
}

const BASE_ENV = ['PATH', 'HOME', 'PI_CODING_AGENT_DIR'];

/** Exactly PATH, HOME and PI_CODING_AGENT_DIR (when set) plus the named variables that exist. */
export function controllerEnv(daemonEnv: Readonly<Record<string, string | undefined>>, passthrough: readonly string[]): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of [...BASE_ENV, ...passthrough]) {
    const value = daemonEnv[name];
    if (value !== undefined) {
      env[name] = value;
    }
  }
  return env;
}
