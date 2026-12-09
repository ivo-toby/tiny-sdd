// The MCP card without a DOM: what the add form sends, how a row and a check result read as words.
import type { McpServerCheck, McpServerEntry } from '../../src/api/mcp-contract.js';

export type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly field: string; readonly message: string };

/** What the SearXNG preset creates. */
export const SEARXNG = { name: 'searxng', command: 'npx', args: ['-y', 'mcp-searxng@2.11.0'], variable: 'SEARXNG_URL', description: 'Web search and page reading' } as const;

export type AddInput =
  | { readonly kind: 'searxng'; readonly address: string }
  | { readonly kind: 'command'; readonly name: string; readonly command: string; readonly variables: string; readonly description: string }
  | { readonly kind: 'url'; readonly name: string; readonly url: string; readonly headers: string; readonly description: string };

const SERVER_NAME = /^[A-Za-z0-9_-]{1,64}$/u;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const HEADER_NAME = /^[A-Za-z0-9-]+$/u;
const WEB_ADDRESS = /^https?:\/\/[^\s/]+/iu;
const LINE_BREAK = /\r?\n/u;
const MAX_TOOLS_SHOWN = 12;

/** Lines of NAME=value; a blank line is skipped. The first `=` splits, so a value may hold more of them. */
export function parsePairs(text: string, label: string, kind: 'variable' | 'header'): Parsed<Record<string, string>> {
  const pattern = kind === 'variable' ? ENV_NAME : HEADER_NAME;
  const out: Record<string, string> = {};
  for (const [index, line] of text.split(LINE_BREAK).entries()) {
    if (line.trim() === '') {
      continue;
    }
    const at = line.indexOf('=');
    const name = at === -1 ? '' : line.slice(0, at).trim();
    if (!pattern.test(name)) {
      return { ok: false, field: label, message: `${label}: line ${String(index + 1)} is not NAME=value (a name with letters, digits and ${kind === 'variable' ? '"_"' : '"-"'}).` };
    }
    out[name] = line.slice(at + 1).trim();
  }
  return { ok: true, value: out };
}

function nameProblem(name: string): string | null {
  if (name.trim() === '') {
    return 'The name is required.';
  }
  return SERVER_NAME.test(name.trim()) ? null : 'The name may only have letters, digits, "_" and "-" (at most 64).';
}

function webAddress(value: string, label: string, field: string): Parsed<string> {
  const text = value.trim();
  if (text === '') {
    return { ok: false, field, message: `${label} is required.` };
  }
  return WEB_ADDRESS.test(text) && URL.canParse(text) ? { ok: true, value: text } : { ok: false, field, message: `${label} must start with http:// or https:// and name a host.` };
}

function described(description: string): { description?: string } {
  return description.trim() === '' ? {} : { description: description.trim() };
}

function preset(address: string): Parsed<object> {
  const url = webAddress(address, 'The SearXNG address', 'address');
  if (!url.ok) {
    return url;
  }
  const { name, command, args, variable, description } = SEARXNG;
  return { ok: true, value: { kind: 'command', name, command, args: [...args], env: { [variable]: url.value }, description, allow: true } };
}

function commandBody(input: Extract<AddInput, { kind: 'command' }>): Parsed<object> {
  const problem = nameProblem(input.name);
  if (problem !== null) {
    return { ok: false, field: 'name', message: problem };
  }
  if (input.command.trim() === '') {
    return { ok: false, field: 'command', message: 'The command is required.' };
  }
  const env = parsePairs(input.variables, 'The variables', 'variable');
  return env.ok ? { ok: true, value: { kind: 'command', name: input.name.trim(), command: input.command.trim(), env: env.value, ...described(input.description) } } : { ...env, field: 'variables' };
}

function urlBody(input: Extract<AddInput, { kind: 'url' }>): Parsed<object> {
  const problem = nameProblem(input.name);
  if (problem !== null) {
    return { ok: false, field: 'name', message: problem };
  }
  const url = webAddress(input.url, 'The URL', 'url');
  if (!url.ok) {
    return url;
  }
  const headers = parsePairs(input.headers, 'The headers', 'header');
  return headers.ok ? { ok: true, value: { kind: 'url', name: input.name.trim(), url: url.value, headers: headers.value, ...described(input.description) } } : { ...headers, field: 'headers' };
}

/** The body of `POST /api/mcp/servers`, or the sentence that names the field to fix. */
export function addBody(input: AddInput): Parsed<object> {
  if (input.kind === 'searxng') {
    return preset(input.address);
  }
  return input.kind === 'command' ? commandBody(input) : urlBody(input);
}

function whereLine(server: McpServerEntry): string {
  if (server.command !== null) {
    return `Runs ${server.command}`;
  }
  return server.url === null ? 'Nothing to run or connect to.' : `Connects to ${server.url}`;
}

/** What the server runs or connects to, and which variable or header names it sends, with no value. */
export function runsLines(server: McpServerEntry): string[] {
  if (server.missing) {
    return ["It is named in the writer's list, but Pi's mcp.json has no such server. Remove it from the list."];
  }
  return [
    whereLine(server),
    ...(server.envKeys.length > 0 ? [`Variables: ${server.envKeys.join(', ')} (values are not shown).`] : []),
    ...(server.headerKeys.length > 0 ? [`Headers: ${server.headerKeys.join(', ')} (values are not shown).`] : []),
    ...(server.description === null ? [] : [server.description]),
  ];
}

/** The warnings that stop the writer from using a server. */
export function problemLines(server: McpServerEntry): string[] {
  if (server.missing) {
    return [];
  }
  return [
    ...(server.direct ? [] : [`Its tools are not reachable by the writer: the exposure is "${server.exposure ?? ''}", not "direct".`]),
    ...(server.enabled ? [] : ["It is switched off in Pi's mcp.json."]),
  ];
}

function toolWord(count: number): string {
  return count === 1 ? 'tool' : 'tools';
}

function toolsText(tools: readonly string[]): string {
  const shown = tools.slice(0, MAX_TOOLS_SHOWN).join(', ');
  return tools.length > MAX_TOOLS_SHOWN ? `${shown} and ${String(tools.length - MAX_TOOLS_SHOWN)} more` : shown;
}

/** One sentence per outcome; `check` is undefined when Pi did not report the server. */
export function checkText(name: string, check: McpServerCheck | undefined): { readonly tone: 'ok' | 'bad' | 'warn'; readonly text: string } {
  if (check === undefined) {
    return { tone: 'warn', text: 'Pi did not report this server.' };
  }
  if (check.connected) {
    const count = check.tools.length;
    return { tone: 'ok', text: count === 0 ? 'Connects. It offers no tools.' : `Connects. ${String(count)} ${toolWord(count)}: ${toolsText(check.tools)}.` };
  }
  if (check.state === 'disabled') {
    return { tone: 'warn', text: "Switched off in Pi's mcp.json, so it was not checked." };
  }
  if (check.state === 'needs-auth') {
    return { tone: 'bad', text: `Needs a sign-in. Run "pi mcp login ${name}" in a shell.` };
  }
  return { tone: 'bad', text: check.error === null ? `Does not connect (${check.state}).` : `Does not connect. ${check.error}` };
}
