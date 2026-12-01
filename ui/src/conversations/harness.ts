import type { ConversationEvent, ConversationItem } from '../api/conversation-contract.js';
import type { Result } from '../result.js';
import type { EffectiveController } from './settings.js';

export interface HarnessStartOptions {
  /** The project folder: the agent works there. */
  readonly cwd: string;
  /** Created by the agent on the first message, resumed when it exists. */
  readonly sessionFile: string;
  readonly settings: EffectiveController;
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

/** One agent process for one conversation. Another agent can be added by implementing this. */
export interface ControllerHarness {
  readonly alive: boolean;
  /** Starts the process, or resumes the session in `sessionFile`; resolves when it answers. */
  start(): Promise<Result<void>>;
  /** `prompt` starts a turn, `steer` adds to the running one. */
  send(text: string, mode: 'prompt' | 'steer'): Promise<Result<Disposition>>;
  /** Drops queued messages and stops the running turn. */
  abort(): Promise<Result<void>>;
  /** The conversation so far, as the agent holds it. */
  history(): Promise<Result<readonly ConversationItem[]>>;
  /** Orderly stop, then a kill after a grace period. Never rejects. */
  stop(): Promise<void>;
}

export type HarnessFactory = (options: HarnessStartOptions, handlers: HarnessHandlers) => ControllerHarness;
