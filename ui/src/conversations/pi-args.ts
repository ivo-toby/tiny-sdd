import type { HarnessStartOptions } from './harness.js';

export const CONTROLLER_TOOLS = 'read,bash,edit,write,grep,find,ls';

/** The Pi command line: only the given skill, no extensions, MCP servers or prompt templates. */
export function piArguments(options: HarnessStartOptions): string[] {
  const { settings } = options;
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
    '--no-mcp',
    '--no-prompt-templates',
    '--no-skills',
    '--skill',
    settings.skillPath,
    '--tools',
    CONTROLLER_TOOLS,
    '--no-approve',
    '--append-system-prompt',
    options.promptFile,
  ];
}
