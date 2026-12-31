import type { ConversationEvent, ConversationItem } from '../api/conversation-contract.js';
import type { Result } from '../result.js';

export type AgentKind = 'pi' | 'claude';

/** What the agent is started with, for every role (the controlling agent, the reviewer). */
export interface HarnessSettings {
  /** Which agent runs the role; `pi` when missing. With `claude`, `provider` and `piBin` are not used and `model` is a Claude model id or alias. */
  readonly agent?: AgentKind | undefined;
  readonly piBin: string;
  readonly provider: string;
  readonly model: string;
  readonly thinking: string | undefined;
  /** The one skill to load; without it no skill is loaded at all. */
  readonly skillPath: string | undefined;
  /** MCP servers of Pi's `mcp.json` the agent may use; none or an empty list turns MCP off. */
  readonly mcpServers?: readonly string[] | undefined;
}

/** How a harness speaks of its agent and of the config key to fix, in the messages it returns. */
export interface AgentNames {
  readonly name: string;
  readonly configKey: string;
}

export const CONTROLLER_NAMES: AgentNames = { name: 'controlling agent', configKey: 'controller' };

export interface HarnessStartOptions {
  /** The project folder: the agent works there. */
  readonly cwd: string;
  /** Created by the agent on the first message, resumed when it exists. */
  readonly sessionFile: string;
  readonly settings: HarnessSettings;
  /** Pi's `--tools` allowlist. Default: every tool the controlling agent gets. */
  readonly tools?: string;
  readonly agent?: AgentNames;
  /** The system prompt addition, a file shipped with the UI. */
  readonly promptFile: string;
  /** The whole environment of the agent process; nothing else is inherited. */
  readonly env: Readonly<Record<string, string>>;
}

export interface ExitInfo {
  /** False when `stop()` asked for it. */
  readonly unexpected: boolean;
  readonly detail: string;
}

export interface HarnessHandlers {
  readonly onEvent: (event: ConversationEvent) => void;
  readonly onExit: (info: ExitInfo) => void;
}

/** What the agent did with a message: `handled` means no turn started for it. */
export type Disposition = 'started' | 'queued' | 'handled';

/** The last thing the agent said, in full (not cut to the page's display limits). */
export interface AgentAnswer {
  readonly text: string;
  /** Pi's stop reason of that message (`stop`, `length`, `error`, `aborted`), or null when it gave none. */
  readonly stopReason: string | null;
  /** What the provider said when the call failed (`stopReason` is `error`); null otherwise or when it said nothing. */
  readonly errorMessage?: string | null;
}

/**
 * What one turn used, as the model reported it. `reasoning` and `costUsd` are null when the model did not report them; a turn whose model
 * reported no tokens at all has no `TurnUsage` (null), which is unknown and never zero.
 */
export interface TurnUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  /** Whether any message of the turn reported cache activity. A backend that never reports it (for example llama.cpp) leaves this false: its zeros are unknown, not a measured zero. */
  readonly cacheObserved: boolean;
  readonly reasoning: number | null;
  /** The model's own estimate in US dollars; not a bill. */
  readonly costUsd: number | null;
}

/** One agent process for one conversation. Another agent can be added by implementing this. */
export interface ControllerHarness {
  readonly alive: boolean;
  /** Starts the process, or resumes the session in `sessionFile`; resolves when it answers. */
  start(): Promise<Result<void>>;
  /**
   * `prompt` starts a turn and fails while one runs. `steer` is a prompt that Pi itself places: it starts a turn
   * when none runs and queues behind the running one otherwise, so the caller never has to guess which.
   */
  send(text: string, mode: 'prompt' | 'steer'): Promise<Result<Disposition>>;
  /** Drops the messages Pi still holds in its steering and follow-up queues. */
  clearQueue(): Promise<Result<void>>;
  /** Drops queued messages and stops the running turn. */
  abort(): Promise<Result<void>>;
  /** The conversation so far, as the agent holds it. */
  history(): Promise<Result<readonly ConversationItem[]>>;
  /** The full text of the agent's last message, for a caller that has to parse it (the reviewer). */
  lastAnswer(): Promise<Result<AgentAnswer>>;
  /**
   * What the last turn used (only that turn: an earlier turn of a resumed session is not counted again), or null when the model
   * reported nothing. A failed or stopped turn reports what it used until then. Callable after the process ended.
   */
  turnUsage(): Promise<Result<TurnUsage | null>>;
  /** Orderly stop, then a kill after a grace period. Never rejects. */
  stop(): Promise<void>;
}

export type HarnessFactory = (options: HarnessStartOptions, handlers: HarnessHandlers) => ControllerHarness;
