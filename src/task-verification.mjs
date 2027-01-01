// Independent verification of a worker run's candidate (#250). The records live
// next to the run they describe and are produced by the CLI through the host
// check runner: they are acceptance evidence, unlike the worker-observed
// results in result.json (`acceptanceEvidence: false`).
import { assertExactKeys, assertPlainObject, tinyError } from './fs-utils.mjs';

export const TASK_VERIFICATION_SCHEMA_VERSION = 1;
export const TASK_VERIFICATION_SOURCE = 'tinysdd task verify';
export const VERIFY_TEST_ENV = 'TINYSDD_VERIFY_TEST';
export const VERIFICATION_DIRECTORY = 'verifications';
export const VERIFICATION_FILE = 'verification.json';
export const STATUS_TAIL_CHARS = 2000;

const DIGEST = /^[0-9a-f]{64}$/u;
const VERIFICATION_ID = /^verify-[0-9A-Za-z-]+$/u;
const CHECK_OUTCOMES = new Set(['passed', 'failed', 'timed_out', 'cancelled']);
const RECORD_KEYS = ['schemaVersion', 'verificationId', 'taskId', 'runId', 'source', 'producedBy', 'acceptanceEvidence', 'workerObserved', 'startedAt', 'finishedAt', 'status', 'binding', 'checks', 'runner'];

export function checkOutcome(result) {
  if (result.timedOut) return 'timed_out';
  if (result.signal) return 'cancelled';
  return result.exitCode === 0 ? 'passed' : 'failed';
}

function invalid(message) {
  throw tinyError('VERIFICATION_MALFORMED', message);
}

/** Parse a stored record; throws VERIFICATION_MALFORMED when it is not one this version wrote. */
export function parseVerificationRecord(value) {
  assertPlainObject(value, 'VERIFICATION_MALFORMED', 'verification record');
  assertExactKeys(value, RECORD_KEYS, 'VERIFICATION_MALFORMED', 'verification record');
  if (value.schemaVersion !== TASK_VERIFICATION_SCHEMA_VERSION) invalid('verification record has an unsupported schemaVersion');
  if (typeof value.verificationId !== 'string' || !VERIFICATION_ID.test(value.verificationId)) invalid('verification record has an invalid id');
  if (typeof value.taskId !== 'string' || typeof value.runId !== 'string') invalid('verification record lacks task or run');
  if (value.source !== TASK_VERIFICATION_SOURCE || value.producedBy !== 'cli' || value.acceptanceEvidence !== true || value.workerObserved !== false) invalid('verification record is not CLI acceptance evidence');
  if (!['passed', 'failed'].includes(value.status)) invalid('verification record has an invalid status');
  if (typeof value.startedAt !== 'string' || typeof value.finishedAt !== 'string') invalid('verification record lacks timestamps');
  const binding = assertPlainObject(value.binding, 'VERIFICATION_MALFORMED', 'verification binding');
  if (![binding.approvalDigest, binding.checks?.sha256, binding.candidate?.snapshotSha256, binding.candidate?.identitySha256].every((digest) => typeof digest === 'string' && DIGEST.test(digest))) invalid('verification binding digests are invalid');
  if (!Array.isArray(value.checks) || value.checks.length < 1) invalid('verification record has no checks');
  for (const check of value.checks) {
    if (!check || typeof check.id !== 'string' || !CHECK_OUTCOMES.has(check.outcome) || typeof check.durationMs !== 'number') invalid('verification check entry is invalid');
  }
  const allPassed = value.checks.every((check) => check.outcome === 'passed');
  if ((value.status === 'passed') !== allPassed) invalid('verification status does not match its checks');
  return value;
}

/**
 * Whether a stored verification still matches the approval and checks the task
 * has now. `now` holds the current digests; null means it could not be read.
 */
export function verificationStaleness(record, now) {
  const reasons = [];
  if (now.approvalDigest === null || now.approvalDigest !== record.binding.approvalDigest) reasons.push('approval');
  if (now.checksSha256 === null || now.checksSha256 !== record.binding.checks.sha256) reasons.push('checks');
  return reasons;
}

/** Whether the retained candidate still has the recorded snapshot; null means it could not be read. */
export function candidateStaleness(record, candidateSnapshotSha256) {
  return candidateSnapshotSha256 === record.binding.candidate.snapshotSha256 ? [] : ['candidate'];
}

/** The status shape: summary per check with a short output tail. */
export function publicVerification(record, staleReasons) {
  return {
    verificationId: record.verificationId,
    runId: record.runId,
    status: record.status,
    verifiedAt: record.finishedAt,
    current: staleReasons.length === 0,
    ...(staleReasons.length === 0 ? {} : { staleReasons }),
    checks: record.checks.map((check) => ({
      id: check.id,
      outcome: check.outcome,
      exitCode: check.exitCode ?? null,
      timedOut: check.timedOut === true,
      durationMs: check.durationMs,
      truncated: check.truncated === true,
      tail: typeof check.tail === 'string' ? check.tail.slice(-STATUS_TAIL_CHARS) : '',
    })),
  };
}
