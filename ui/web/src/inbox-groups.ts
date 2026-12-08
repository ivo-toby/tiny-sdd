import type { ProjectSnapshotData } from '../../src/api/contract.js';
import type { FeatureInboxItem } from '../../src/api/feature-contract.js';
import type { InterviewView } from '../../src/api/interview-contract.js';
import type { CardSpec } from './card-spec.js';
import { featureTitle } from './feature-board.js';
import { coreOf } from './feature-lookup.js';
import { currentStepOf, phaseOf, stepIndex, type Phase } from './feature-steps.js';
import { headline } from './interview-model.js';
import { featurePath, ideaPath, loosePath } from './routes.js';
import { specsOf } from './card-list.js';
import type { ProjectView } from './model.js';

/** What waits for the operator about one feature: its texts, its parts, or (alone in a group) one interview's question. */
export interface InboxGroup {
  readonly key: string;
  readonly title: string;
  readonly phase: Phase;
  /** The page of the feature, of the interview, or of what has no feature. */
  readonly href: string;
  readonly linkText: string;
  readonly documents: readonly FeatureInboxItem[];
  readonly interviews: readonly InterviewView[];
  readonly specs: readonly CardSpec[];
}

/** Interviews that ask the operator something now. */
export function askingInterviews(snapshot: Pick<ProjectView, 'documentLoop'>): InterviewView[] {
  return (snapshot.documentLoop?.interviews ?? []).filter((interview) => interview.phase === 'asking');
}

function featureGroup(snapshot: ProjectSnapshotData, id: string, documents: readonly FeatureInboxItem[]): InboxGroup | null {
  const specs = specsOf(snapshot, id);
  if (specs.length === 0 && documents.length === 0) {
    return null;
  }
  const { core } = coreOf(id, snapshot);
  const step = currentStepOf(core) ?? 'build';
  return { key: `feature:${id}`, title: featureTitle(core), phase: phaseOf(step), href: featurePath(snapshot.id, id), linkText: 'Open the feature', documents, interviews: [], specs };
}

/**
 * The Inbox as groups: one per feature that has something waiting, the product phase first (the earlier its step, the earlier the group),
 * then the build phase, then one group for the parts without a feature. Every interview that asks a question is a group of its own, first.
 */
export function inboxGroups(snapshot: ProjectSnapshotData): InboxGroup[] {
  const view: ProjectView = snapshot;
  const waiting = view.documentLoop?.waiting ?? [];
  const ids = [...new Set([...waiting.map((item) => item.feature), ...snapshot.tasks.flatMap((task) => (task.feature === null ? [] : [task.feature]))])];
  const groups = ids.flatMap((id) => featureGroup(snapshot, id, waiting.filter((item) => item.feature === id)) ?? []);
  const rank = (group: InboxGroup): number => {
    const id = group.key.slice('feature:'.length);
    const step = currentStepOf(coreOf(id, snapshot).core);
    return step === null ? stepIndex('build') : stepIndex(step);
  };
  const ordered = groups.toSorted((a, b) => rank(a) - rank(b));
  const interviews = askingInterviews(view).map((interview): InboxGroup => ({ key: `interview:${interview.id}`, title: headline(interview.sentence), phase: 'product', href: ideaPath(snapshot.id, interview.id), linkText: 'Open the idea', documents: [], interviews: [interview], specs: [] }));
  const loose = specsOf(snapshot, null);
  const looseGroup: InboxGroup[] = loose.length === 0 ? [] : [{ key: 'loose', title: 'Without a feature', phase: 'build', href: loosePath(snapshot.id), linkText: 'Open the parts', documents: [], interviews: [], specs: loose }];
  return [...interviews, ...ordered, ...looseGroup];
}
