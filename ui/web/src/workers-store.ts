import type { WorkersData } from '../../src/api/settings-contract.js';
import type { Failure } from './api.js';

/** The workers of the project whose settings are open. A `version` rises when the data changed, so rows update then and at no other time. */
export interface WorkersStore {
  data: WorkersData | null;
  projectId: string | null;
  error: Failure | null;
  version: number;
}

export const workers: WorkersStore = { data: null, projectId: null, error: null, version: 0 };
