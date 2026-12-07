import { fail, isRecord, ok, type Result } from '../result.js';
import type { WorkerInfo } from './types.js';

/**
 * `config show`: `data.config.workers` maps a worker name to its settings. Only the
 * provider and model are kept (nothing else of a worker config reaches the page), and
 * a worker without a model text is left out rather than shown half known.
 */
function workerInfo(worker: unknown, isDefault: boolean): WorkerInfo | null {
  if (!isRecord(worker) || typeof worker['model'] !== 'string' || worker['model'] === '') {
    return null;
  }
  const provider = typeof worker['provider'] === 'string' ? worker['provider'] : '';
  return isDefault ? { provider, model: worker['model'], isDefault: true } : { provider, model: worker['model'] };
}

export function parseWorkers(data: unknown): Result<Record<string, WorkerInfo>> {
  const config = isRecord(data) ? data['config'] : undefined;
  const workers = isRecord(config) ? config['workers'] : undefined;
  if (!isRecord(workers)) {
    return fail('TINYSDD_INVALID_OUTPUT', 'Unexpected tinysdd output: data.config.workers must be an object');
  }
  const defaultName = isRecord(config) && typeof config['defaultWorker'] === 'string' ? config['defaultWorker'] : null;
  const found: Record<string, WorkerInfo> = {};
  for (const [name, worker] of Object.entries(workers)) {
    const info = workerInfo(worker, name === defaultName);
    if (info !== null) {
      found[name] = info;
    }
  }
  return ok(found);
}
