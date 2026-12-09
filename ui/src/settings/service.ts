import { effectiveProjectRoots, type Config } from '../config.js';
import type { AgentKind, EffectiveModel, ModelOverride, ProjectSettingsData, SettingApply, SettingsData } from '../api/settings-contract.js';
import { DEFAULT_IDLE_MINUTES, DEFAULT_MAX_PROCESSES, DEFAULT_PI_BIN, parseControllerOverride } from '../conversations/settings.js';
import type { HubProject, ProjectHub } from '../projects/hub.js';
import { writeProjectOverrides, type OverridePatch } from '../projects/overrides.js';
import type { ProjectRef } from '../projects/validate.js';
import { fail, isRecord, ok, type ErrorCode, type Result } from '../result.js';
import {
  DEFAULT_MAX_QUESTIONS,
  DEFAULT_MAX_ROUNDS,
  DEFAULT_REVIEW_TIMEOUT_MINUTES,
  DEFAULT_THRESHOLD,
  parseReviewConfig,
  parseReviewerOverride,
  resolveReview,
  type ReviewConfig,
} from '../review/settings.js';
import { patchConfigFile, readSavedConfig } from './config-file.js';
import { restartValues, type LiveSettings } from './live-settings.js';
import { mergeSection } from './merge.js';

export interface SettingsService {
  /** The global settings as the config file holds them now. */
  global(): Result<SettingsData>;
  /** Applies a patch to the config file, then to the live settings. */
  updateGlobal(patch: unknown): Result<SettingsData>;
  project(project: HubProject): ProjectSettingsData;
  /** Writes the overrides of one project; the hub follows the registry before this resolves. */
  updateProject(id: string, patch: unknown): Promise<Result<ProjectSettingsData>>;
}

export interface SettingsServiceOptions {
  readonly configFile: string;
  /** The registry's folder. */
  readonly dataDir: string;
  readonly live: LiveSettings;
  readonly hub: ProjectHub;
}

const RESTART_KEYS = ['host', 'port', 'projectRoots', 'controller.idleMinutes', 'controller.maxProcesses'];
const LIVE_KEYS = [
  ...['agent', 'piBin', 'provider', 'model', 'thinking', 'skillPath', 'envPassthrough', 'mcpServers'].map((key) => `controller.${key}`),
  ...['agent', 'provider', 'model', 'thinking', 'piBin', 'envPassthrough', 'timeoutMinutes'].map((key) => `reviewer.${key}`),
  ...['enabled', 'threshold', 'maxRounds', 'maxQuestions', 'autoAccept', 'operator'].map((key) => `review.${key}`),
  ...['agent', 'provider', 'model', 'thinking', 'piBin', 'envPassthrough', 'timeoutMinutes'].map((key) => `documentReviewer.${key}`),
];
const APPLY: Readonly<Record<string, SettingApply>> = Object.fromEntries([
  ...LIVE_KEYS.map((key): [string, SettingApply] => [key, 'live']),
  ...RESTART_KEYS.map((key): [string, SettingApply] => [key, 'restart']),
]);

/** Everything in these objects came from the config parsers, which copy known keys only; the access key and other top-level keys are never read here. */
function globalView(config: Config, started: Readonly<Record<string, string>>): SettingsData {
  const now = restartValues(config);
  return {
    host: config.host,
    port: config.port,
    projectRoots: config.projectRoots === undefined ? null : [...config.projectRoots],
    effectiveProjectRoots: [...effectiveProjectRoots(config)],
    controller: { ...config.controller },
    reviewer: { ...config.reviewer },
    review: { ...config.review },
    documentReviewer: { ...config.documentReviewer },
    defaults: {
      controller: { piBin: DEFAULT_PI_BIN, idleMinutes: DEFAULT_IDLE_MINUTES, maxProcesses: DEFAULT_MAX_PROCESSES },
      reviewer: { piBin: DEFAULT_PI_BIN, timeoutMinutes: DEFAULT_REVIEW_TIMEOUT_MINUTES },
      documentReviewer: { piBin: DEFAULT_PI_BIN, timeoutMinutes: DEFAULT_REVIEW_TIMEOUT_MINUTES },
      review: { enabled: false, threshold: DEFAULT_THRESHOLD, maxRounds: DEFAULT_MAX_ROUNDS, maxQuestions: DEFAULT_MAX_QUESTIONS, autoAccept: false },
    },
    apply: APPLY,
    restartPending: RESTART_KEYS.filter((key) => now[key] !== started[key]),
  };
}

/** Agent, provider, model and thinking as the parsers hand them out. */
interface Models {
  readonly agent?: AgentKind | undefined;
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
  readonly thinking?: string | undefined;
}

/** The sections a conversation or review reads now. */
interface InForce {
  readonly controller: Models | undefined;
  readonly reviewer: Models;
  readonly documentReviewer: Models;
  readonly review: ReviewConfig;
}

