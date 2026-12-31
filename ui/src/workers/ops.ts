import { fail, ok, type Result } from '../result.js';
import type { ProfileCatalogData, ProfileCreateRequest, ProfileCreatedData, WorkerEditData, WorkerSetData, WorkersData } from '../api/settings-contract.js';
import type { HubProject } from '../projects/hub.js';
import type { WorkerSetRequest } from '../tinysdd/worker-client.js';
import { unsupportedWorkers } from './support.js';
import { workersView, type WorkerDeps } from './view.js';

type Available = Extract<HubProject, { available: true }>;

/** The routes' first step: the CLI must have the commands. The refusal of the CLI itself comes later, from the command. */
async function supported(deps: WorkerDeps, project: Available): Promise<Result<undefined>> {
  const support = await deps.support.check(project.ref.path);
  if (!support.ok) {
    return support;
  }
  return support.value.ok ? ok(undefined) : unsupportedWorkers(support.value);
}

/** After a change the CLI made: the snapshot reads the config again, then the page gets the new workers. */
async function afterChange<T>(deps: WorkerDeps, project: Available, make: (workers: WorkersData) => T): Promise<Result<T>> {
  await project.state.refresh();
  const workers = await workersView(deps, project);
  return workers.ok ? ok(make(workers.value)) : workers;
}

/** A request for a run limit goes only to a CLI whose `worker set` has the flags; an older one would refuse them as unknown. */
async function limitsAllowed(deps: WorkerDeps, project: Available, request: WorkerSetRequest): Promise<Result<undefined>> {
  if (request.timeoutMs === undefined && request.maxToolCalls === undefined) {
    return ok(undefined);
  }
  const support = await deps.support.check(project.ref.path);
  if (!support.ok) {
    return support;
  }
  return support.value.limits ? ok(undefined) : fail('TINYSDD_WORKER_UNSUPPORTED', support.value.limitsMessage ?? 'The tinysdd CLI cannot set run limits.', { missing: ['--timeout-ms', '--max-tool-calls'] });
}

export async function setWorker(deps: WorkerDeps, project: Available, request: WorkerSetRequest): Promise<Result<WorkerSetData>> {
  const allowed = await supported(deps, project);
  if (!allowed.ok) {
    return allowed;
  }
  const limits = await limitsAllowed(deps, project, request);
  if (!limits.ok) {
    return limits;
  }
  if (request.profile !== undefined) {
    const known = await deps.catalog.ensureLocal(project.ref.path, request.profile);
    if (!known.ok) {
      return known;
    }
  }
  const change = await deps.client.workerSet(project.ref.path, request);
  if (!change.ok) {
    return change;
  }
  return afterChange(deps, project, (workers) => ({ change: change.value, workers }));
}

export async function removeWorker(deps: WorkerDeps, project: Available, name: string): Promise<Result<WorkerEditData>> {
  const allowed = await supported(deps, project);
  if (!allowed.ok) {
    return allowed;
  }
  const done = await deps.client.workerRemove(project.ref.path, name);
  return done.ok ? afterChange(deps, project, (workers) => ({ worker: done.value, workers })) : done;
}

export async function chooseDefaultWorker(deps: WorkerDeps, project: Available, name: string): Promise<Result<WorkerEditData>> {
  const allowed = await supported(deps, project);
  if (!allowed.ok) {
    return allowed;
  }
  const done = await deps.client.workerDefault(project.ref.path, name);
  return done.ok ? afterChange(deps, project, (workers) => ({ worker: done.value, workers })) : done;
}

/** The local profiles plus the repository catalog, with the local list still usable when GitHub cannot be read. */
export async function profileCatalog(deps: WorkerDeps, project: Available): Promise<Result<ProfileCatalogData>> {
  const allowed = await supported(deps, project);
  return allowed.ok ? deps.catalog.list(project.ref.path) : allowed;
}

/** Creates a local profile with the CLI and returns the refreshed catalog. */
export async function createProfile(deps: WorkerDeps, project: Available, request: ProfileCreateRequest): Promise<Result<ProfileCreatedData>> {
  const allowed = await supported(deps, project);
  return allowed.ok ? deps.catalog.create(project.ref.path, request) : allowed;
}
