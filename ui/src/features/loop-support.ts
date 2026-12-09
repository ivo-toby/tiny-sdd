import { cliReason } from '../review/ports.js';
import type { Failure, Result } from '../result.js';
import { ok } from '../result.js';
import type { ChangeDocument, ChangeStatus } from '../tinysdd/change-types.js';
import { designStubs, writeIfMissing } from './docs.js';
import type { Fingerprint } from './guard.js';
import { blockingOf, judgedRound, lastRound, smallOpenOf, validatorFinding } from './model.js';
import type { FindingLine } from './prompts.js';
import type { Ctx } from './step-kit.js';
import type { QueuedFinding, StoredDocLoop, StoredRound, StoredValidation } from './store.js';

/** Read, search, write and edit; no shell, so the writer cannot approve, register or accept anything. */
export const WRITER_TOOLS = 'read,grep,find,ls,write,edit';

/** How many outside paths a refusal names before it counts the rest. */
const SHOWN_PATHS = 20;

/** What the writer may touch: the change's own folder, and the round reports the daemon writes. */
export function allowedFolders(featureId: string): string[] {
  return [`changes/${featureId}/`, 'docs/reviews/features/'];
}

export function reasonOf(error: Failure): { readonly code: string; readonly message: string } {
  return cliReason(error);
}

export function statusOf(ctx: Ctx): Promise<Result<ChangeStatus>> {
  return ctx.host.deps.client.changeStatus(ctx.project.ref.path, ctx.featureId);
}

/** The files of the document whose bytes differ between two readings, including added and removed ones. */
export function changedFiles(before: ChangeDocument | undefined, after: ChangeDocument): string[] {
  const left = new Map((before?.files ?? []).map((file) => [file.path, file.sha256]));
  const right = new Map(after.files.map((file) => [file.path, file.sha256]));
  return [...new Set([...left.keys(), ...right.keys()])].filter((path) => left.get(path) !== right.get(path)).sort();
}

/** The earlier documents of the change: what the writer and the reviewer may read for context. */
export function contextFiles(status: ChangeStatus, doc: Ctx['doc']): string[] {
  const names = { brief: [], design: ['brief'], slices: ['brief', 'design'] } as const;
  return names[doc].flatMap((name) => status.documents[name].files.map((file) => file.path));
}

/** A reading of the document after a writer turn: whether the CLI's own validator accepts it. */
export function validationOf(doc: ChangeDocument, expected: readonly string[]): StoredValidation {
  if (doc.state === 'missing' || doc.files.length === 0) {
    return { ok: false, code: 'CHANGE_DOC_MISSING', message: `The writer produced no file of the document. Expected: ${expected.join(', ')}.` };
  }
  const { approvable } = doc;
  if (approvable !== null && !approvable.ok && approvable.code !== 'CHANGE_PREVIOUS_NOT_APPROVED') {
    return { ok: false, code: approvable.code, message: approvable.message };
  }
  return { ok: true, code: null, message: null };
}

export function fingerprintRecord(print: Fingerprint): Record<string, string> {
  return Object.fromEntries(print);
}

export function recordFingerprint(stored: Readonly<Record<string, string>>): Fingerprint {
  return new Map(Object.entries(stored));
}

/** The findings a writer turn must address: the newest judged earlier round's, and what the operator sent. */
export function writerFindings(loop: StoredDocLoop): { readonly lines: FindingLine[]; readonly sent: QueuedFinding[] } {
  const current = lastRound(loop);
  const judged = judgedRound({ ...loop, rounds: loop.rounds.filter((round) => round.n < current.n) });
  const blocking = judged === undefined ? [] : blockingOf(judged, loop.threshold);
  const validatorId = judged === undefined ? undefined : validatorFinding(judged)?.id;
  const lines: FindingLine[] = blocking.map((finding) => ({ source: finding.id === validatorId ? 'validator' : 'reviewer', finding }));
  const sent: QueuedFinding[] = [];
  for (const queued of loop.queued) {
    const finding = loop.rounds.find((round) => round.n === queued.round)?.review.findings.find((item) => item.id === queued.id);
    if (finding !== undefined && !lines.some((line) => line.finding === finding)) {
      lines.push({ source: 'operator', finding });
      sent.push(queued);
    }
  }
  return { lines: [...lines, ...smallLines(loop, judged, lines)], sent };
}

/** The small remarks go along: they never ask for a round, but a round that runs fixes them too. */
function smallLines(loop: StoredDocLoop, judged: StoredRound | undefined, have: readonly FindingLine[]): FindingLine[] {
  const small = judged === undefined ? [] : smallOpenOf(judged, loop.threshold);
  return small.filter((finding) => !have.some((line) => line.finding === finding)).map((finding) => ({ source: 'reviewer', finding }));
}

/** A skipped design has no files of its own; the slices still need two of them, so the daemon writes them when they are missing. */
export function ensureStubs(ctx: Ctx, status: ChangeStatus): Result<void> {
  if (ctx.doc !== 'slices' || status.documents.design.state !== 'skipped') {
    return ok(undefined);
  }
  const { skip } = status.documents.design;
  const stubs = designStubs(skip?.by ?? 'the operator', skip?.reason ?? 'no reason given');
  const design = writeIfMissing(ctx.project.ref.path, ctx.featureId, 'design.md', stubs.design);
  if (!design.ok) {
    return design;
  }
  const checks = writeIfMissing(ctx.project.ref.path, ctx.featureId, 'feature-checks.json', stubs.checks);
  return checks.ok ? ok(undefined) : checks;
}

export function outsideFailure(featureId: string, paths: readonly string[]): { readonly code: string; readonly message: string; readonly paths: readonly string[] } {
  const shown = paths.slice(0, SHOWN_PATHS).join(', ');
  const more = paths.length > SHOWN_PATHS ? ` and ${String(paths.length - SHOWN_PATHS)} more` : '';
  return {
    code: 'FEATURE_OUTSIDE_WRITE',
    message: `The writer changed ${String(paths.length)} file(s) outside changes/${featureId}/: ${shown}${more}. The stage stopped; nothing was reverted and nothing was approved. Look at those files (git status shows them), undo what you do not want yourself, then ask for another round. If you changed one of them yourself during the turn, it is listed too.`,
    paths,
  };
}
