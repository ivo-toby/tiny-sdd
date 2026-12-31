import { fail, isRecord, ok, type Result } from '../result.js';
import type { ProfileCreateRequest } from './settings-contract.js';
import { boundedText, objectOf } from './action-body.js';

const KEYS = ['route', 'id', 'contextWindow', 'parallel', 'maxTokens', 'timeoutMs', 'thinking', 'reasoning', 'thinkingFormat', 'supportsDeveloperRole', 'thinkingTokenBudgetField', 'thinkingBudgets'] as const;
const BUDGET_KEYS = ['minimal', 'low', 'medium', 'high'] as const;
const THINKING = ['off', 'minimal', 'low', 'medium', 'high'] as const;
const PROFILE_ID = /^[a-z0-9][a-z0-9._-]*$/u;
const MAX_TEXT = 200;
interface Budgets {
  minimal?: number;
  low?: number;
  medium?: number;
  high?: number;
}

function invalid(what: string): Result<never> {
  return fail('INVALID_BODY', what);
}

function textOf(value: unknown, name: string): Result<string | undefined> {
  if (value === undefined) {
    return ok(undefined);
  }
  const text = boundedText(value, MAX_TEXT);
  return text === undefined || /\s/u.test(text) || text.startsWith('-') ? invalid(`"${name}" must be one word without a leading "-".`) : ok(text);
}

function positiveOf(value: unknown, name: string): Result<number | undefined> {
  if (value === undefined) {
    return ok(undefined);
  }
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? ok(value) : invalid(`"${name}" must be a whole number of at least 1.`);
}

function boolOf(value: unknown, name: string): Result<boolean | undefined> {
  if (value === undefined) {
    return ok(undefined);
  }
  return typeof value === 'boolean' ? ok(value) : invalid(`"${name}" must be true or false.`);
}

function budgetsOf(value: unknown): Result<Budgets | undefined> {
  if (value === undefined) {
    return ok(undefined);
  }
  if (!isRecord(value)) {
    return invalid('"thinkingBudgets" must be an object.');
  }
  const unknown = Object.keys(value).find((key) => !BUDGET_KEYS.some((allowed) => allowed === key));
  if (unknown !== undefined) {
    return invalid(`Unknown thinking budget "${unknown}".`);
  }
  const budgets: Budgets = {};
  for (const key of BUDGET_KEYS) {
    const number = positiveOf(value[key], `thinkingBudgets.${key}`);
    if (!number.ok) {
      return number;
    }
    if (number.value !== undefined) {
      budgets[key] = number.value;
    }
  }
  return ok(budgets);
}

type Mutable = { -readonly [K in keyof ProfileCreateRequest]?: ProfileCreateRequest[K] };
type MutableCore = Mutable & { route: string };

function apply<T>(part: Result<T | undefined>, set: (value: T) => void): Result<true> {
  if (!part.ok) {
    return part;
  }
  if (part.value !== undefined) {
    set(part.value);
  }
  return ok(true);
}

function failed(parts: readonly Result<unknown>[]): Result<never> | undefined {
  return parts.find((part): part is Result<never> => !part.ok);
}

function coreOf(value: Readonly<Record<string, unknown>>): Result<MutableCore> {
  const route = textOf(value['route'], 'route');
  if (!route.ok) {
    return route;
  }
  if (route.value === undefined) {
    return invalid('Send "route": the model id this profile is for.');
  }
  const out: MutableCore = { route: route.value };
  const parts = [
    apply(textOf(value['id'], 'id'), (id) => { out.id = id; }),
    apply(textOf(value['thinking'], 'thinking'), (thinking) => { out.thinking = thinking; }),
    apply(boolOf(value['reasoning'], 'reasoning'), (reasoning) => { out.reasoning = reasoning; }),
    apply(positiveOf(value['contextWindow'], 'contextWindow'), (contextWindow) => { out.contextWindow = contextWindow; }),
    apply(positiveOf(value['parallel'], 'parallel'), (parallel) => { out.parallel = parallel; }),
    apply(positiveOf(value['maxTokens'], 'maxTokens'), (maxTokens) => { out.maxTokens = maxTokens; }),
    apply(positiveOf(value['timeoutMs'], 'timeoutMs'), (timeoutMs) => { out.timeoutMs = timeoutMs; }),
  ];
  const bad = failed(parts);
  if (bad !== undefined) {
    return bad;
  }
  if (out.id !== undefined && !PROFILE_ID.test(out.id)) {
    return invalid('"id" uses lowercase letters, digits, dot, dash and underscore only.');
  }
  if (out.thinking !== undefined && !THINKING.some((level) => level === out.thinking)) {
    return invalid(`"thinking" must be one of ${THINKING.join(', ')}.`);
  }
  return ok(out);
}

function compatOf(value: Readonly<Record<string, unknown>>): Result<Partial<ProfileCreateRequest>> {
  const out: Mutable = {};
  const parts = [
    apply(textOf(value['thinkingFormat'], 'thinkingFormat'), (thinkingFormat) => { out.thinkingFormat = thinkingFormat; }),
    apply(boolOf(value['supportsDeveloperRole'], 'supportsDeveloperRole'), (supportsDeveloperRole) => { out.supportsDeveloperRole = supportsDeveloperRole; }),
    apply(textOf(value['thinkingTokenBudgetField'], 'thinkingTokenBudgetField'), (thinkingTokenBudgetField) => { out.thinkingTokenBudgetField = thinkingTokenBudgetField; }),
    apply(budgetsOf(value['thinkingBudgets']), (thinkingBudgets) => { out.thinkingBudgets = thinkingBudgets; }),
  ];
  const bad = failed(parts);
  return bad ?? ok(out);
}

/** `POST .../profiles`: a new local profile. The CLI validates the full profile again. */
export function parseProfileCreate(raw: unknown): Result<ProfileCreateRequest> {
  const body = objectOf(raw, KEYS);
  if (!body.ok) {
    return body;
  }
  const core = coreOf(body.value);
  if (!core.ok) {
    return core;
  }
  const compat = compatOf(body.value);
  if (!compat.ok) {
    return compat;
  }
  return ok({ ...core.value, ...compat.value });
}
