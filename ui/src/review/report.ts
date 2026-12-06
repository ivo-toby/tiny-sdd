import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, realpathSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { join, sep } from 'node:path';
import { describeError, errnoCode, fail, ok, type Result } from '../result.js';
import { blockingFindings, countBySeverity, SEVERITIES, type Finding, type ParsedReview, type Severity } from './findings.js';

/** The one place the daemon writes in a project. */
export const REPORT_ROOT = ['docs', 'reviews'] as const;
const TASK_FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const MAX_TASK_ID = 100;
const MAX_PROSE = 20_000;
const REPORT_MODE = 0o644;
const FOLDER_MODE = 0o755;
const TEMP_BYTES = 6;

/** `docs/reviews/<task>/round-<n>.md`, or a refusal for a task id that cannot be a folder name. */
export function reportPath(taskId: string, round: number): Result<string> {
  if (!TASK_FOLDER.test(taskId) || taskId.length > MAX_TASK_ID || taskId.includes('..')) {
    return fail('REVIEW_REPORT_PATH', `The task id "${taskId}" cannot be used as a folder name under docs/reviews, so no review report can be written for it.`);
  }
  return ok([...REPORT_ROOT, taskId, `round-${String(round)}.md`].join('/'));
}

export function describeFinding(finding: Finding, number: number): string[] {
  const line = finding.line === null ? '' : `:${String(finding.line)}`;
  const where = finding.file === null ? 'the change as a whole' : `${finding.file}${line}`;
  return [`### ${String(number)}. [${finding.severity}] ${finding.title}`, `Where: ${where}`, '', `Wrong: ${finding.wrong}`, '', `Expected: ${finding.expected}`, '', `Why: ${finding.why}`, ''];
}

export interface ReportInput {
  readonly taskId: string;
  readonly round: number;
  readonly runId: string;
  readonly reviewer: string;
  readonly threshold: Severity;
  readonly reviewedAt: string;
  readonly parsed: ParsedReview;
}

function section(title: string, findings: readonly Finding[], intro: string): string[] {
  return findings.length === 0 ? [] : [`## ${title}`, intro, '', ...findings.flatMap((finding, index) => describeFinding(finding, index + 1))];
}

/** The report the CLI records as evidence and the worker reads as feedback: what to fix first, then what is only reported. */
export function renderReport(input: ReportInput): string {
  const { parsed, threshold } = input;
  const fix = blockingFindings(parsed.findings, threshold);
  const fixIds = new Set(fix.map((finding) => finding.id));
  const rest = parsed.findings.filter((finding) => !fixIds.has(finding.id));
  const counts = countBySeverity(parsed.findings);
  const countLine = SEVERITIES.map((severity) => `${severity} ${String(counts[severity])}`).join(', ');
  const prose = parsed.prose.slice(0, MAX_PROSE);
  return [
    `# Review of task ${input.taskId}, round ${String(input.round)}`,
    '',
    `Run: ${input.runId}`,
    `Reviewer: ${input.reviewer}`,
    `Reviewed at: ${input.reviewedAt}`,
    `Threshold: ${threshold} (findings of class P0 to ${threshold} must be fixed)`,
    `Findings: ${parsed.findings.length === 0 ? 'none' : countLine}`,
    '',
    parsed.summary,
    '',
    ...section('Findings to fix', fix, `Fix each of these. Each is one obligation; do not change anything else.`),
    ...section('Reported, not required', rest, 'These are reported for the operator. They do not need a change now.'),
    ...(prose === '' ? [] : ['## Reviewer notes', '', prose, '']),
  ].join('\n');
}

function failPath(message: string): Result<never> {
  return fail('REVIEW_REPORT_PATH', message);
}

function statOf(path: string): ReturnType<typeof lstatSync> | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

/** Walks the report folders from the real project root and makes the missing ones; a symbolic link anywhere on the way is refused. */
function ensureFolders(root: string, parts: readonly string[]): Result<string> {
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    let info = statOf(current);
    if (info === undefined) {
      mkdirSync(current, { mode: FOLDER_MODE });
      info = statOf(current);
    }
    if (info?.isSymbolicLink() === true) {
      return failPath(`${current} is a symbolic link. The review report is not written through links.`);
    }
    if (info?.isDirectory() !== true) {
      return failPath(`${current} exists and is not a folder.`);
    }
  }
  return ok(current);
}

function writeAtomic(folder: string, target: string, content: string): void {
  const temp = join(folder, `.report.${randomBytes(TEMP_BYTES).toString('hex')}.tmp`);
  const fd = openSync(temp, 'wx', REPORT_MODE);
  try {
    try {
      writeSync(fd, content);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, target);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // Already gone; the first error matters.
    }
    throw error;
  }
}

/**
 * Writes the report atomically into `docs/reviews/<task>/` of the project and returns its project-relative path. It refuses when a
 * folder on the way is a symbolic link or the real folder leaves the project, and it never replaces a file unless `replace` (the
 * round was not recorded yet, so the CLI has not seen it).
 */
export function writeReport(projectPath: string, at: { readonly taskId: string; readonly round: number; readonly replace: boolean }, content: string): Result<string> {
  const relative = reportPath(at.taskId, at.round);
  return relative.ok ? writeReportFile(projectPath, { folder: [...REPORT_ROOT, at.taskId], name: `round-${String(at.round)}.md`, replace: at.replace }, content) : relative;
}

/** The same write for any report folder under the project (the document loop writes `docs/reviews/features/<change>/`). */
export function writeReportFile(projectPath: string, at: { readonly folder: readonly string[]; readonly name: string; readonly replace: boolean }, content: string): Result<string> {
  const relative = [...at.folder, at.name].join('/');
  try {
    const root = realpathSync(projectPath);
    const folder = ensureFolders(root, at.folder);
    if (!folder.ok) {
      return folder;
    }
    const inside = realpathSync(folder.value);
    if (inside !== join(root, ...at.folder) || !inside.startsWith(root + sep)) {
      return failPath(`The report folder resolves to ${inside}, outside the project.`);
    }
    const target = join(folder.value, at.name);
    const existing = statOf(target);
    if (existing !== undefined && (!existing.isFile() || !at.replace)) {
      return failPath(existing.isFile() ? `${relative} already exists and is not replaced.` : `${relative} exists and is not a regular file.`);
    }
    writeAtomic(folder.value, target, content);
    return ok(relative);
  } catch (error) {
    return fail('REVIEW_IO', `Cannot write ${relative}: ${describeError(error)}`);
  }
}
