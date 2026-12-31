import { isRecord } from '../result.js';
import type { AgentAnswer, TurnUsage } from './harness.js';
import type { ConversationEvent } from '../api/conversation-contract.js';
import { cap, MAX_RESULT_CHARS } from './limits.js';

/** What one turn used, read from the result message. Costs are the SDK's own estimate and are null when it gave none. The tokens are those of the turn; the cost needs `ClaudeCostMeter`. */
export interface ClaudeTurnUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheCreationTokens: number;
  /** The session's running total, as the SDK gives it on every result. */
  readonly totalCostUsd: number | null;
  /** What this turn alone cost; null when the SDK gave no cost or the session's earlier total is unknown. */
  readonly turnCostUsd: number | null;
  readonly durationMs: number | null;
  readonly numTurns: number | null;
}

/** The answer's size limit is the reviewer's, as with Pi. */
const MAX_ANSWER_CHARS = 1_048_576;
const MAX_ERROR_CHARS = 600;

const SIGN_IN_HELP = 'Sign in on the machine of the daemon (run "claude", then /login), or give the daemon ANTHROPIC_API_KEY and name it in "envPassthrough" of the agent\'s settings.';

const KNOWN_CAUSES: Readonly<Record<string, string>> = {
  authentication_failed: `The Claude sign-in did not work. ${SIGN_IN_HELP}`,
  oauth_org_not_allowed: `The Claude account is not allowed for this organization. ${SIGN_IN_HELP}`,
  billing_error: 'Claude refused the call because of a billing problem on the account.',
  account_on_hold: 'The Claude account is on hold.',
  rate_limit: 'Claude refused the call because a usage or rate limit is reached. Try again later.',
  model_not_found: 'Claude does not know this model. Check the model name in the settings.',
};

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function nullable(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function usageOf(result: Record<string, unknown>): ClaudeTurnUsage {
  const usage = isRecord(result['usage']) ? result['usage'] : {};
  return {
    inputTokens: number(usage['input_tokens']),
    outputTokens: number(usage['output_tokens']),
    cacheReadTokens: number(usage['cache_read_input_tokens']),
    cacheCreationTokens: number(usage['cache_creation_input_tokens']),
    totalCostUsd: nullable(result['total_cost_usd']),
    turnCostUsd: null,
    durationMs: nullable(result['duration_ms']),
    numTurns: nullable(result['num_turns']),
  };
}

/** The SDK counts cache reads and writes apart from input; zero everywhere means it reported nothing. */
export function turnUsageOf(usage: ClaudeTurnUsage | null): TurnUsage | null {
  if (usage === null || usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheCreationTokens === 0) {
    return null;
  }
  return { input: usage.inputTokens, output: usage.outputTokens, cacheRead: usage.cacheReadTokens, cacheWrite: usage.cacheCreationTokens, cacheObserved: true, reasoning: null, costUsd: usage.turnCostUsd !== null && usage.turnCostUsd > 0 ? usage.turnCostUsd : null };
}

function failureText(result: Record<string, unknown>, cause: string | undefined): string {
  const known = cause === undefined ? undefined : KNOWN_CAUSES[cause];
  const said = typeof result['result'] === 'string' ? result['result'].trim() : '';
  const errors = Array.isArray(result['errors']) ? result['errors'].filter((item): item is string => typeof item === 'string').join(' ') : '';
  const detail = [said, errors].filter((part) => part !== '').join(' ');
  if (known !== undefined) {
    return detail === '' ? known : `${known} (it said: ${detail})`;
  }
  return detail === '' ? 'The model call failed.' : detail;
}

export interface TurnOutcome {
  readonly answer: AgentAnswer;
  readonly usage: ClaudeTurnUsage;
  readonly events: readonly ConversationEvent[];
}

/**
 * The end of a turn. `aborted` is true when the operator stopped it: no error is shown for that, whatever the SDK's result says.
 * `streamedText` is the text the turn showed, used when the result carries none.
 */
export function turnOutcome(result: Record<string, unknown>, aborted: boolean, cause: string | undefined, streamedText: string): TurnOutcome {
  const failed = result['is_error'] === true || result['subtype'] !== 'success';
  const usage = usageOf(result);
  const said = typeof result['result'] === 'string' && result['result'] !== '' ? result['result'] : streamedText;
  if (aborted) {
    return { answer: { text: said.slice(0, MAX_ANSWER_CHARS), stopReason: 'aborted', errorMessage: null }, usage, events: [{ type: 'turn_settled', aborted: true }] };
  }
  if (failed) {
    const message = cap(failureText(result, cause), MAX_RESULT_CHARS).text;
    return { answer: { text: '', stopReason: 'error', errorMessage: message.slice(0, MAX_ERROR_CHARS) }, usage, events: [{ type: 'error', code: 'AGENT_ERROR', message }, { type: 'turn_settled', aborted: false }] };
  }
  const stopReason = result['stop_reason'] === 'max_tokens' ? 'length' : 'stop';
  return { answer: { text: said.slice(0, MAX_ANSWER_CHARS), stopReason, errorMessage: null }, usage, events: [{ type: 'turn_settled', aborted: false }] };
}
