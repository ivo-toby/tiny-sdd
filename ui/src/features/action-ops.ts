import type { DocName, FeatureActionData, FeatureCreated } from '../api/feature-contract.js';
import { fail, ok, type Err, type Result } from '../result.js';
import { designStubs, writeIfMissing } from './docs.js';
import { isFeatureId, noProject, type Core, type Prepared } from './core.js';
import { isActive } from './model.js';
import { unsupported } from './support.js';

function busy(core: Core, prepared: Prepared, doc: DocName): Err | undefined {
  return isActive(core.get(prepared.key)?.docs[doc]) ? fail('FEATURE_BUSY', `The ${doc} is in a run. Stop it first, or wait for it.`) : undefined;
}

export interface ApproveRequest {
  readonly projectId: string;
  readonly featureId: string;
  readonly doc: DocName;
  readonly by: string;
  readonly digest: string;
}

/** Approves the digest the operator saw; the CLI decides and refuses a digest that no longer matches. */
export async function approve(core: Core, request: ApproveRequest): Promise<Result<FeatureActionData>> {
  const prepared = await core.prepare(request.projectId, request.featureId);
  if (!prepared.ok) {
    return prepared;
  }
  const refusal = busy(core, prepared.value, request.doc);
  if (refusal !== undefined) {
    return refusal;
  }
  const { project, key } = prepared.value;
  const done = await core.deps.client.changeApprove(project.ref.path, { id: request.featureId, doc: request.doc, by: request.by, digest: request.digest });
  if (!done.ok) {
    return done;
  }
  const after = await core.deps.client.changeStatus(project.ref.path, request.featureId);
  core.observe(key, request.doc, request.digest, 'observed');
  project.announce('features');
  return ok({ action: 'approve', doc: request.doc, registered: [], alreadyRegistered: [], warnings: [], stage: after.ok ? after.value.stage : null });
}

export interface SkipRequest {
  readonly projectId: string;
  readonly featureId: string;
  readonly by: string;
  readonly reason: string;
}

/** Skips the design through the CLI, then writes the two stub files the validator still needs, when they are missing. */
export async function skipDesign(core: Core, request: SkipRequest): Promise<Result<FeatureActionData>> {
  const prepared = await core.prepare(request.projectId, request.featureId);
  if (!prepared.ok) {
    return prepared;
  }
  const refusal = busy(core, prepared.value, 'design');
  if (refusal !== undefined) {
    return refusal;
  }
  const { project } = prepared.value;
  const done = await core.deps.client.changeSkip(project.ref.path, { id: request.featureId, by: request.by, reason: request.reason });
  if (!done.ok) {
    return done;
  }
  const stubs = designStubs(request.by, request.reason);
  const written = [writeIfMissing(project.ref.path, request.featureId, 'design.md', stubs.design), writeIfMissing(project.ref.path, request.featureId, 'feature-checks.json', stubs.checks)].find((item) => !item.ok);
  project.announce('features');
  if (written?.ok === false) {
    return fail('FEATURE_IO', `The design is skipped, but its stub files could not be written: ${written.error.message} The slices run writes them again.`);
  }
  const after = await core.deps.client.changeStatus(project.ref.path, request.featureId);
  return ok({ action: 'skip-design', doc: 'design', registered: [], alreadyRegistered: [], warnings: [], stage: after.ok ? after.value.stage : null });
}

/** Registers the slices as tasks (the CLI's command); it approves no task. */
export async function register(core: Core, target: { readonly projectId: string; readonly featureId: string }): Promise<Result<FeatureActionData>> {
  const prepared = await core.prepare(target.projectId, target.featureId);
  if (!prepared.ok) {
    return prepared;
  }
  const refusal = busy(core, prepared.value, 'slices');
  if (refusal !== undefined) {
    return refusal;
  }
  const { project } = prepared.value;
  const done = await core.deps.client.changeRegister(project.ref.path, target.featureId);
  await project.refresh();
  project.announce('features');
  return done.ok ? ok({ action: 'register', doc: 'slices', registered: done.value.registered, alreadyRegistered: done.value.alreadyRegistered, warnings: done.value.warnings, stage: done.value.stage }) : done;
}

/** `change new`: the CLI writes `changes/<id>/` and nothing else. */
export async function createFeature(core: Core, request: { readonly projectId: string; readonly id: string; readonly title: string }): Promise<Result<FeatureCreated>> {
  const project = core.deps.projects.get(request.projectId);
  if (project === undefined) {
    return noProject();
  }
  if (!isFeatureId(request.id)) {
    return fail('FEATURE_INVALID_ID', 'A change id is lowercase letters, digits, "-" and "_", at most 100 characters.');
  }
  const support = await core.deps.support.check(project.ref.path);
  if (!support.ok) {
    return support;
  }
  if (!support.value.ok) {
    return unsupported(support.value);
  }
  const created = await core.deps.client.changeNew(project.ref.path, request.id, request.title);
  project.announce('features');
  return created.ok ? ok({ id: created.value.id, title: created.value.title, stage: created.value.stage }) : created;
}
