import { checkSkillPath, resolveController, type EffectiveController } from '../conversations/settings.js';
import type { FeatureSettingsView } from '../api/feature-contract.js';
import type { LoopProject } from '../review/ports.js';
import { fail, ok, type Failure, type Result } from '../result.js';
import { resolveReview, resolveReviewer, type EffectiveReview, type EffectiveReviewer } from '../review/settings.js';
import type { FeatureDeps } from './ports.js';

/** Writer settings of a Pi process that is not the controlling agent's conversation. */
export interface WriterAgent extends EffectiveReviewer {
  readonly skillPath: string;
}

export const WRITER_TIMEOUT_MINUTES = 30;

export interface ResolvedSettings {
  readonly review: EffectiveReview;
  readonly controller: Result<EffectiveController>;
  readonly reviewer: Result<EffectiveReviewer>;
  /** The refusal that keeps a run from starting, or null. */
  readonly problem: Failure | null;
}

function modelOf(provider: string, model: string): string {
  return `${provider}/${model}`;
}

/** Writer and reviewer must be different models: the same agent, provider and model is refused, whatever the thinking level. */
export function sameModel(controller: EffectiveController, reviewer: EffectiveReviewer): boolean {
  return controller.agent === reviewer.agent && modelOf(controller.provider, controller.model) === modelOf(reviewer.provider, reviewer.model);
}

function firstFailure(items: readonly Result<unknown>[]): Failure | null {
  for (const item of items) {
    if (!item.ok) {
      return item.error;
    }
  }
  return null;
}

function sameModelFailure(controller: Result<EffectiveController>, reviewer: Result<EffectiveReviewer>): Failure | null {
  if (!controller.ok || !reviewer.ok || !sameModel(controller.value, reviewer.value)) {
    return null;
  }
  const name = modelOf(reviewer.value.provider, reviewer.value.model);
  const same = fail('FEATURE_SAME_MODEL', `The writer (controller) and the reviewer for specs and plans are both ${name}. A document must be reviewed by a different model than the one that wrote it. Change "documentReviewer" or "controller" in the settings; a saved value applies to the next run.`);
  return same.error;
}

export function resolveFeatureSettings(deps: FeatureDeps, project: LoopProject): ResolvedSettings {
  const { ref } = project;
  const review = resolveReview(deps.config.review, ref.review ?? {});
  const controller = resolveController(deps.config.controller(), ref.controller, deps.home);
  const own = resolveReviewer(deps.config.documentReviewer, ref.documentReviewer ?? {}, 'documentReviewer');
  // Without a list of its own the reviewer gets the writer's variables: both are Pi with the same providers, and a reviewer
  // that cannot read its key fails only after the writer has finished.
  const reviewer = own.ok && controller.ok && deps.config.documentReviewer.envPassthrough === undefined ? ok({ ...own.value, envPassthrough: controller.value.envPassthrough }) : own;
  const skill = controller.ok && deps.skipSkillCheck !== true ? checkSkillPath(controller.value.skillPath, deps.config.controller()?.skillPath !== undefined) : ok(undefined);
  return { review, controller, reviewer, problem: firstFailure([controller, reviewer, skill]) ?? sameModelFailure(controller, reviewer) };
}

export function settingsView(resolved: ResolvedSettings): FeatureSettingsView {
  return {
    writer: resolved.controller.ok ? { provider: resolved.controller.value.provider, model: resolved.controller.value.model } : null,
    reviewer: resolved.reviewer.ok ? { provider: resolved.reviewer.value.provider, model: resolved.reviewer.value.model } : null,
    threshold: resolved.review.threshold,
    maxRounds: resolved.review.maxRounds,
    maxQuestions: resolved.review.maxQuestions,
    problem: resolved.problem === null ? null : { code: resolved.problem.code, message: resolved.problem.message },
  };
}

/** The Pi process settings of the writer: the controller's, with the daemon's own time limit. */
export function writerAgent(controller: EffectiveController): WriterAgent {
  return { agent: controller.agent, piBin: controller.piBin, provider: controller.provider, model: controller.model, thinking: controller.thinking, envPassthrough: controller.envPassthrough, timeoutMinutes: WRITER_TIMEOUT_MINUTES, skillPath: controller.skillPath, mcpServers: controller.mcpServers };
}

export function modelName(agent: { readonly provider: string; readonly model: string }): string {
  return modelOf(agent.provider, agent.model);
}
