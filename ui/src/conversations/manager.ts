import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ConversationAbortData, ConversationData, ConversationSendData, ConversationStep, ConversationSummary } from '../api/conversation-contract.js';
import { describeError, fail, ok, type Result } from '../result.js';
import type { HarnessFactory, HarnessStartOptions } from './harness.js';
import { writeStepPrompt } from './step-context.js';
import { CONVERSATION_ID, isSafeName, loadIndex, removeSessionFile, saveIndex, sessionFileFor, type StoredConversation } from './index-store.js';
import { cap, MAX_MESSAGE_CHARS, MAX_TITLE_CHARS } from './limits.js';
import { LiveConversation, type Listener } from './live-conversation.js';
import { createAgentHarnessFactory } from './harness-factory.js';
import { checkSkillPath, controllerEnv, DEFAULT_IDLE_MINUTES, DEFAULT_MAX_PROCESSES, resolveController, type ControllerConfig, type ControllerOverride, type EffectiveController } from './settings.js';
import type { Transcript } from './transcript.js';

/** What the manager needs to know about a project; the hub's `ref` fits. */
export interface ProjectInfo {
  readonly id: string;
  readonly path: string;
  readonly controller?: ControllerOverride;
}

export interface ManagerOptions {
  readonly dataDir: string;
  readonly controller: ControllerConfig | undefined;
  /** Read at every use instead of `controller`, so a saved setting applies to the next conversation. `maxProcesses` and `idleMinutes` are still read once, at start. */
  readonly controllerSource?: () => ControllerConfig | undefined;
  /** The system prompt addition shipped with the UI. */
  readonly promptFile: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly harness?: HarnessFactory;
  readonly idleMs?: number;
  readonly maxProcesses?: number;
  readonly now?: () => Date;
  /** Home directory for the default skill path. */
  readonly home?: string;
}

export interface Following {
  readonly replay: ReturnType<Transcript['replay']>;
  readonly unsubscribe: () => void;
}

/** The feature page a conversation is started from. */
export interface ConversationLink {
  readonly feature: string;
  readonly step: ConversationStep;
}

export interface ConversationManager {
  list(project: ProjectInfo): Result<ConversationSummary[]>;
  create(project: ProjectInfo, title?: string, link?: ConversationLink): Result<ConversationSummary>;
  open(project: ProjectInfo, id: string): Promise<Result<ConversationData>>;
  send(project: ProjectInfo, id: string, text: string): Promise<Result<ConversationSendData>>;
  abort(project: ProjectInfo, id: string): Promise<Result<ConversationAbortData>>;
  remove(project: ProjectInfo, id: string): Promise<Result<void>>;
  follow(project: ProjectInfo, id: string, after: number | undefined, listener: Listener): Result<Following>;
  /** Stops every agent process and ends every stream. */
  close(): Promise<void>;
}

const DEFAULT_TITLE = 'New conversation';
const MS_PER_MINUTE = 60_000;
const ID_BYTES = 6;
const PRIVATE_DIR_MODE = 0o700;

function notFound(id: string): Result<never> {
  return fail('CONVERSATION_NOT_FOUND', `This project has no conversation ${id}.`);
}

/** Why the history is missing: the agent did not start, or it started but could not read it. */
function historyProblem(live: LiveConversation, started: Result<void> | undefined): { readonly code: string; readonly message: string } | null {
  if (live.seeded) {
    return null;
  }
  if (started !== undefined && !started.ok) {
    return { code: started.error.code, message: started.error.message };
  }
  return live.historyError ?? { code: 'CONVERSATION_IO', message: 'The conversation history could not be loaded.' };
}

class Manager implements ConversationManager {
  private readonly lives = new Map<string, LiveConversation>();
  /** The newest project info per conversation, so a changed override applies at the next start. */
  private readonly projects = new Map<string, ProjectInfo>();
  private readonly factory: HarnessFactory;
  private readonly now: () => Date;
  private readonly env: Readonly<Record<string, string | undefined>>;
  private readonly maxProcesses: number;
  private readonly idleMs: number;
  private shut = false;

  constructor(private readonly options: ManagerOptions) {
    this.factory = options.harness ?? createAgentHarnessFactory();
    this.now = options.now ?? ((): Date => new Date());
    this.env = options.env ?? process.env;
    this.maxProcesses = options.maxProcesses ?? options.controller?.maxProcesses ?? DEFAULT_MAX_PROCESSES;
    this.idleMs = options.idleMs ?? (options.controller?.idleMinutes ?? DEFAULT_IDLE_MINUTES) * MS_PER_MINUTE;
  }

