import { ok, type Result } from '../result.js';
import type { ProfileOptionsData, WorkerEntry, WorkerLaunch, WorkersData } from '../api/settings-contract.js';
import type { HubProject } from '../projects/hub.js';
import type { TinysddClient } from '../tinysdd/client.js';
import type { ConfiguredWorker } from '../tinysdd/parse-worker.js';
import type { ProfileCatalogService } from './catalog.js';
import type { WorkerSupportProbe } from './support.js';

type Available = Extract<HubProject, { available: true }>;

export interface WorkerDeps {
  readonly client: TinysddClient;
  readonly support: WorkerSupportProbe;
  readonly catalog: ProfileCatalogService;
}

const ACTIVE = ['starting', 'running', 'stopping'];

function launchesOf(project: Available, name: string): WorkerLaunch[] {
  return project.state
    .snapshot()
    .launches.filter((launch) => launch.worker === name && ACTIVE.includes(launch.state))
    .map((launch) => ({ id: launch.id, task: launch.task }));
}

async function entryOf(deps: WorkerDeps, project: Available, worker: ConfiguredWorker, defaultWorker: string | null): Promise<Result<WorkerEntry>> {
  const base = { name: worker.name, type: worker.type, provider: worker.provider, model: worker.model, opencodeConfig: worker.opencodeConfig, limits: worker.limits, isDefault: worker.name === defaultWorker, source: worker.source, launches: launchesOf(project, worker.name) };
  if (worker.profileRef === null) {
    return ok({ ...base, profile: null });
  }
  const profile = await deps.client.workerProfile(project.ref.path, worker.name);
  return profile.ok ? ok({ ...base, profile: profile.value }) : profile;
}

/** The workers as the CLI sees them now, whether the CLI can change them, and the launches that block a change. */
export async function workersView(deps: WorkerDeps, project: Available): Promise<Result<WorkersData>> {
  const [support, config] = await Promise.all([deps.support.check(project.ref.path), deps.client.workerConfig(project.ref.path)]);
  if (!support.ok) {
    return support;
  }
  if (!config.ok) {
    return config;
  }
  const entries = await Promise.all(config.value.workers.map((worker) => entryOf(deps, project, worker, config.value.defaultWorker)));
  const workers: WorkerEntry[] = [];
  for (const entry of entries) {
    if (!entry.ok) {
      return entry;
    }
    workers.push(entry.value);
  }
  return ok({ support: support.value, defaultWorker: config.value.defaultWorker, workers });
}

/** What `worker set` would find for a model: the profiles measured on exactly that route. */
export async function profileOptions(deps: WorkerDeps, project: Available, model: string): Promise<Result<ProfileOptionsData>> {
  const found = await deps.client.routeProfiles(project.ref.path, model);
  return found.ok ? ok({ model, candidates: found.value.candidates, warnings: found.value.warnings }) : found;
}