function inForce(live: LiveSettings): InForce {
  return { controller: live.controller(), reviewer: live.reviewConfig.reviewer, documentReviewer: live.documentConfig.documentReviewer, review: live.reviewConfig.review };
}

function modelOf(override: Models | undefined, base: Models | undefined): EffectiveModel {
  const pick = (key: Exclude<keyof Models, 'agent'>): string | null => override?.[key] ?? base?.[key] ?? null;
  return { agent: override?.agent ?? base?.agent ?? 'pi', provider: pick('provider'), model: pick('model'), thinking: pick('thinking') };
}

/** An override with no key is "follows the default". */
function setOrNull<T extends object>(value: T | undefined): T | null {
  return value === undefined || Object.values(value).every((item) => item === undefined) ? null : value;
}

function workersOf(project: HubProject): ProjectSettingsData['workers'] {
  if (!project.available) {
    return [];
  }
  return Object.entries(project.state.snapshot().workers).map(([name, info]) => ({ name, provider: info.provider, model: info.model }));
}

function projectView(project: HubProject, config: InForce): ProjectSettingsData {
  const { ref } = project;
  const review = resolveReview(config.review, ref.review ?? {});
  const models = (override: ModelOverride | undefined): ModelOverride | null => setOrNull(override);
  return {
    id: ref.id,
    name: ref.name,
    overrides: { controller: models(ref.controller), reviewer: models(ref.reviewer), review: setOrNull(ref.review), documentReviewer: models(ref.documentReviewer) },
    effective: {
      controller: modelOf(ref.controller, config.controller),
      reviewer: modelOf(ref.reviewer, config.reviewer),
      documentReviewer: modelOf(ref.documentReviewer, config.documentReviewer),
      review: { ...review, operator: review.operator ?? null },
    },
    available: project.available,
    workers: workersOf(project),
  };
}

const PROJECT_FIELDS = ['controller', 'reviewer', 'review', 'documentReviewer'] as const;
type ProjectField = (typeof PROJECT_FIELDS)[number];
const PROJECT_CODES: Readonly<Record<ProjectField, ErrorCode>> = {
  controller: 'SETTINGS_CONTROLLER_INVALID',
  reviewer: 'SETTINGS_REVIEWER_INVALID',
  review: 'SETTINGS_REVIEW_INVALID',
  documentReviewer: 'SETTINGS_DOCUMENT_REVIEWER_INVALID',
};
const PARSERS: Readonly<Record<ProjectField, (value: unknown) => object | undefined | Error>> = {
  controller: parseControllerOverride,
  reviewer: parseReviewerOverride,
  review: parseReviewConfig,
  documentReviewer: (value) => parseReviewerOverride(value, 'documentReviewer'),
};

function isProjectField(key: string): key is ProjectField {
  return PROJECT_FIELDS.some((field) => field === key);
}

/** The registry patch for a request body, every field validated by the daemon's own parsers; the first problem is the refusal. */
function projectPatch(ref: ProjectRef, body: unknown): Result<OverridePatch> {
  if (!isRecord(body) || Object.keys(body).length === 0) {
    return fail('INVALID_BODY', `Send an object with at least one of ${PROJECT_FIELDS.join(', ')}.`);
  }
  const unknown = Object.keys(body).find((key) => !isProjectField(key));
  if (unknown !== undefined) {
    return fail('SETTINGS_UNKNOWN_FIELD', `"${unknown}" cannot be set here. Settable: ${PROJECT_FIELDS.join(', ')}.`);
  }
  const patch: Partial<Record<ProjectField, object | undefined>> = {};
  for (const field of PROJECT_FIELDS.filter((name) => Object.hasOwn(body, name))) {
    const merged = mergeSection(ref[field], body[field]);
    const parsed = merged instanceof Error ? merged : PARSERS[field](merged);
    if (parsed instanceof Error) {
      return fail(PROJECT_CODES[field], parsed.message);
    }
    patch[field] = parsed;
  }
  return ok(patch);
}

export function createSettingsService(options: SettingsServiceOptions): SettingsService {
  const { configFile, live, hub } = options;
  return {
    global() {
      const config = readSavedConfig(configFile);
      return config.ok ? ok(globalView(config.value, live.startup())) : config;
    },
    updateGlobal(patch) {
      const written = patchConfigFile(configFile, patch);
      if (!written.ok) {
        return written;
      }
      live.apply(written.value);
      return ok(globalView(written.value, live.startup()));
    },
    project: (project) => projectView(project, inForce(live)),
    async updateProject(id, patch) {
      const found = hub.get(id);
      if (found === undefined) {
        return fail('PROJECT_NOT_FOUND', 'No registered project has that id.');
      }
      const prepared = projectPatch(found.ref, patch);
      if (!prepared.ok) {
        return prepared;
      }
      const wrote = writeProjectOverrides(options.dataDir, id, prepared.value);
      if (!wrote.ok) {
        return wrote;
      }
      await hub.reload();
      return ok(projectView(hub.get(id) ?? found, inForce(live)));
    },
  };
}
