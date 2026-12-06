import { fail, ok, type Result } from '../result.js';
import { isFeatureId, noProject, type Prepared } from './core.js';
import type { FeatureDeps } from './ports.js';
import { featureKey } from './step-kit.js';
import { unsupported } from './support.js';

/**
 * The project, then the CLI's support (an older CLI is one clear refusal, not a failure per call), then one `change status` of the
 * feature. A change the CLI does not know is `FEATURE_NOT_FOUND`.
 */
export async function prepareFeature(deps: FeatureDeps, projectId: string, featureId: string): Promise<Result<Prepared>> {
  const project = deps.projects.get(projectId);
  if (project === undefined) {
    return noProject();
  }
  if (!isFeatureId(featureId)) {
    return fail('FEATURE_INVALID_ID', 'A change id is lowercase letters, digits, "-" and "_", at most 100 characters.');
  }
  const support = await deps.support.check(project.ref.path);
  if (!support.ok) {
    return support;
  }
  if (!support.value.ok) {
    return unsupported(support.value);
  }
  const status = await deps.client.changeStatus(project.ref.path, featureId);
  if (!status.ok) {
    return status.error.cli?.code === 'CHANGE_NOT_FOUND' ? fail('FEATURE_NOT_FOUND', `The project has no change "${featureId}".`) : status;
  }
  return ok({ project, key: featureKey(projectId, featureId), status: status.value, support: support.value });
}
