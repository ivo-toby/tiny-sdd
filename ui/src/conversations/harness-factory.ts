import { createClaudeHarnessFactory, type ClaudeHarnessOptions } from './claude-harness.js';
import type { HarnessFactory } from './harness.js';
import { createPiHarnessFactory, type PiHarnessOptions } from './pi-harness.js';

export interface AgentHarnessOptions {
  readonly pi?: HarnessFactory | PiHarnessOptions;
  readonly claude?: HarnessFactory | ClaudeHarnessOptions;
}

function factoryOf<T extends object>(given: HarnessFactory | T | undefined, make: (options: T | undefined) => HarnessFactory): HarnessFactory {
  return typeof given === 'function' ? given : make(given);
}

/**
 * The factory every role gets: it picks the harness by the `agent` of the settings it is started with (`pi` when the
 * settings name none), so the choice is made per role by the settings and nowhere else.
 */
export function createAgentHarnessFactory(options: AgentHarnessOptions = {}): HarnessFactory {
  const pi = factoryOf(options.pi, createPiHarnessFactory);
  const claude = factoryOf(options.claude, createClaudeHarnessFactory);
  return (start, handlers) => (start.settings.agent === 'claude' ? claude(start, handlers) : pi(start, handlers));
}
