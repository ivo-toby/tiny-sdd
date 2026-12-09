import type { Allowed, DocName, DocumentView, FeatureDetail, FeatureInboxItem, FeatureSnapshotData, FeaturesData, FeatureSupport } from '../api/feature-contract.js';
import type { InterviewView } from '../api/interview-contract.js';
import type { LoopProject } from '../review/ports.js';
import { fail, ok, type Result } from '../result.js';
import type { ChangeStatus } from '../tinysdd/change-types.js';
import { isDocName } from '../tinysdd/change-types.js';
import { liveOf } from './run-ops.js';
import { countOpenDecisions, featureCreatedAt, readDocFiles } from './docs.js';
import { isFeatureId, noProject, type Core, type Prepared } from './core.js';
import { isActive, judgedRound, loopView, perDoc } from './model.js';
import { resolveFeatureSettings, settingsView } from './settings.js';
import { featureKey } from './step-kit.js';
import { unsupported, type SupportState } from './support.js';
import { documentUse, usageOf } from './usage-views.js';
import { actionsOf, belowFindings, openThreads, summarize, threadView, waitsOf } from './views.js';
import { applicableNow } from './thread-ops.js';
import { inProgress, interviewOfFeature } from './interview-ops.js';
import type { StoredFeature } from './store.js';

function supportView(state: SupportState): FeatureSupport {
  return { ok: state.ok, binary: state.binary, missing: state.missing, message: state.message };
}

function versionOf(feature: StoredFeature | undefined, doc: DocName, digest: string | null): number {
  return digest === null ? 0 : ((feature?.versions[doc] ?? []).find((version) => version.digest === digest)?.n ?? 0);
}

/** `GET .../features`: one live `change list`, joined with the daemon's own loops. */
export async function listFeatures(core: Core, projectId: string): Promise<Result<FeaturesData>> {
  const project = core.deps.projects.get(projectId);
  if (project === undefined) {
    return noProject();
  }
  const support = await core.deps.support.check(project.ref.path);
  if (!support.ok) {
    return support;
  }
  if (!support.value.ok) {
    return unsupported(support.value);
  }
  const listed = await core.deps.client.changeList(project.ref.path);
  if (!listed.ok) {
    return listed;
  }
  const settings = settingsView(resolveFeatureSettings(core.deps, project));
  const features = await Promise.all(
    listed.value.map(async (entry) => {
      const decisions = entry.valid && entry.stage === 'slices' ? await countOpenDecisions(project.ref.path, entry.id) : 0;
      return summarize({ entry, feature: core.get(featureKey(projectId, entry.id)), settings, decisions, createdAt: await featureCreatedAt(project.ref.path, entry.id) });
    }),
  );
  return ok({ support: supportView(support.value), settings, features, interviews: inProgress(core, project) });
}

function registrationOf(status: ChangeStatus): FeatureDetail['registration'] {
  return status.registration;
}

/** `GET .../features/:feature`. */
export async function featureDetail(core: Core, projectId: string, featureId: string): Promise<Result<FeatureDetail>> {
  const prepared = await core.prepare(projectId, featureId);
  if (!prepared.ok) {
    return prepared;
  }
  const { status, project, key, support } = prepared.value;
  const feature = core.get(key);
  const settings = settingsView(resolveFeatureSettings(core.deps, project));
  const listed = await core.deps.client.changeList(project.ref.path);
  const entry = listed.ok ? listed.value.find((item) => item.id === featureId) : undefined;
  if (entry === undefined) {
    return listed.ok ? fail('FEATURE_NOT_FOUND', `The project has no change "${featureId}".`) : listed;
  }
  const decisions = await countOpenDecisions(project.ref.path, featureId);
  const createdAt = await featureCreatedAt(project.ref.path, featureId);
  const documents = perDoc((doc) => {
      const document = status.documents[doc];
      const loop = feature?.docs[doc];
      return { state: document.state, digest: document.digest, version: versionOf(feature, doc, document.digest), files: document.files.map((file) => ({ path: file.path, bytes: file.bytes })), loop: loop === undefined ? null : loopView(loop, liveOf(core, prepared.value, loop), usageOf(feature)), openThreads: openThreads(feature).filter((thread) => thread.doc === doc).length };
  });
  const decided = perDoc((doc) => ({ approval: status.documents[doc].approval === null ? null : { by: status.documents[doc].approval.by, at: status.documents[doc].approval.at }, skip: status.documents[doc].skip }));
  return ok({ support: supportView(support), summary: summarize({ entry, feature, settings, decisions, createdAt }), documents, registration: registrationOf(status), acceptance: status.acceptance, settings, decisions: decided, interview: interviewOfFeature(core, project, featureId) });
}

export function parseDoc(value: string): Result<DocName> {
  return isDocName(value) ? ok(value) : fail('FEATURE_DOC_UNKNOWN', `"${value}" is not a document. Use brief, design or slices.`);
}

function changedSinceReview(feature: StoredFeature | undefined, doc: DocName, digest: string | null): boolean {
  const loop = feature?.docs[doc];
  const round = loop === undefined ? undefined : judgedRound(loop);
  const reviewed = round?.review.digest ?? null;
  return reviewed !== null && digest !== null && reviewed !== digest;
}

