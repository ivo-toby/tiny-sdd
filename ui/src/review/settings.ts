import { fail, isRecord, ok, type Result } from '../result.js';
import { isSeverity, SEVERITIES, type Severity } from './findings.js';
import type { AgentKind } from '../conversations/harness.js';
import { CLAUDE_PROVIDER } from '../conversations/settings.js';
import { hasControlCharacter, pick, pickOr } from './text.js';

/** The `reviewer` key of the daemon config: the strong model that reviews. Provider and model must exist after merging with a project's override. */
export interface ReviewerConfig {
  /** `pi` (default) or `claude`. With `claude`, `provider` and `piBin` are not used and `model` is a Claude model id or alias. */
  readonly agent?: AgentKind | undefined;
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
  readonly thinking?: string | undefined;
  readonly piBin?: string | undefined;
  /** Names of daemon environment variables handed to the reviewer process, nothing else is. */
  readonly envPassthrough?: readonly string[] | undefined;
  /** Minutes one review may take before it is stopped. Default 30. */
  readonly timeoutMinutes?: number | undefined;
}

/** What a project may override of the reviewer. */
export interface ReviewerOverride {
  readonly agent?: AgentKind | undefined;
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
  readonly thinking?: string | undefined;
}

/** The `review` key of the daemon config, and a project's override of it. Every key is optional. */
export interface ReviewConfig {
  readonly enabled?: boolean | undefined;
  readonly threshold?: Severity | undefined;
  readonly maxRounds?: number | undefined;
  /** The most questions an interview asks before it ends by itself (#259). Not used by the review loop. */
  readonly maxQuestions?: number | undefined;
  readonly autoAccept?: boolean | undefined;
  /** Who the loop acts for: recorded as `--by` in the form `tiny-sdd-ui review loop, delegated by <operator>`. */
  readonly operator?: string | undefined;
}

export const DEFAULT_THRESHOLD: Severity = 'P2';
export const DEFAULT_MAX_ROUNDS = 3;
export const DEFAULT_MAX_QUESTIONS = 8;
export const DEFAULT_REVIEW_TIMEOUT_MINUTES = 30;
const MAX_ROUNDS = 10;
const MAX_QUESTIONS = 30;
const MAX_TIMEOUT_MINUTES = 240;
const MAX_VALUE = 200;
const MAX_OPERATOR = 60;
const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const REVIEWER_KEYS = ['agent', 'provider', 'model', 'thinking', 'piBin', 'envPassthrough', 'timeoutMinutes'];
const REVIEWER_OVERRIDE_KEYS = ['agent', 'provider', 'model', 'thinking'];
const REVIEW_KEYS = ['enabled', 'threshold', 'maxRounds', 'maxQuestions', 'autoAccept', 'operator'];

type Field<T> = (value: unknown) => T | undefined;

const word: Field<string> = (value) =>
  typeof value === 'string' && value.trim() !== '' && value.length <= MAX_VALUE && !value.startsWith('-') && !hasControlCharacter(value, false) ? value : undefined;
const agent: Field<AgentKind> = (value) => (value === 'pi' || value === 'claude' ? value : undefined);
const thinking: Field<string> = (value) => (typeof value === 'string' && THINKING_LEVELS.includes(value) ? value : undefined);
const threshold: Field<Severity> = (value) => (isSeverity(value) ? value : undefined);
const flag: Field<boolean> = (value) => (typeof value === 'boolean' ? value : undefined);
const operator: Field<string> = (value) =>
  typeof value === 'string' && value.trim() !== '' && value.length <= MAX_OPERATOR && !hasControlCharacter(value, false) && !value.startsWith('-') ? value.trim() : undefined;
const names: Field<readonly string[]> = (value) => (Array.isArray(value) && value.every((item) => typeof item === 'string' && ENV_NAME.test(item)) ? value.filter((item): item is string => typeof item === 'string') : undefined);

function whole(max: number): Field<number> {
  return (value) => (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max ? value : undefined);
}

