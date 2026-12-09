import { existingName, readMcpFile, serversOf } from './config-file.js';
import { isRecord } from '../result.js';

/** A server in the shape the Claude Agent SDK takes. It holds `env` and `headers` values: it goes to the SDK and nowhere else. */
export type ClaudeServer =
  | { readonly type: 'stdio'; readonly command: string; readonly args: readonly string[]; readonly env: Readonly<Record<string, string>> }
  | { readonly type: 'http'; readonly url: string; readonly headers: Readonly<Record<string, string>> };

export interface ClaudeServers {
  readonly servers: Readonly<Record<string, ClaudeServer>>;
  /** Names that Pi's `mcp.json` has no usable server for (missing, disabled, neither a command nor a URL); the names only. */
  readonly unusable: readonly string[];
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function stringMap(value: unknown): Record<string, string> {
  return isRecord(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {};
}

function serverOf(entry: unknown): ClaudeServer | undefined {
  if (!isRecord(entry) || entry['enabled'] === false) {
    return undefined;
  }
  const { command, url } = entry;
  if (typeof command === 'string' && command !== '') {
    return { type: 'stdio', command, args: strings(entry['args']), env: stringMap(entry['env']) };
  }
  return typeof url === 'string' && url !== '' ? { type: 'http', url, headers: stringMap(entry['headers']) } : undefined;
}

/** The named servers of Pi's `mcp.json` (read from `file`). A file that cannot be read leaves every name unusable. */
export function claudeServers(file: string, names: readonly string[]): ClaudeServers {
  const raw = readMcpFile(file);
  const servers: Record<string, ClaudeServer> = {};
  const unusable: string[] = [];
  for (const name of names) {
    const key = raw.ok ? existingName(raw.value, name) : undefined;
    const server = raw.ok && key !== undefined ? serverOf(serversOf(raw.value)[key]) : undefined;
    if (server === undefined) {
      unusable.push(name);
    } else {
      servers[name] = server;
    }
  }
  return { servers, unusable };
}
