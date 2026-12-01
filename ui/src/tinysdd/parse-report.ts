import type { TinysddResult } from './errors.js';
import { checkSchemaVersion, createReader, finish, type Json, type Reader } from './reader.js';
import type { FeatureReport, PhaseEntry, PhaseStatus, UsageMetrics, UsageTotals, UsageValue } from './types.js';

const REPORT_PATH = 'data.report';
const METRIC_KEYS = ['input', 'output', 'reasoning', 'cacheRead', 'cacheWrite', 'totalTokens'] as const;

function usageValue(reader: Reader, source: Json, path: string, key: string): UsageValue {
  const value = source[key];
  if (value === 'UNKNOWN') {
    return 'UNKNOWN';
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  reader.problems.push(`${path}.${key} must be a number or "UNKNOWN"`);
  return 'UNKNOWN';
}

function subtotals(reader: Reader, source: Json, path: string): Record<string, number | null> {
  const known = reader.object(source['knownSubtotals'], `${path}.knownSubtotals`);
  const result: Record<string, number | null> = {};
  for (const [key, value] of Object.entries(known)) {
    if (value === null || (typeof value === 'number' && Number.isFinite(value))) {
      result[key] = value;
    } else {
      reader.problems.push(`${path}.knownSubtotals.${key} must be a number or null`);
    }
  }
  return result;
}

function metricsOf(reader: Reader, value: unknown, path: string): UsageMetrics {
  const source = reader.object(value, path);
  const [input, output, reasoning, cacheRead, cacheWrite, totalTokens] = METRIC_KEYS.map((key) => usageValue(reader, source, path, key));
  return {
    input: input ?? 'UNKNOWN',
    output: output ?? 'UNKNOWN',
    reasoning: reasoning ?? 'UNKNOWN',
    cacheRead: cacheRead ?? 'UNKNOWN',
    cacheWrite: cacheWrite ?? 'UNKNOWN',
    totalTokens: totalTokens ?? 'UNKNOWN',
    knownSubtotals: subtotals(reader, source, path),
    missing: reader.strList(source, path, 'missing'),
    raw: source,
  };
}

function totalsOf(reader: Reader, report: Json): UsageTotals {
  const frontier = reader.object(report['frontier'], 'data.report.frontier');
  const local = reader.object(report['local'], 'data.report.local');
  return {
    frontier: metricsOf(reader, frontier['totals'], 'data.report.frontier.totals'),
    local: metricsOf(reader, local['totals'], 'data.report.local.totals'),
  };
}

/**
 * `usage report` and `feature report` print the same envelope: the feature's
 * acceptance state at the top and a `usage-report` with its own
 * `schemaVersion` under `data.report`. That inner version is the one checked.
 */
export function parseFeatureReport(data: unknown): TinysddResult<FeatureReport> {
  const reader = createReader();
  const source = reader.object(data, 'data');
  const report = reader.object(source['report'], REPORT_PATH);
  const version = checkSchemaVersion(report, 'schemaVersion', REPORT_PATH);
  if (!version.ok) {
    return version;
  }
  return finish(reader, {
    feature: reader.str(source, 'data', 'feature'),
    accepted: reader.bool(source, 'data', 'accepted'),
    stale: reader.bool(source, 'data', 'stale'),
    eligible: reader.bool(source, 'data', 'eligible'),
    generatedAt: reader.str(report, REPORT_PATH, 'generatedAt'),
    totals: totalsOf(reader, report),
    raw: source,
  });
}

function phaseEntryOf(reader: Reader, value: unknown, path: string): PhaseEntry {
  const source = reader.object(value, path);
  return {
    configured: reader.bool(source, path, 'configured'),
    status: reader.str(source, path, 'status'),
    staleReasons: reader.optStrList(source, path, 'staleReasons') ?? [],
    raw: source,
  };
}

/** `phase status` versions itself with `phaseSchemaVersion`, not `schemaVersion`. */
export function parsePhaseStatus(data: unknown): TinysddResult<PhaseStatus> {
  const reader = createReader();
  const source = reader.object(data, 'data');
  const version = checkSchemaVersion(source, 'phaseSchemaVersion', 'data');
  if (!version.ok) {
    return version;
  }
  const phases: Record<string, PhaseEntry> = {};
  for (const [name, value] of Object.entries(reader.object(source['phases'], 'data.phases'))) {
    phases[name] = phaseEntryOf(reader, value, `data.phases.${name}`);
  }
  return finish(reader, { feature: reader.str(source, 'data', 'feature'), phases, raw: source });
}

