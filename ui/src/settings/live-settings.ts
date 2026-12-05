import type { Config } from '../config.js';
import { effectiveProjectRoots } from '../config.js';
import type { ControllerConfig } from '../conversations/settings.js';
import type { ReviewConfig, ReviewerConfig } from '../review/settings.js';

/** The settings the running daemon reads at use time, and the ones it started with. */
export interface LiveSettings {
  readonly controller: () => ControllerConfig | undefined;
  /** `reviewer` and `review` as the review engine reads them; both getters read the newest value. */
  readonly reviewConfig: { readonly reviewer: ReviewerConfig; readonly review: ReviewConfig };
  /** Replaces the live sections. */
  apply(next: Pick<Config, 'controller' | 'reviewer' | 'review'>): void;
  /** The restart-only values the process started with, as comparable text. */
  startup(): Readonly<Record<string, string>>;
}

/** The restart-only settings, compared by their JSON text. */
export function restartValues(config: Config): Record<string, string> {
  return {
    host: JSON.stringify(config.host),
    port: JSON.stringify(config.port),
    projectRoots: JSON.stringify(effectiveProjectRoots(config)),
    'controller.idleMinutes': JSON.stringify(config.controller?.idleMinutes ?? null),
    'controller.maxProcesses': JSON.stringify(config.controller?.maxProcesses ?? null),
  };
}

export function createLiveSettings(initial: Config): LiveSettings {
  let controller = initial.controller;
  let reviewer: ReviewerConfig = initial.reviewer ?? {};
  let review: ReviewConfig = initial.review ?? {};
  const started = restartValues(initial);
  return {
    controller: () => controller,
    reviewConfig: {
      get reviewer(): ReviewerConfig {
        return reviewer;
      },
      get review(): ReviewConfig {
        return review;
      },
    },
    apply(next) {
      controller = next.controller;
      reviewer = next.reviewer ?? {};
      review = next.review ?? {};
    },
    startup: () => started,
  };
}
