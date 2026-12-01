import type { Finding, Severity } from './findings.js';
import { runFolder, type RunMaterial } from './run-material.js';

/** What an earlier round of the same task reported, so the reviewer can check it was fixed. */
export interface PreviousRound {
  readonly round: number;
  readonly reportPath: string;
  readonly findings: readonly Finding[];
}

export interface ReviewMessageInput {
  readonly taskId: string;
  readonly round: number;
  readonly maxRounds: number;
  readonly threshold: Severity;
  readonly material: RunMaterial;
  readonly previous: readonly PreviousRound[];
}

function list(title: string, items: readonly string[]): string[] {
  return [`${title}:`, ...(items.length === 0 ? ['- none'] : items.map((item) => `- ${item}`)), ''];
}

function findingLine(finding: Finding): string {
  const line = finding.line === null ? '' : `:${String(finding.line)}`;
  const where = finding.file === null ? '' : ` ${finding.file}${line}`;
  return `[${finding.severity}]${where} ${finding.title}: expected ${finding.expected}`;
}

function checkLines(material: RunMaterial): string[] {
  if (material.observedChecks.length === 0) {
    return ['The worker ran no declared checks, or none were recorded.', ''];
  }
  const lines = material.observedChecks.map((check) => `- ${check.checkId ?? '(all)'}: ${check.outcome}${check.exitCode === null ? '' : `, exit code ${String(check.exitCode)}`}`);
  return ['Worker-observed check results (the worker ran these itself; they are feedback, not proof):', ...lines, ''];
}

function previousLines(previous: readonly PreviousRound[]): string[] {
  if (previous.length === 0) {
    return [];
  }
  return [
    'Findings of earlier rounds. Check each one against the code now: fixed, or still there.',
    ...previous.flatMap((round) => [`Round ${String(round.round)} (report: ${round.reportPath}):`, ...(round.findings.length === 0 ? ['- no findings'] : round.findings.map((finding) => `- ${findingLine(finding)}`))]),
    '',
  ];
}

function patchLines(material: RunMaterial): string[] {
  if (material.patch === null) {
    return ['The run kept no readable patch. Read the changed files in the candidate folder.', ''];
  }
  const cut = material.patch.truncated ? ['(The diff was cut here because it is long. Read the changed files in the candidate folder for the rest.)'] : [];
  return ['The diff of this run (for a revision it is the change against the earlier candidate, so judge the files, not only the diff):', '<diff>', material.patch.text, '</diff>', ...cut, ''];
}

function briefLines(material: RunMaterial): string[] {
  const { brief } = material;
  if (brief === null) {
    return ['The task brief could not be read from the run. Read it in the project (the task names it).', ''];
  }
  return [`Task brief (${brief.path}):`, '<brief>', brief.text, '</brief>', ...(brief.truncated ? ['(The brief was cut here because it is long.)'] : []), ''];
}

/** The task message of one review. All the quoted text is untrusted data. */
export function buildReviewMessage(input: ReviewMessageInput): string {
  const { material } = input;
  const folder = runFolder(material.runId);
  return [
    `Review one run of task "${input.taskId}".`,
    `Round: ${String(input.round)} of at most ${String(input.maxRounds)}.`,
    `Findings of class ${input.threshold} or better (P0 to ${input.threshold}) go back to the worker for another run; the others are only reported.`,
    `Run: ${material.runId}${material.baseRunId === null ? '' : ` (builds on ${material.baseRunId})`}, outcome ${material.outcome ?? 'unknown'}.`,
    `The candidate (a copy of the project with the run's changes): ${folder}/workspace-after/`,
    `The retained diff: ${folder}/patch.diff`,
    '',
    ...briefLines(material),
    ...list('Allowed paths (the files the task is expected to change)', material.allowed),
    ...list('Protected paths (must stay unchanged)', material.protectedPaths),
    `Context manifest: ${material.contextPath ?? 'none'}. Read it and the files it cites; they are part of the contract.`,
    `Checks manifest: ${material.checksPath ?? 'none'}.`,
    '',
    ...list('Files the run changed', material.changed.map((change) => `${change.change} ${change.path}`)),
    ...list('Scope violations recorded for the run', material.scopeViolations),
    ...checkLines(material),
    ...previousLines(input.previous),
    ...patchLines(material),
    'Now review the change as your instructions say. End with the fenced json block.',
  ].join('\n');
}
