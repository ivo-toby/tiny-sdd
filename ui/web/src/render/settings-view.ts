import type { ProjectSettingsData, SettingsData } from '../../../src/api/settings-contract.js';
import { el, mono } from '../dom.js';
import { Region } from '../region.js';
import { saveSettings } from '../settings-controller.js';
import { appliedOf, confirmation, globalDraft, projectDraft, restartNotice, type Draft, type Patch, type Scope } from '../settings-model.js';
import { settings } from '../settings-store.js';
import type { State } from '../store.js';
import { projectName } from './breadcrumb.js';
import { createScopeForm, type ScopeForm } from './settings-form.js';
import { createMcpCard } from './settings-mcp.js';
import { createWorkersPanel, type WorkersPanel } from './settings-workers.js';

export interface SettingsView {
  readonly root: HTMLElement;
  update(state: State): void;
}

interface Shown {
  readonly form: ScopeForm;
  readonly globalVersion: number;
  readonly projectVersion: number;
  readonly projectId: string | null;
}

const INTRO: Readonly<Record<Scope, string>> = {
  global: 'These are the defaults for all projects. A project can set its own models and rules on its own Settings page. Groups marked "applies at once" change as soon as you act; the other fields need Save.',
  project: 'The workers and the settings of this project. A field marked "default" follows the setting for all projects; set a value to make it this project\'s own.',
};

function problemNode(code: string, message: string): HTMLElement {
  return el('div', { class: 'panel' }, el('p', { class: 'file-error' }, `${message} `, mono(code, 'muted')));
}

function savedDraft(which: Scope, global: SettingsData, project: ProjectSettingsData | null): Draft {
  return which === 'global' || project === null ? globalDraft(global) : projectDraft(project);
}

/**
 * The settings of the daemon and, with a project open, of that project. Each scope has its own form with its own unsaved
 * text; a form is rebuilt only when its saved data changed, never because the page redrew.
 */
class SettingsPanel implements SettingsView {
  readonly root: HTMLElement;
  private readonly forms: Partial<Record<Scope, Shown>> = {};
  private readonly switchBox = el('div', { class: 'scope-switch mono', role: 'group', 'aria-label': 'Scope' });
  private readonly intro = el('p', { class: 'hint settings-intro' });
  private readonly notice = el('p', { class: 'settings-notice', role: 'status' });
  private readonly problems = new Region(el('div', { class: 'settings-problems' }));
  private readonly slots: Record<Scope, HTMLElement> = { global: el('div', { class: 'settings-slot' }), project: el('div', { class: 'settings-slot' }) };
  private readonly workerSlot = el('div', { class: 'worker-slot' });
  private readonly mcp = createMcpCard();
  private workers: WorkersPanel | undefined;
  private scope: Scope;
  private drawnLabel: string | undefined;

  constructor(private readonly mode: Scope) {
    this.scope = mode === 'global' ? 'global' : 'project';
    const head = el('div', { class: 'view-head settings-head' }, el('h1', { class: 'view-title' }, 'Settings'), el('span', { class: 'settings-spacer' }), mode === 'global' ? null : this.switchBox);
    const back = mode === 'global' ? el('p', {}, el('a', { href: '/' }, 'Back to the project list')) : null;
    const kind = mode === 'global' ? 'page-section settings-page view' : 'view settings-view';
    this.root = el(mode === 'global' ? 'section' : 'div', { class: kind }, head, this.intro, this.notice, this.problems.root, this.workerSlot, this.slots.global, this.slots.project, back);
  }

  update(state: State): void {
    const { route } = state;
    const here = this.mode === 'global' ? route.name === 'settings' : route.name === 'project' && route.view === 'settings';
    if (!here) {
      return;
    }
    if (this.mode === 'project' && route.name === 'project') {
      this.drawSwitch(settings.project?.name ?? projectName(state, route.projectId));
    }
    this.syncGlobal();
    this.syncProject();
    this.syncWorkers();
    if (state.authed === true) {
      this.mcp.load();
    }
    this.show();
    this.drawNotices();
  }

  private place(which: Scope, shown: Shown): void {
    this.forms[which] = shown;
    this.slots[which].replaceChildren(shown.form.root);
  }