const EXPECTED: Readonly<Record<string, string>> = {
  agent: 'pi or claude',
  provider: 'a non-empty string that does not start with "-"',
  model: 'a non-empty string that does not start with "-"',
  thinking: `one of ${THINKING_LEVELS.join(', ')}`,
  piBin: 'a non-empty string that does not start with "-" (a name on PATH, or an absolute path)',
  envPassthrough: 'a list of environment variable names (letters, digits and underscore)',
  timeoutMinutes: `a whole number from 1 to ${String(MAX_TIMEOUT_MINUTES)}`,
  enabled: 'true or false',
  threshold: SEVERITIES.join(', '),
  maxRounds: `a whole number from 1 to ${String(MAX_ROUNDS)}`,
  maxQuestions: `a whole number from 1 to ${String(MAX_QUESTIONS)}`,
  autoAccept: 'true or false',
  operator: `a non-empty label of at most ${String(MAX_OPERATOR)} characters without control characters that does not start with "-"`,
};

/** Reads the keys of one object through typed field readers; the first problem is kept as a message. */
class Fields {
  problem: Error | undefined;

  constructor(
    private readonly raw: Record<string, unknown>,
    private readonly section: string,
  ) {}

  get<T>(key: string, field: Field<T>): T | undefined {
    const value = this.raw[key];
    if (value === undefined) {
      return undefined;
    }
    const read = field(value);
    if (read === undefined) {
      this.problem ??= new Error(`"${this.section}.${key}" must be ${EXPECTED[key] ?? 'valid'}`);
    }
    return read;
  }
}

function open(value: unknown, section: string, known: readonly string[]): Fields | Error {
  if (!isRecord(value)) {
    return new Error(`"${section}" must be an object`);
  }
  const extra = Object.keys(value).find((key) => !known.includes(key));
  return extra === undefined ? new Fields(value, section) : new Error(`unknown key "${section}.${extra}"`);
}

/** Parses `reviewer` of the daemon config. A problem is a message for `CONFIG_INVALID`. */
export function parseReviewerConfig(value: unknown, section = 'reviewer'): ReviewerConfig | undefined | Error {
  if (value === undefined) {
    return undefined;
  }
  const fields = open(value, section, REVIEWER_KEYS);
  if (fields instanceof Error) {
    return fields;
  }
  const config: ReviewerConfig = {
    agent: fields.get('agent', agent),
    provider: fields.get('provider', word),
    model: fields.get('model', word),
    thinking: fields.get('thinking', thinking),
    piBin: fields.get('piBin', word),
    envPassthrough: fields.get('envPassthrough', names),
    timeoutMinutes: fields.get('timeoutMinutes', whole(MAX_TIMEOUT_MINUTES)),
  };
  return fields.problem ?? config;
}

export function parseReviewerOverride(value: unknown, section = 'reviewer'): ReviewerOverride | undefined | Error {
  if (value === undefined) {
    return undefined;
  }
  const fields = open(value, section, REVIEWER_OVERRIDE_KEYS);
  if (fields instanceof Error) {
    return fields;
  }
  const override: ReviewerOverride = { agent: fields.get('agent', agent), provider: fields.get('provider', word), model: fields.get('model', word), thinking: fields.get('thinking', thinking) };
  return fields.problem ?? override;
}

/** Parses `review` of the daemon config or of a registry entry. */
export function parseReviewConfig(value: unknown): ReviewConfig | undefined | Error {
  if (value === undefined) {
    return undefined;
  }
  const fields = open(value, 'review', REVIEW_KEYS);
  if (fields instanceof Error) {
    return fields;
  }
  const config: ReviewConfig = {
    enabled: fields.get('enabled', flag),
    threshold: fields.get('threshold', threshold),
    maxRounds: fields.get('maxRounds', whole(MAX_ROUNDS)),
    maxQuestions: fields.get('maxQuestions', whole(MAX_QUESTIONS)),
    autoAccept: fields.get('autoAccept', flag),
    operator: fields.get('operator', operator),
  };
  return fields.problem ?? config;
}