function applicableMap(prepared: Prepared, core: Core, doc: DocName): Map<string, Allowed> {
  const feature = core.get(prepared.key);
  const running = isActive(feature?.docs[doc]);
  const map = new Map<string, Allowed>();
  for (const thread of (feature?.threads ?? []).filter((item) => item.doc === doc)) {
    for (const proposal of thread.proposals.filter((item) => item.state === 'proposed')) {
      map.set(proposal.id, applicableNow(prepared, thread, proposal, running));
    }
  }
  return map;
}

function problemOf(problem: { readonly code: string; readonly message: string } | null): Allowed {
  return problem === null ? { ok: true } : { ok: false, code: problem.code, message: problem.message };
}

/** The interview that made the feature, on its brief only. */
function interviewIn(core: Core, project: LoopProject, doc: DocName, featureId: string): InterviewView | null {
  return doc === 'brief' ? interviewOfFeature(core, project, featureId) : null;
}

/** `GET .../features/:feature/documents/:doc`. */
export async function documentView(core: Core, projectId: string, featureId: string, docName: string): Promise<Result<DocumentView>> {
  const doc = parseDoc(docName);
  if (!doc.ok) {
    return doc;
  }
  const prepared = await core.prepare(projectId, featureId);
  if (!prepared.ok) {
    return prepared;
  }
  const { status, project, key } = prepared.value;
  const current = status.documents[doc.value];
  core.observe(key, doc.value, current.digest, 'observed');
  const feature = core.get(key);
  const resolved = resolveFeatureSettings(core.deps, project);
  const loop = feature?.docs[doc.value];
  const problem = problemOf(resolved.problem);
  const applicable = applicableMap(prepared.value, core, doc.value);
  const decisions = doc.value === 'slices' ? await countOpenDecisions(project.ref.path, featureId) : 0;
  return ok({
    feature: { id: status.id, title: status.title, stage: status.stage, next: status.next },
    doc: doc.value,
    state: current.state,
    digest: current.digest,
    version: versionOf(feature, doc.value, current.digest),
    approval: current.approval,
    skip: current.skip,
    approvable: current.approvable,
    files: await readDocFiles(project.ref.path, featureId, current.files),
    loop: loop === undefined ? null : loopView(loop, liveOf(core, prepared.value, loop), usageOf(feature)),
    below: belowFindings(loop),
    threads: (feature?.threads ?? []).filter((thread) => thread.doc === doc.value).map((thread) => threadView(thread, applicable)),
    versions: feature?.versions[doc.value] ?? [],
    changedSinceReview: changedSinceReview(feature, doc.value, current.digest),
    actions: actionsOf({ status, doc: doc.value, loop, problem }),
    settings: settingsView(resolved),
    registration: status.registration,
    openDecisions: decisions,
    interview: interviewIn(core, project, doc.value, featureId),
    usage: documentUse(usageOf(feature), doc.value),
  });
}

function inboxItem(kind: FeatureInboxItem['kind'], entry: { readonly id: string; readonly title: string | null }, doc: DocName | null, text: string): FeatureInboxItem {
  return { feature: entry.id, title: entry.title, doc, kind, text };
}

const STEP_KIND: Readonly<Record<string, FeatureInboxItem['kind'] | undefined>> = { start: 'start', approve: 'approve', limit: 'limit', failed: 'failed', stopped: 'stopped', register: 'register' };

/** What waits for the operator, from the daemon's last read of `change list` and its own store; no CLI call. */
export function featureSnapshot(core: Core, projectId: string): FeatureSnapshotData | null {
  const cache = core.listOf(projectId);
  const support = core.deps.support.last();
  const project = core.deps.projects.get(projectId);
  const interviews = project === undefined ? [] : inProgress(core, project);
  if (cache === undefined) {
    return { support: support === null ? null : supportView(support), waiting: [], features: [], interviews, readAt: null };
  }
  const waiting: FeatureInboxItem[] = [];
  for (const entry of cache.entries) {
    const feature = core.get(featureKey(projectId, entry.id));
    const waits = waitsOf(entry, feature);
    const kind = waits.who === 'operator' ? STEP_KIND[waits.step] : undefined;
    if (kind !== undefined) {
      waiting.push(inboxItem(kind, entry, waits.doc, waits.text));
    }
    for (const thread of openThreads(feature).filter((item) => item.state === 'proposed')) {
      waiting.push(inboxItem('proposal', entry, thread.doc, `The writer proposed a change to ${thread.file}.`));
    }
  }
  const features = cache.entries.map((entry) => ({ id: entry.id, title: entry.title, valid: entry.valid, stage: entry.stage, accepted: entry.accepted, waits: waitsOf(entry, core.get(featureKey(projectId, entry.id))) }));
  return { support: support === null ? null : supportView(support), waiting, features, interviews, readAt: cache.readAt };
}

export function validId(featureId: string): boolean {
  return isFeatureId(featureId);
}
