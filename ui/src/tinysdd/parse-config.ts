import { fail, isRecord, ok, type Result } from '../result.js';
import type { WorkerInfo } from './types.js';

/**
 * `config show`: `data.config.workers` maps a worker name to its settings. Only the
 * provider and model are kept (nothing else of a worker config reaches the page), and
 * a worker without a model text is left out rather than shown half known.
 */
export function parseWorkers(data: unknown): Result<Record<string, WorkerInfo>> {
  const config = isRecord(data) ? data['config'] : undefined;
  const workers = isRecord(config) ? config['workers'] : undefined;
  if (!isRecord(workers)) {
    return fail('TINYSDD_INVALID_OUTPUT', 'Unexpected tinysdd output: data.config.workers must be an object');
  }
  const found: Record<string, WorkerInfo> = {};
  for (const [name, worker] of Object.entries(workers)) {
    if (isRecord(worker) && typeof worker['model'] === 'string' && worker['model'] !== '') {
      found[name] = { provider: typeof worker['provider'] === 'string' ? worker['provider'] : '', model: worker['model'] };
    }
  }
  return ok(found);
}
