import { randomBytes } from 'node:crypto';
import type { TurnUsage } from '../conversations/harness.js';
import { cliReason } from '../review/ports.js';
import type { DocName } from '../tinysdd/change-types.js';
import type { UsagePhase } from '../tinysdd/usage-client.js';
import type { FeatureClient } from './ports.js';
import type { StoredFeature } from './store.js';

/** Who used the model: the interviewer, the writer of a document, its reviewer, or the writer answering a comment. */
export type UsageStep = 'interviewer' | 'writer' | 'reviewer' | 'comment';

/** Where the use is in the project's ledger (`tinysdd usage record`). `recording` is a write that a restart cut off: it may or may not have landed. */
export type LedgerState = 'pending' | 'recording' | 'recorded' | 'failed' | 'skipped';

export interface StoredTokens {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  /** Absent in records written before cache reporting was tracked: unknown, not a measured zero. */
  readonly cacheObserved?: boolean;
  readonly reasoning: number | null;
}

/** What one model turn used. `tokens` is null when the model reported nothing: unknown, never zero. */
export interface StoredUsage {
  /** Names the turn; a turn is stored and ledgered once per id. */
  readonly id: string;
  readonly at: string;
  readonly step: UsageStep;
  readonly doc: DocName;
  /** The round of the document loop, or null for an interview turn or a comment answer. */
  readonly round: number | null;
  readonly phase: UsagePhase;
  readonly model: string;
  readonly outcome: 'done' | 'failed' | 'stopped';
  readonly tokens: StoredTokens | null;
  /** The model's own estimate in US dollars; the ledger has no field for it. */
  readonly costUsd: number | null;
  readonly ledger: LedgerState;
  readonly ledgerNote: string | null;
}

const ID_BYTES = 4;

/** A turn's id: what it was, and a random part, because a turn that is tried again (a retry, a restart) is another use of the model. */
export function usageId(...parts: readonly (string | number)[]): string {
  return [...parts.map(String), randomBytes(ID_BYTES).toString('hex')].join(':');
}

const DOC_PHASE: Readonly<Record<DocName, UsagePhase>> = { brief: 'specify', design: 'plan', slices: 'slice' };

/** The ledger phase of a turn: a review is `review`; everything else takes the phase of its document (the interview belongs to the brief). */
export function phaseOf(step: UsageStep, doc: DocName): UsagePhase {
  return step === 'reviewer' ? 'review' : DOC_PHASE[doc];
}

export interface TurnFacts {
  readonly id: string;
  readonly step: UsageStep;
  readonly doc: DocName;
  readonly round: number | null;
  readonly model: string;
  readonly at: string;
  readonly outcome: StoredUsage['outcome'];
  readonly usage: TurnUsage | null;
}

/** The record of a finished turn, or undefined when there is nothing to say: a turn that failed before the model reported anything. */
export function usageEntry(facts: TurnFacts): StoredUsage | undefined {
  const { usage } = facts;
  if (usage === null && facts.outcome !== 'done') {
    return undefined;
  }
  const tokens = usage === null ? null : { input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite, cacheObserved: usage.cacheObserved, reasoning: usage.reasoning };
  return { id: facts.id, at: facts.at, step: facts.step, doc: facts.doc, round: facts.round, phase: phaseOf(facts.step, facts.doc), model: facts.model, outcome: facts.outcome, tokens, costUsd: usage?.costUsd ?? null, ledger: tokens === null ? 'skipped' : 'pending', ledgerNote: null };
}

/** The turn is added once: a second entry with the same id changes nothing. */
export function withUsage(feature: StoredFeature, entries: readonly StoredUsage[]): StoredFeature {
  const known = new Set((feature.usage ?? []).map((entry) => entry.id));
  const added = entries.filter((entry) => !known.has(entry.id));
  return added.length === 0 ? feature : { ...feature, usage: [...(feature.usage ?? []), ...added] };
}

export interface UsageTotal {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  /** True only when every turn in the sum reported cache activity; false means at least one backend left its cache unreported. */
  readonly cacheObserved: boolean;
  /** Cost of the turns whose model reported one; null when none did. */
  readonly costUsd: number | null;
  /** Turns that reported tokens, and turns that did not. */
  readonly known: number;
  readonly unknown: number;
}

export function totalOf(entries: readonly StoredUsage[]): UsageTotal {
  let total: UsageTotal = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheObserved: true, costUsd: null, known: 0, unknown: 0 };
  for (const entry of entries) {
    const { tokens } = entry;
    if (tokens === null) {
      total = { ...total, unknown: total.unknown + 1 };
      continue;
    }
    total = { input: total.input + tokens.input, output: total.output + tokens.output, cacheRead: total.cacheRead + tokens.cacheRead, cacheWrite: total.cacheWrite + tokens.cacheWrite, cacheObserved: total.cacheObserved && tokens.cacheObserved === true, costUsd: entry.costUsd === null ? total.costUsd : (total.costUsd ?? 0) + entry.costUsd, known: total.known + 1, unknown: total.unknown };
  }
  return total;
}

