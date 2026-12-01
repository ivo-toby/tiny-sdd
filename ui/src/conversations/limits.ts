/** Sizes the page and the daemon hold. Everything the agent writes is untrusted text and is capped. */
export const MAX_TEXT_CHARS = 20_000;
export const MAX_RESULT_CHARS = 8000;
export const MAX_ARGS_CHARS = 2000;
export const MAX_COMMAND_CHARS = 2000;
export const MAX_MESSAGE_CHARS = 16_000;
export const MAX_TITLE_CHARS = 80;

export interface Capped {
  readonly text: string;
  readonly truncated: boolean;
}

export function cap(text: string, max: number): Capped {
  return text.length > max ? { text: text.slice(0, max), truncated: true } : { text, truncated: false };
}
