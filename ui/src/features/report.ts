import { blockingFindings, countBySeverity, SEVERITIES, type ParsedReview, type Severity } from '../review/findings.js';
import { describeFinding, writeReportFile } from '../review/report.js';
import { fail, ok, type Result } from '../result.js';
import type { DocName } from '../tinysdd/change-types.js';

const MAX_PROSE = 20_000;
const FEATURE_ID = /^[a-z0-9][a-z0-9_-]*$/u;
/** Under the review reports, in a folder of its own so a task of the same name cannot collide. */
const REPORT_FOLDER = ['docs', 'reviews', 'features'] as const;

/** `docs/reviews/features/<change>/<doc>-round-<n>.md`. */
export function docReportPath(featureId: string, doc: DocName, round: number): Result<string> {
  if (!FEATURE_ID.test(featureId) || featureId.includes('..')) {
    return fail('FEATURE_INVALID_ID', `The change id "${featureId}" cannot be used as a folder name under docs/reviews/features.`);
  }
  return ok([...REPORT_FOLDER, featureId, `${doc}-round-${String(round)}.md`].join('/'));
}

export interface DocReportInput {
  readonly featureId: string;
  readonly doc: DocName;
  readonly round: number;
  readonly reviewer: string;
  readonly writer: string;
  readonly threshold: Severity;
  readonly reviewedAt: string;
  readonly digest: string | null;
  readonly parsed: ParsedReview;
}

export function renderDocReport(input: DocReportInput): string {
  const { parsed, threshold } = input;
  const fix = blockingFindings(parsed.findings, threshold);
  const fixIds = new Set(fix.map((finding) => finding.id));
  const rest = parsed.findings.filter((finding) => !fixIds.has(finding.id));
  const counts = countBySeverity(parsed.findings);
  const countLine = SEVERITIES.map((severity) => `${severity} ${String(counts[severity])}`).join(', ');
  const prose = parsed.prose.slice(0, MAX_PROSE);
  const section = (title: string, intro: string, items: typeof fix): string[] => (items.length === 0 ? [] : [`## ${title}`, intro, '', ...items.flatMap((finding, index) => describeFinding(finding, index + 1))]);
  return [
    `# Review of the ${input.doc} of change ${input.featureId}, round ${String(input.round)}`,
    '',
    `Writer: ${input.writer}`,
    `Reviewer: ${input.reviewer}`,
    `Reviewed at: ${input.reviewedAt}`,
    `Document digest reviewed: ${input.digest ?? 'unknown'}`,
    `Threshold: ${threshold} (findings of class P0 to ${threshold} go back to the writer)`,
    `Findings: ${parsed.findings.length === 0 ? 'none' : countLine}`,
    '',
    parsed.summary,
    '',
    ...section('Findings that go back to the writer', 'Each of these is one obligation.', fix),
    ...section('Reported, not required', 'These are reported for the operator, who can send one to the writer or leave it.', rest),
    ...(prose === '' ? [] : ['## Reviewer notes', '', prose, '']),
  ].join('\n');
}

/** Writes the round's report; the daemon's only other writes in a project are the document's own folder. */
export function writeDocReport(projectPath: string, at: { readonly featureId: string; readonly doc: DocName; readonly round: number }, content: string): Result<string> {
  const relative = docReportPath(at.featureId, at.doc, at.round);
  if (!relative.ok) {
    return relative;
  }
  return writeReportFile(projectPath, { folder: [...REPORT_FOLDER, at.featureId], name: `${at.doc}-round-${String(at.round)}.md`, replace: true }, content);
}