  list(project: ProjectInfo): Result<ConversationSummary[]> {
    const index = this.index(project);
    if (!index.ok) {
      return index;
    }
    const summaries = index.value.map((entry) => this.summary(project.id, entry));
    return ok(summaries.toSorted((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt)));
  }

  create(project: ProjectInfo, title?: string, link?: ConversationLink): Result<ConversationSummary> {
    const ready = this.check(project);
    if (!ready.ok) {
      return ready;
    }
    const index = this.index(project);
    if (!index.ok) {
      return index;
    }
    const id = `c-${randomBytes(ID_BYTES).toString('hex')}`;
    const stamp = this.now().toISOString();
    const named = (title ?? '').trim();
    const entry: StoredConversation = { id, title: cap(named === '' ? DEFAULT_TITLE : named, MAX_TITLE_CHARS).text, sessionFile: sessionFileFor(this.options.dataDir, project.id, id), createdAt: stamp, lastActivityAt: stamp, ...link };
    const saved = saveIndex(this.options.dataDir, project.id, [...index.value, entry]);
    return saved.ok ? ok(this.summary(project.id, entry)) : saved;
  }

  async open(project: ProjectInfo, id: string): Promise<Result<ConversationData>> {
    const found = this.find(project, id);
    if (!found.ok) {
      return found;
    }
    const { live, entry } = found.value;
    const started = live.seeded ? undefined : await live.ensureStarted();
    const { items, working, seq } = live.transcript.snapshot();
    const error = historyProblem(live, started);
    this.release(project.id, id);
    return ok({ conversation: this.summary(project.id, entry), items, working: working || live.busy, seq, historyError: error });
  }

  async send(project: ProjectInfo, id: string, text: string): Promise<Result<ConversationSendData>> {
    const trimmed = text.trim();
    if (trimmed === '' || trimmed.length > MAX_MESSAGE_CHARS) {
      return fail('INVALID_BODY', `A message must hold text and be at most ${String(MAX_MESSAGE_CHARS)} characters.`);
    }
    const found = this.find(project, id);
    if (!found.ok) {
      return found;
    }
    const sent = await found.value.live.send(trimmed);
    if (sent.ok && found.value.entry.title === DEFAULT_TITLE) {
      this.update(project.id, id, { title: cap(trimmed.split('\n')[0] ?? DEFAULT_TITLE, MAX_TITLE_CHARS).text });
    }
    this.release(project.id, id);
    return sent;
  }

  async abort(project: ProjectInfo, id: string): Promise<Result<ConversationAbortData>> {
    const found = this.find(project, id);
    if (!found.ok) {
      return found;
    }
    const aborted = await found.value.live.abort();
    return aborted.ok ? ok({ aborted: aborted.value }) : aborted;
  }

  async remove(project: ProjectInfo, id: string): Promise<Result<void>> {
    const found = this.find(project, id);
    if (!found.ok) {
      return found;
    }
    const { live, entry } = found.value;
    await live.stop();
    live.broadcast({ kind: 'closed', reason: 'deleted' });
    this.lives.delete(this.key(project.id, id));
    this.projects.delete(this.key(project.id, id));
    const index = this.index(project);
    if (!index.ok) {
      return index;
    }
    const saved = saveIndex(this.options.dataDir, project.id, index.value.filter((item) => item.id !== id));
    return saved.ok ? removeSessionFile(this.options.dataDir, project.id, entry.sessionFile) : saved;
  }

  follow(project: ProjectInfo, id: string, after: number | undefined, listener: Listener): Result<Following> {
    const found = this.find(project, id);
    if (!found.ok) {
      return found;
    }
    const { live } = found.value;
    const replay = live.transcript.replay(after);
    live.listeners.add(listener);
    return ok({
      replay,
      unsubscribe: () => {
        live.listeners.delete(listener);
        this.release(project.id, id);
      },
    });
  }

  async close(): Promise<void> {
    this.shut = true;
    const all = [...this.lives.values()];
    this.lives.clear();
    await Promise.all(
      all.map(async (live) => {
        await live.stop();
        live.broadcast({ kind: 'closed', reason: 'shutdown' });
      }),
    );
  }

  private key(projectId: string, id: string): string {
    return `${projectId}/${id}`;
  }

  private index(project: ProjectInfo): Result<StoredConversation[]> {
    return isSafeName(project.id) ? loadIndex(this.options.dataDir, project.id) : fail('PROJECT_NOT_FOUND', 'This project id cannot hold conversations.');
  }

