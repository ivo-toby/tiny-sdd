import type { UsageMetrics } from '../../src/api/contract.js';
import { formatTokens, type UsageText } from './format.js';
import type { ProjectView } from './model.js';

export type UsageSource = 'strong model' | 'workers';

export interface UsageRow {
  readonly feature: string;
  readonly accepted: boolean | null;
  readonly source: UsageSource;
  readonly input: UsageText;
  readonly output: UsageText;
  readonly total: UsageText;
}

function cells(metrics: UsageMetrics): Pick<UsageRow, 'input' | 'output' | 'total'> {
  const known = metrics.knownSubtotals;
  return {
    input: formatTokens(metrics.input, known['input']),
    output: formatTokens(metrics.output, known['output']),
    total: formatTokens(metrics.totalTokens, known['totalTokens']),
  };
}

/** Two rows per feature: what the strong model used and what the workers used. */
export function usageRows(view: ProjectView): UsageRow[] {
  return Object.keys(view.usage)
    .sort()
    .flatMap((feature) => {
      const totals = view.usage[feature];
      const accepted = view.features[feature]?.accepted ?? null;
      return totals === undefined
        ? []
        : [
            { feature, accepted, source: 'strong model' as const, ...cells(totals.frontier) },
            { feature, accepted, source: 'workers' as const, ...cells(totals.local) },
          ];
    });
}
