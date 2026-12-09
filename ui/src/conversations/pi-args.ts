import type { HarnessStartOptions } from './harness.js';

export const CONTROLLER_TOOLS = 'read,bash,edit,write,grep,find,ls';

/** Pi names a server's tools `mcp__<server>__<tool>`, with every character other than letters, digits and `_` replaced by `_`. */
export function mcpToolPattern(server: string): string {
  return `mcp__${server.replaceAll(/[^A-Za-z0-9_]/gu, '_')}__*`;
}

/**
 * The Pi command line: only the given skill (none for the reviewer), no extensions or prompt templates. MCP is off unless the
 * settings name servers; then only the tools of those servers are added to the allowlist.
 */
export function piArguments(options: HarnessStartOptions): string[] {
  const { settings } = options;
  const servers = settings.mcpServers ?? [];
  const tools = [options.tools ?? CONTROLLER_TOOLS, ...servers.map(mcpToolPattern)].join(',');
  return [
    '--mode',
    'rpc',
    '--session',
    options.sessionFile,
    '--provider',
    settings.provider,
    '--model',
    settings.model,
    ...(settings.thinking === undefined ? [] : ['--thinking', settings.thinking]),
    '--no-extensions',
    // `--no-extensions` also turns off Pi's built-in MCP support; naming it with `-e` keeps only that one.
    ...(servers.length === 0 ? ['--no-mcp'] : ['--extension', 'builtin:mcp']),
    '--no-prompt-templates',
    '--no-skills',
    ...(settings.skillPath === undefined ? [] : ['--skill', settings.skillPath]),
    '--tools',
    tools,
    '--no-approve',
    '--append-system-prompt',
    options.promptFile,
  ];
}
