import type { ReviewSettingsView } from '../api/review-contract.js';
import type { LoopProject, EngineDeps } from './ports.js';
import { loopReadiness, resolveReview, resolveReviewer, type EffectiveReview, type EffectiveReviewer } from './settings.js';
import { readArmedAt } from './store.js';
import type { Result } from '../result.js';

export interface ProjectSettings {
  readonly review: EffectiveReview;
  readonly reviewer: Result<EffectiveReviewer>;
  readonly readiness: ReturnType<typeof loopReadiness>;
}

export function projectSettings(deps: EngineDeps, project: LoopProject): ProjectSettings {
  const review = resolveReview(deps.config.review, project.ref.review ?? {});
  const reviewer = resolveReviewer(deps.config.reviewer, project.ref.reviewer ?? {});
  return { review, reviewer, readiness: loopReadiness(review, reviewer) };
}

/** What the page shows about the loop's settings of one project, including what keeps it from starting. */
export function settingsView(deps: EngineDeps, project: LoopProject): ReviewSettingsView {
  const { review, reviewer, readiness } = projectSettings(deps, project);
  const checks = deps.checks.availability();
  return {
    enabled: review.enabled,
    threshold: review.threshold,
    maxRounds: review.maxRounds,
    operatorSet: review.operator !== undefined,
    autoAccept: { requested: review.autoAccept, available: checks.available, reason: checks.available ? null : checks.reason },
    reviewer: reviewer.ok ? { provider: reviewer.value.provider, model: reviewer.value.model } : null,
    problem: review.enabled && !readiness.ok ? { code: readiness.error.code, message: readiness.error.message } : null,
    armedAt: readArmedAt(deps.dataDir, project.ref.id) ?? null,
  };
}
