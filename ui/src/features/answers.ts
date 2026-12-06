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
export function parseProposalAnswer(answer: string): Result<ParsedProposal> {
  const block = splitBlock(answer);
  if (block === undefined) {
    return invalid('it does not end with the fenced json block it was asked for');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(block.json);
  } catch {
    return invalid('the final JSON block is not valid JSON');
  }
  if (!isRecord(raw)) {
    return invalid('the final JSON block is not an object');
  }
  const extra = Object.keys(raw).find((key) => !KEYS.includes(key));
  if (extra !== undefined) {
    return invalid(`the block has the unknown field "${extra}"`);
  }
  const explanation = textField(raw, 'explanation', MAX_EXPLANATION);
  if (raw['tinysddProposal'] !== PROPOSAL_VERSION || explanation === undefined || explanation.trim() === '') {
    return invalid(`the block needs "tinysddProposal": ${String(PROPOSAL_VERSION)} and a non-empty "explanation"`);
  }
  const [file, old, next] = [raw['file'], raw['old'], raw['new']];
  if (file === null && old === null && next === null) {
    return ok({ explanation, replacement: null, prose: block.prose });
  }
  const cleanFile = textField(raw, 'file', MAX_FILE);
  const cleanOld = textField(raw, 'old', MAX_TEXT);
  const cleanNew = textField(raw, 'new', MAX_TEXT);
  if (cleanFile === undefined || cleanFile === '' || cleanOld === undefined || cleanOld === '' || cleanNew === undefined) {
    return invalid('"file", "old" and "new" must be strings (a replacement, "old" not empty) or all null (no change)');
  }
  return ok({ explanation, replacement: { file: cleanFile, old: cleanOld, new: cleanNew }, prose: block.prose });
}
