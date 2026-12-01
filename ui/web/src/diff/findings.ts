import type { ReviewFinding, ReviewLoopView } from '../../../src/api/review-contract.js';
import type { DiffAnnotation } from './annotations.js';

const MAX_TEXT = 700;

function clip(text: string): string {
  return text.length <= MAX_TEXT ? text : `${text.slice(0, MAX_TEXT)}\u2026`;
}

function textOf(finding: ReviewFinding): string {
  return clip(`${finding.id} ${finding.title}. ${finding.wrong} Expected: ${finding.expected}`);
}

/** The findings of the newest finished review round of one run, as notes labelled with their class. */
export function findingAnnotations(loop: ReviewLoopView | null, runId: string): DiffAnnotation[] {
  const rounds = (loop?.rounds ?? []).filter((round) => round.runId === runId && round.state === 'done');
  const round = rounds.at(-1);
  if (round === undefined) {
    return [];
  }
  return round.findings.map((finding) => ({ file: finding.file, line: finding.line, label: finding.class, text: textOf(finding) }));
}
