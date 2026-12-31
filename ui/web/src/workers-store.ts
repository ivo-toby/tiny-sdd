import type { ProfileCatalogData, WorkersData } from '../../src/api/settings-contract.js';
import type { Failure } from './api.js';

/** The workers of the project whose settings are open. A `version` rises when the data changed, so rows update then and at no other time. */
export interface WorkersStore {
  data: WorkersData | null;
  /** The profiles the worker rows can offer, local first; null until loaded. */
  profiles: ProfileCatalogData | null;
  profilesError: Failure | null;
  projectId: string | null;
  error: Failure | null;
  version: number;
  /** Rises when the profile catalog changes, so the profile pickers redraw without rebuilding the rows. */
  catalogVersion: number;
}

export const workers: WorkersStore = { data: null, profiles: null, profilesError: null, projectId: null, error: null, version: 0, catalogVersion: 0 };