/** What the recording of usage needs of the engine. */
export interface UsageHost {
  readonly deps: { readonly client: Pick<FeatureClient, 'usageRecord'>; readonly announce: (line: string) => void };
  get(key: string): StoredFeature | undefined;
  update(key: string, change: (feature: StoredFeature) => StoredFeature): StoredFeature | undefined;
}

export interface LedgerTarget {
  readonly key: string;
  readonly projectPath: string;
  readonly featureId: string;
}

function setLedger(host: UsageHost, at: { readonly key: string; readonly id: string }, state: { readonly ledger: LedgerState; readonly ledgerNote: string | null }): void {
  host.update(at.key, (feature) => ({ ...feature, usage: (feature.usage ?? []).map((entry) => (entry.id === at.id ? { ...entry, ...state } : entry)) }));
}

const inFlight = new Set<string>();

function flagOf(key: string, id: string): string {
  return `${key}\u0000${id}`;
}

async function writeOne(host: UsageHost, target: LedgerTarget, entry: StoredUsage): Promise<void> {
  const { tokens } = entry;
  const at = { key: target.key, id: entry.id };
  if (tokens === null) {
    return;
  }
  // Marked before the call: the ledger cannot tell a repeated write from a new one, so a restart that finds `recording` never writes it again.
  setLedger(host, at, { ledger: 'recording', ledgerNote: null });
  const written = await host.deps.client.usageRecord(target.projectPath, {
    feature: target.featureId,
    phase: entry.phase,
    model: entry.model,
    input: Math.round(tokens.input),
    output: Math.round(tokens.output),
    cacheRead: Math.round(tokens.cacheRead),
    cacheWrite: Math.round(tokens.cacheWrite),
    total: Math.round(tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite),
    ...(tokens.reasoning === null ? {} : { reasoning: Math.round(tokens.reasoning) }),
  });
  if (written.ok) {
    setLedger(host, at, { ledger: 'recorded', ledgerNote: null });
    return;
  }
  setLedger(host, at, { ledger: 'failed', ledgerNote: cliReason(written.error).message });
  host.deps.announce(`usage: the ledger did not take the use of ${entry.id}: ${written.error.message}`);
}

/** A write that an earlier process began and never finished: it may be in the ledger or not, so it is marked and never written again. */
function markCutOff(host: UsageHost, key: string): void {
  for (const entry of host.get(key)?.usage ?? []) {
    if (entry.ledger === 'recording' && !inFlight.has(flagOf(key, entry.id))) {
      setLedger(host, { key, id: entry.id }, { ledger: 'failed', ledgerNote: 'The daemon stopped while this was written to the usage list, so it may be missing there.' });
    }
  }
}

/** Takes the entry for this flush unless another flush of the feature has it or it was written meanwhile; looked at again at the time of the write. */
function claim(host: UsageHost, key: string, id: string): StoredUsage | undefined {
  const entry = host.get(key)?.usage?.find((item) => item.id === id);
  if (entry?.ledger !== 'pending' || inFlight.has(flagOf(key, id))) {
    return undefined;
  }
  inFlight.add(flagOf(key, id));
  return entry;
}

/**
 * Writes every entry that waits to the project's ledger, one at a time, each once. A turn that cannot be written is marked and the
 * caller goes on: a ledger that fails never fails a turn.
 */
export async function flushLedger(host: UsageHost, target: LedgerTarget): Promise<void> {
  try {
    markCutOff(host, target.key);
    for (const { id } of (host.get(target.key)?.usage ?? []).filter((item) => item.ledger === 'pending')) {
      const entry = claim(host, target.key, id);
      if (entry !== undefined) {
        await writeOne(host, target, entry).finally(() => inFlight.delete(flagOf(target.key, id)));
      }
    }
  } catch (error) {
    host.deps.announce(`usage: the ledger could not be written: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function outcomeOf(run: TurnRun, answered: boolean): StoredUsage['outcome'] {
  if (run.wasStopped) {
    return 'stopped';
  }
  return answered ? 'done' : 'failed';
}

/** The run of one turn, as far as its record needs it. */
export interface TurnRun {
  readonly wasStopped: boolean;
  readonly usage: TurnUsage | null;
}

export type TurnInfo = Omit<TurnFacts, 'outcome' | 'usage'>;

/** Stores the finished turn in the feature's record and then in the ledger. Never rejects, never fails the turn. */
export async function recordRun(host: UsageHost, target: LedgerTarget, ended: { readonly info: TurnInfo; readonly run: TurnRun; readonly answered: boolean }): Promise<void> {
  try {
    const entry = usageEntry({ ...ended.info, outcome: outcomeOf(ended.run, ended.answered), usage: ended.run.usage });
    if (entry !== undefined) {
      host.update(target.key, (feature) => withUsage(feature, [entry]));
    }
    await flushLedger(host, target);
  } catch (error) {
    host.deps.announce(`usage: a turn could not be recorded: ${error instanceof Error ? error.message : String(error)}`);
  }
}
