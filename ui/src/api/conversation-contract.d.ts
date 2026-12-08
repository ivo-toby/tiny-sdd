// The wire shapes of the conversations with the controlling agent (#244), shared by the daemon and the page.
// Declaration file without imports, like contract.d.ts, and imported with `import type` only.
// All text in it is untrusted; the page sets it as text only.

/** The step of a feature page a conversation was held in: the stage names of the CLI (`idea`, `brief`, `design`, `slices`, `build`, `accepted`). */
export type ConversationStep = 'idea' | 'brief' | 'design' | 'slices' | 'build' | 'accepted';

export interface ConversationSummary {
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
  readonly lastActivityAt: string;
  /** True while a controlling-agent process is running for it. */
  readonly running: boolean;
  /** True while the agent works on a turn. */
  readonly working: boolean;
  /** The feature and step it was started from; null for a conversation started elsewhere and for those from before #267, which belong to no feature. */
  readonly feature: string | null;
  readonly step: ConversationStep | null;
}

export interface ConversationListData {
  readonly conversations: readonly ConversationSummary[];
}

export interface ConversationCreateData {
  readonly conversation: ConversationSummary;
}

/** What happened in a conversation, as the harness reports it. Texts are capped; `truncated` says so. */
export type ConversationEvent =
  | { readonly type: 'turn_started' }
  | { readonly type: 'user_message'; readonly id: string; readonly text: string; readonly truncated: boolean }
  | { readonly type: 'text_delta'; readonly id: string; readonly text: string }
  | { readonly type: 'text_final'; readonly id: string; readonly text: string; readonly truncated: boolean }
  | { readonly type: 'reasoning_delta'; readonly id: string; readonly text: string }
  | { readonly type: 'reasoning_final'; readonly id: string; readonly text: string; readonly truncated: boolean }
  | {
      readonly type: 'tool_started';
      readonly id: string;
      readonly name: string;
      /** The shell command of a `bash` call, else null. */
      readonly command: string | null;
      /** The arguments as one line of JSON, capped. */
      readonly args: string;
    }
  | {
      readonly type: 'tool_ended';
      readonly id: string;
      readonly name: string;
      readonly result: string;
      readonly truncated: boolean;
      readonly isError: boolean;
      readonly durationMs: number | null;
    }
  | { readonly type: 'turn_settled'; readonly aborted: boolean }
  | { readonly type: 'error'; readonly code: string; readonly message: string }
  | { readonly type: 'notice'; readonly message: string };

/** One event of the stream; `seq` counts from 1 for as long as the daemon runs. */
export interface ConversationFrame {
  readonly seq: number;
  readonly at: string;
  readonly event: ConversationEvent;
}

export type ConversationItem =
  | { readonly kind: 'user'; readonly id: string; readonly text: string; readonly truncated: boolean }
  | { readonly kind: 'assistant'; readonly id: string; readonly text: string; readonly truncated: boolean; readonly streaming: boolean }
  | { readonly kind: 'reasoning'; readonly id: string; readonly text: string; readonly truncated: boolean; readonly streaming: boolean }
  | {
      readonly kind: 'tool';
      readonly id: string;
      readonly name: string;
      readonly command: string | null;
      readonly args: string;
      readonly state: 'running' | 'done';
      readonly result: string | null;
      readonly truncated: boolean;
      readonly isError: boolean;
      readonly durationMs: number | null;
    }
  | { readonly kind: 'error'; readonly id: string; readonly code: string; readonly message: string }
  | { readonly kind: 'notice'; readonly id: string; readonly message: string };

export interface ConversationData {
  readonly conversation: ConversationSummary;
  readonly items: readonly ConversationItem[];
  readonly working: boolean;
  /** The stream continues after this sequence number (`?after=`). */
  readonly seq: number;
  /** Set when the history could not be loaded from the agent. */
  readonly historyError: { readonly code: string; readonly message: string } | null;
}

export interface ConversationSendData {
  readonly mode: 'prompt' | 'steer';
}

export interface ConversationAbortData {
  readonly aborted: boolean;
}

export interface ConversationDeleteData {
  readonly deleted: true;
}
