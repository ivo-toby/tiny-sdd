import { plural } from './format.js';
import type { DocumentUsageView, RoundUseView, UseFigures } from '../../src/api/feature-contract.js';

const CENT = 0.01;
const CENT_DIGITS = 2;

function count(value: number): string {
  return value.toLocaleString('en-US');
}

/** The model's own estimate, in dollars, as `about $0.41`; under a cent it says so instead of showing 0.00. */
export function formatCost(costUsd: number): string {
  return costUsd < CENT ? 'under $0.01' : `about $${costUsd.toFixed(CENT_DIGITS)}`;
}

function numbers(figures: UseFigures, word: string): string {
  let cached = '';
  if (figures.cacheRead > 0) {
    cached = `, ${count(figures.cacheRead)} read from cache`;
  } else if (!figures.cacheObserved) {
    cached = ', cache use not reported';
  }
  const cost = figures.costUsd === null ? '' : `, ${formatCost(figures.costUsd)}`;
  return `${count(figures.input)} ${word}in, ${count(figures.output)} out${cached}${cost}`;
}

/**
 * What turns used, in plain words: `84,120 tokens in, 6,310 out, about $0.41`. A turn whose model reported nothing is said so, never
 * shown as zero; the cost is left out when no model reported one.
 */
export function useText(figures: UseFigures, withWord = true): string {
  if (figures.known === 0) {
    return 'the model reported no use';
  }
  const missing = figures.unknown === 0 ? '' : ` (${plural(figures.unknown, 'more turn')} reported nothing)`;
  return `${numbers(figures, withWord ? 'tokens ' : '')}${missing}`;
}

/** One line for a check round: `Writer: 84,120 tokens in, 6,310 out, about $0.41 · Reviewer: 12,400 in, 900 out`; null when nothing is recorded. */
export function roundUseLine(use: RoundUseView): string | null {
  const parts: string[] = [];
  if (use.writer !== null) {
    parts.push(`Writer: ${useText(use.writer)}`);
  }
  if (use.reviewer !== null) {
    parts.push(`Reviewer: ${useText(use.reviewer, parts.length === 0)}`);
  }
  return parts.length === 0 ? null : parts.join(' · ');
}

/** The short line of a feature, for a phone: `Model use so far: 214,300 in, 18,200 out, about $1.24`. */
export function featureUseLine(figures: UseFigures | null): string | null {
  return figures === null ? null : `Model use so far: ${useText(figures, false)}`;
}

function turns(unlisted: number): string {
  return unlisted === 1 ? '1 turn is' : `${String(unlisted)} turns are`;
}

/** The lines at the top of the technical details of a document: what its whole step used, and what no round shows. */
export function stepUseLines(usage: DocumentUsageView): string[] {
  const lines: string[] = [];
  if (usage.total !== null) {
    lines.push(`This step used ${useText(usage.total)}.`);
  }
  if (usage.interview !== null) {
    lines.push(`Interview before the brief: ${useText(usage.interview)}.`);
  }
  if (usage.comments !== null) {
    lines.push(`Answers to your comments: ${useText(usage.comments)}.`);
  }
  if (usage.unlisted > 0) {
    lines.push(`${turns(usage.unlisted)} not in the project's usage list: the TinySDD command that records it refused it, or the daemon stopped while it wrote.`);
  }
  return lines;
}