  private summary(projectId: string, entry: StoredConversation): ConversationSummary {
    const live = this.lives.get(this.key(projectId, entry.id));
    const { id, title, createdAt, lastActivityAt } = entry;
    return { id, title, createdAt, lastActivityAt, feature: entry.feature ?? null, step: entry.step ?? null, running: live?.running === true, working: live?.busy === true };
  }

  /** The settings must be complete and the skill present; checked before anything is created or started. */
  private check(project: ProjectInfo): Result<EffectiveController> {
    const config = this.options.controllerSource === undefined ? this.options.controller : this.options.controllerSource();
    const settings = resolveController(config, project.controller, this.options.home);
    if (!settings.ok) {
      return settings;
    }
    const skill = checkSkillPath(settings.value.skillPath, config?.skillPath !== undefined);
    return skill.ok ? settings : skill;
  }

  private find(project: ProjectInfo, id: string): Result<{ live: LiveConversation; entry: StoredConversation }> {
    if (this.shut) {
      return fail('CONTROLLER_EXITED', 'The daemon is shutting down.');
    }
    if (!CONVERSATION_ID.test(id)) {
      return notFound(id);
    }
    const index = this.index(project);
    if (!index.ok) {
      return index;
    }
    const entry = index.value.find((item) => item.id === id);
    if (entry === undefined) {
      return notFound(id);
    }
    const key = this.key(project.id, id);
    this.projects.set(key, project);
    const live = this.lives.get(key) ?? this.createLive(project, entry);
    this.lives.set(key, live);
    return ok({ live, entry });
  }

  private createLive(project: ProjectInfo, entry: StoredConversation): LiveConversation {
    const live: LiveConversation = new LiveConversation({
      factory: this.factory,
      now: this.now,
      idleMs: this.idleMs,
      sessionFile: entry.sessionFile,
      prepare: () => this.prepare(this.projects.get(this.key(project.id, entry.id)) ?? project, entry, live),
      activity: () => {
        this.update(project.id, entry.id, {});
      },
      released: () => {
        this.release(project.id, entry.id);
      },
    });
    return live;
  }

  private prepare(project: ProjectInfo, entry: StoredConversation, self: LiveConversation): Result<HarnessStartOptions> {
    const settings = this.check(project);
    if (!settings.ok) {
      return settings;
    }
    const others = [...this.lives.values()].filter((live) => live !== self && live.hasProcess).length;
    if (others >= this.maxProcesses) {
      return fail('CONVERSATION_LIMIT', `${String(others)} controlling agents are running, the most "controller.maxProcesses" allows. Wait for one to go idle (after "controller.idleMinutes") or delete a conversation, then try again.`);
    }
    try {
      mkdirSync(dirname(entry.sessionFile), { recursive: true, mode: PRIVATE_DIR_MODE });
    } catch (error) {
      return fail('CONVERSATION_IO', `Cannot create the session folder for ${entry.sessionFile}: ${describeError(error)}`);
    }
    const prompt = entry.feature === undefined || entry.step === undefined ? ok(this.options.promptFile) : writeStepPrompt(this.options.promptFile, `${entry.sessionFile}.prompt.md`, entry.feature, entry.step);
    if (!prompt.ok) {
      return prompt;
    }
    return ok({ cwd: project.path, sessionFile: entry.sessionFile, settings: settings.value, promptFile: prompt.value, env: controllerEnv(this.env, settings.value.envPassthrough) });
  }

  /** Stamps the activity time and applies a change to the index entry; a failure is not fatal here. */
  private update(projectId: string, id: string, patch: { readonly title?: string }): void {
    const index = loadIndex(this.options.dataDir, projectId);
    if (!index.ok) {
      return;
    }
    const entries = index.value.map((item) => (item.id === id ? { ...item, ...patch, lastActivityAt: this.now().toISOString() } : item));
    saveIndex(this.options.dataDir, projectId, entries);
  }

  /** Forgets a record nobody listens to and no process serves; its history is read again from the agent when needed. */
  private release(projectId: string, id: string): void {
    const key = this.key(projectId, id);
    const live = this.lives.get(key);
    if (live?.listeners.size === 0 && !live.hasProcess && live.seeded && !live.transcript.isWorking) {
      this.lives.delete(key);
      this.projects.delete(key);
    }
  }
}

export function createConversationManager(options: ManagerOptions): ConversationManager {
  return new Manager(options);
}