  private async save(which: Scope, patch: Patch): Promise<void> {
    const result = await saveSettings(which, patch.body);
    const current = this.forms[which]?.form;
    if (result.ok) {
      current?.status(confirmation(appliedOf(which, patch.changed, settings.global?.apply ?? {})), 'ok');
    } else {
      current?.status(`Not saved. ${result.error.message}`, 'bad');
      current?.refuse(result.error.code, result.error.message);
    }
  }

  private openProject(): ProjectSettingsData | null {
    return this.mode === 'project' && settings.project?.id === settings.projectFor ? settings.project : null;
  }

  private rebuild(which: Scope, carried: Draft | null): void {
    const { global } = settings;
    const project = this.openProject();
    if (global === null || !settings.piReady || (which === 'project' && project === null)) {
      return;
    }
    const saved = savedDraft(which, global, project);
    const form = createScopeForm({
      scope: which,
      global,
      project,
      saved,
      initial: carried ?? saved,
      pi: settings.pi,
      ...(which === 'global' ? { liveGroup: this.mcp.root } : {}),
      onEdit: (dirty) => {
        settings.dirty[which] = dirty;
      },
      onSave: (patch) => this.save(which, patch),
      onDiscard: () => {
        settings.dirty[which] = false;
        this.rebuild(which, null);
      },
    });
    settings.dirty[which] = carried !== null && form.dirty();
    this.place(which, { form, globalVersion: settings.globalVersion, projectVersion: settings.projectVersion, projectId: project?.id ?? null });
  }

  private syncGlobal(): void {
    const shown = this.forms.global;
    if (settings.global !== null && shown?.globalVersion !== settings.globalVersion) {
      this.rebuild('global', null);
    }
  }

  private syncProject(): void {
    if (this.mode !== 'project') {
      return;
    }
    const wanted = this.openProject();
    const shown = this.forms.project;
    if (wanted === null) {
      delete this.forms.project;
      this.slots.project.replaceChildren();
    } else if (shown?.projectVersion !== settings.projectVersion || shown.projectId !== wanted.id) {
      this.rebuild('project', null);
    } else if (shown.globalVersion !== settings.globalVersion) {
      this.rebuild('project', shown.form.dirty() ? shown.form.draft() : null);
    }
  }

  private syncWorkers(): void {
    if (this.mode !== 'project' || !settings.piReady) {
      return;
    }
    if (this.workers === undefined) {
      this.workers = createWorkersPanel(settings.pi);
      this.workerSlot.replaceChildren(this.workers.root);
    }
    this.workers.update();
  }

  private drawSwitch(projectLabel: string): void {
    if (projectLabel === this.drawnLabel) {
      return;
    }
    this.drawnLabel = projectLabel;
    const choices: readonly [Scope, string][] = [['global', 'all projects'], ['project', projectLabel]];
    this.switchBox.replaceChildren(
      ...choices.map(([which, text]) => {
        const button = el('button', { type: 'button', class: 'seg-button', 'data-scope': which }, text);
        button.addEventListener('click', () => {
          this.scope = which;
          this.show();
        });
        return button;
      }),
    );
  }

  private show(): void {
    this.slots.global.hidden = this.scope !== 'global';
    this.slots.project.hidden = this.mode !== 'project' || this.scope !== 'project';
    this.workerSlot.hidden = this.mode !== 'project' || this.scope !== 'project';
    this.intro.replaceChildren(INTRO[this.scope]);
    for (const button of this.switchBox.children) {
      button.setAttribute('aria-pressed', String(button.getAttribute('data-scope') === this.scope));
    }
  }

  private drawNotices(): void {
    const pending = settings.global === null ? null : restartNotice(settings.global.restartPending);
    this.notice.hidden = pending === null;
    this.notice.replaceChildren(pending ?? '');
    const errors = [this.mode === 'project' ? settings.projectError : null, settings.globalError].filter((error) => error !== null);
    const loading = (settings.global === null && settings.globalError === null) || !settings.piReady;
    this.problems.set([errors.map((error) => [error.code, error.message]), loading], () => [
      ...errors.map((error) => problemNode(error.code, error.message)),
      ...(loading ? [el('p', { class: 'muted' }, 'Loading settings…')] : []),
    ]);
  }
}

export function createSettingsView(mode: Scope): SettingsView {
  return new SettingsPanel(mode);
}
