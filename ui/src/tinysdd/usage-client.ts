import { ok, type Result } from '../result.js';

/** The phases `tinysdd usage record` accepts. */
export const USAGE_PHASES = ['specify', 'research', 'plan', 'slice', 'write-tests', 'review', 'rescue'] as const;
export type UsagePhase = (typeof USAGE_PHASES)[number];

export interface UsageRecordRequest {
  readonly feature: string;
  readonly phase: UsagePhase;
  readonly model: string;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly total: number;
  readonly reasoning?: number;
}

export interface UsageCommands {
  /** `usage record --feature`: one line of the project's ledger. The core has no cost field, so a cost stays in the daemon's own record. */
  usageRecord(projectPath: string, request: UsageRecordRequest): Promise<Result<void>>;
}

type Typed = <T>(projectPath: string, args: readonly string[], parse: (data: unknown) => Result<T>) => Promise<Result<T>>;

const done = (): Result<void> => ok(undefined);

export function usageArgs(request: UsageRecordRequest): string[] {
  const reasoning = request.reasoning === undefined ? [] : [`--reasoning=${String(request.reasoning)}`];
  return [
    'usage',
    'record',
    `--phase=${request.phase}`,
    `--model=${request.model}`,
    `--input=${String(request.input)}`,
    `--output=${String(request.output)}`,
    `--cache-read=${String(request.cacheRead)}`,
    `--cache-write=${String(request.cacheWrite)}`,
    `--total=${String(request.total)}`,
    ...reasoning,
    `--feature=${request.feature}`,
  ];
}

export function usageCommands(typed: Typed): UsageCommands {
  return {
    usageRecord: (projectPath, request) => typed(projectPath, usageArgs(request), done),
  };
}
