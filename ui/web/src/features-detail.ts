import { coalesced } from './coalesce.js';
import { lost } from './controller.js';
import * as featuresApi from './features-api.js';
import { features } from './features-store.js';
import { notify } from './store.js';

export async function loadDetail(): Promise<void> {
  const { projectId, feature } = features.detail;
  if (projectId === null || feature === null) {
    return;
  }
  const reply = await featuresApi.getFeatureDetail(projectId, feature);
  const { detail } = features;
  if (detail.projectId !== projectId || detail.feature !== feature) {
    return;
  }
  if (reply.ok) {
    detail.data = reply.data;
    detail.error = null;
  } else if (!lost(reply.error)) {
    detail.error = reply.error;
  }
  features.version += 1;
  notify();
}

export const refreshDetail = coalesced(loadDetail);

/** The detail of a feature is read once the list says the feature has a change: a name that only tasks know has none, and the route would answer 404. */
export function hasDetail(): boolean {
  const { detail, list } = features;
  return detail.feature !== null && list.data?.features.some((item) => item.id === detail.feature) === true;
}

export function readDetailOnce(): void {
  const { detail } = features;
  if (hasDetail() && detail.data === null && detail.error === null) {
    refreshDetail();
  }
}
