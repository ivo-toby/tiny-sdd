import { fail, isRecord, ok, type Result } from '../result.js';
import { splitBlock } from '../review/findings.js';
import { hasControlCharacter } from '../review/text.js';

export const PROPOSAL_VERSION = 1;
const MAX_EXPLANATION = 4000;
const MAX_TEXT = 20_000;
const MAX_FILE = 500;
const KEYS = ['tinysddProposal', 'explanation', 'file', 'old', 'new'];

/** What the writer answers to a comment: an explanation, and optionally the replacement of the quoted text. */
export interface ParsedProposal {
  readonly explanation: string;
  /** Null when the writer only answers and proposes no change. */
  readonly replacement: { readonly file: string; readonly old: string; readonly new: string } | null;
  /** What the writer wrote before the block. */
  readonly prose: string;
}

function invalid(reason: string): Result<never> {
  return fail('FEATURE_PROPOSAL_INVALID', `The writer's answer cannot be used as a proposal: ${reason}`);
}

function textField(raw: Record<string, unknown>, key: string, max: number): string | undefined {
  const value = raw[key];
  return typeof value === 'string' && value.length <= max && !hasControlCharacter(value, true) ? value : undefined;
}

/**
 * The answer must end with one fenced `json` block `{ tinysddProposal: 1, explanation, file, old, new }`. `file`, `old` and `new` are
 * all strings (a replacement) or all null (an answer without a change). `old` must not be empty. Anything else is an invalid
 * answer; the daemon never guesses a change from prose.
 */
function parseBlock(json: string): Result<Record<string, unknown>> {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return invalid('the final JSON block is not valid JSON');
  }
  if (!isRecord(raw)) {
    return invalid('the final JSON block is not an object');
  }
  const extra = Object.keys(raw).find((key) => !KEYS.includes(key));
  return extra === undefined ? ok(raw) : invalid(`the block has the unknown field "${extra}"`);
}

function replacementOf(raw: Record<string, unknown>): Result<ParsedProposal['replacement']> {
  if (raw['file'] === null && raw['old'] === null && raw['new'] === null) {
    return ok(null);
  }
  const file = textField(raw, 'file', MAX_FILE);
  const old = textField(raw, 'old', MAX_TEXT);
  const next = textField(raw, 'new', MAX_TEXT);
  if (file === undefined || file === '' || old === undefined || old === '' || next === undefined) {
    return invalid('"file", "old" and "new" must be strings (a replacement, "old" not empty) or all null (no change)');
  }
  return ok({ file, old, new: next });
}

export function parseProposalAnswer(answer: string): Result<ParsedProposal> {
  const block = splitBlock(answer);
  if (block === undefined) {
    return invalid('it does not end with the fenced json block it was asked for');
  }
  const raw = parseBlock(block.json);
  if (!raw.ok) {
    return raw;
  }
  const explanation = textField(raw.value, 'explanation', MAX_EXPLANATION);
  if (raw.value['tinysddProposal'] !== PROPOSAL_VERSION || explanation === undefined || explanation.trim() === '') {
    return invalid(`the block needs "tinysddProposal": ${String(PROPOSAL_VERSION)} and a non-empty "explanation"`);
  }
  const replacement = replacementOf(raw.value);
  return replacement.ok ? ok({ explanation, replacement: replacement.value, prose: block.prose }) : replacement;
}
