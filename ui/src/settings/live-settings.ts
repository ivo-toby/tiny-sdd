import type { Config } from '../config.js';
import { effectiveProjectRoots } from '../config.js';
import type { ControllerConfig } from '../conversations/settings.js';
import type { ReviewConfig, ReviewerConfig } from '../review/settings.js';

/** The settings the running daemon reads at use time, and the ones it started with. */
export interface LiveSettings {
  readonly controller: () => ControllerConfig | undefined;
  /** `reviewer` and `review` as the review engine reads them; both getters read the newest value. */
  readonly reviewConfig: { readonly reviewer: ReviewerConfig; readonly review: ReviewConfig };
  /** `documentReviewer` as the document loop reads it; the getter reads the newest value. */
  readonly documentConfig: { readonly documentReviewer: ReviewerConfig };
  /** Replaces the live sections. */
  apply(next: Pick<Config, 'controller' | 'reviewer' | 'review' | 'documentReviewer'>): void;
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
  let documentReviewer: ReviewerConfig = initial.documentReviewer ?? {};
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
    documentConfig: {
      get documentReviewer(): ReviewerConfig {
        return documentReviewer;
      },
    },
    apply(next) {
      controller = next.controller;
      reviewer = next.reviewer ?? {};
      review = next.review ?? {};
      documentReviewer = next.documentReviewer ?? {};
    },
    startup: () => started,
  };
}