/** What one project's loop runs with. */
export interface EffectiveReview {
  readonly enabled: boolean;
  readonly threshold: Severity;
  readonly maxRounds: number;
  readonly maxQuestions: number;
  readonly autoAccept: boolean;
  readonly operator: string | undefined;
}

/** The project's override wins over the daemon config, key by key. */
export function resolveReview(config: ReviewConfig, override: ReviewConfig): EffectiveReview {
  return {
    enabled: pickOr(false, override.enabled, config.enabled),
    threshold: pickOr(DEFAULT_THRESHOLD, override.threshold, config.threshold),
    maxRounds: pickOr(DEFAULT_MAX_ROUNDS, override.maxRounds, config.maxRounds),
    maxQuestions: pickOr(DEFAULT_MAX_QUESTIONS, override.maxQuestions, config.maxQuestions),
    autoAccept: pickOr(false, override.autoAccept, config.autoAccept),
    operator: pick(override.operator, config.operator),
  };
}

/** What one review starts its Pi process with. */
export interface EffectiveReviewer {
  readonly agent: AgentKind;
  readonly piBin: string;
  readonly provider: string;
  readonly model: string;
  readonly thinking: string | undefined;
  readonly envPassthrough: readonly string[];
  readonly timeoutMinutes: number;
  /** Only the document writer and the interviewer have these; a reviewer judges the text without tools from outside. */
  readonly mcpServers?: readonly string[] | undefined;
}

/** The project's override wins over the daemon config; provider and model have no default (a Claude agent needs no provider). A missing key is named in the refusal. */
export function resolveReviewer(config: ReviewerConfig, override: ReviewerOverride, section: 'reviewer' | 'documentReviewer' = 'reviewer'): Result<EffectiveReviewer> {
  const kind = pickOr<AgentKind>('pi', override.agent, config.agent);
  const provider = kind === 'claude' ? CLAUDE_PROVIDER : pick(override.provider, config.provider);
  const model = pick(override.model, config.model);
  if (provider === undefined || model === undefined) {
    const missing = [...(provider === undefined ? [`"${section}.provider"`] : []), ...(model === undefined ? [`"${section}.model"`] : [])].join(' and ');
    const who = section === 'reviewer' ? 'The reviewer' : 'The reviewer for specs and plans';
    const example = kind === 'claude' ? `{"${section}": {"agent": "claude", "model": "opus"}}` : `{"${section}": {"provider": "anthropic", "model": "claude-opus-4-5"}}`;
    return fail(
      section === 'reviewer' ? 'REVIEWER_NOT_CONFIGURED' : 'DOCUMENT_REVIEWER_NOT_CONFIGURED',
      `${who} has no ${missing}. Set ${missing} in the daemon config (for example ${example}), or give this project a "${section}" override in projects.json, or set it on the Settings page. A saved value applies to the next review; no restart is needed. There is no default model.`,
    );
  }
  return ok({
    agent: kind,
    piBin: pickOr('pi', config.piBin),
    provider,
    model,
    thinking: pick(override.thinking, config.thinking),
    envPassthrough: pickOr([], config.envPassthrough),
    timeoutMinutes: pickOr(DEFAULT_REVIEW_TIMEOUT_MINUTES, config.timeoutMinutes),
  });
}

/** The `--by` label of everything the loop records. */
export function delegatedLabel(operatorName: string): string {
  return `tiny-sdd-ui review loop, delegated by ${operatorName}`;
}

/** The loop needs an operator to act for, and a reviewer; the refusal names the key to set. */
export function loopReadiness(review: EffectiveReview, reviewer: Result<EffectiveReviewer>): Result<{ readonly operator: string; readonly reviewer: EffectiveReviewer }> {
  if (review.operator === undefined) {
    return fail('REVIEW_OPERATOR_MISSING', 'The review loop has no "review.operator". Set "review.operator" in the daemon config to the name the loop acts for (it is recorded as "tiny-sdd-ui review loop, delegated by <operator>"), or give this project a "review" override in projects.json, or set it on the Settings page. A saved value applies to the next pass of the loop; no restart is needed.');
  }
  return reviewer.ok ? ok({ operator: review.operator, reviewer: reviewer.value }) : reviewer;
}
