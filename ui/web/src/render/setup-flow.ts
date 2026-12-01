import type { PiModelsData, SetupInspection, SetupOptionsData } from '../../../src/api/contract.js';
import * as api from '../api.js';
import type { Reply } from '../api.js';
import { commandBlock, el, mono } from '../dom.js';
import { shellQuote } from '../format.js';
import { projectPath } from '../routes.js';
import { describeFailure, STEPS, stepOf, toneOf } from '../setup-model.js';
import { createWorkerForm, type WorkerForm } from './setup-worker.js';

export interface SetupFlow {
  readonly root: HTMLElement;
  /** Begins again; with a path it checks that folder at once. */
  start(path: string | null): void;
}

export interface FlowActions {
  readonly navigate: (path: string) => void;
}

const PATH_ID = 'setup-path';

interface ActionOptions {
  readonly primary?: boolean;
  readonly autofocus?: boolean;
}

/** The walk from a folder path to a registered project. Every change is a button the operator presses. */
class Flow implements SetupFlow {
  readonly root = el('section', { class: 'panel setup', 'aria-label': 'Add a project' });
  private readonly steps = el('ol', { class: 'steps' });
  private readonly body = el('div', { class: 'setup-body', 'aria-live': 'polite' });
  private readonly input = el('input', { id: PATH_ID, name: 'path', type: 'text', autocomplete: 'off', spellcheck: 'false', required: '', 'aria-describedby': `${PATH_ID}-help` });
  private inspection: SetupInspection | null = null;
  private options: SetupOptionsData | null | undefined;
  private pi: PiModelsData | null = null;
  private worker: WorkerForm | undefined;
  private name = '';
  private error = '';
  private busy = false;
  private touched = false;

  constructor(private readonly actions: FlowActions) {
    this.root.append(this.steps, this.body);
    this.input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void this.check();
      }
    });
    this.render();
  }

  start(path: string | null): void {
    this.inspection = null;
    this.options = undefined;
    this.pi = null;
    this.worker = undefined;
    this.error = '';
    this.touched = false;
    this.input.value = path ?? '';
    this.render();
    if (path !== null) {
      void this.check();
    }
  }

  private render(): void {
    this.steps.replaceChildren(...STEPS.map((step, index) => this.stepItem(step, index)));
    this.body.replaceChildren(...this.panels());
    if (this.touched) {
      this.body.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    }
  }

  private stepItem(step: string, index: number): HTMLElement {
    const at = stepOf(this.inspection);
    const attrs = index === at ? { class: 'step is-current', 'aria-current': 'step' } : { class: index < at ? 'step is-done' : 'step' };
    return el('li', attrs, `${String(index + 1)}. ${step}`);
  }

  private panels(): Node[] {
    const found = this.inspection;
    if (found === null) {
      return [this.pathForm()];
    }
    return [this.pathSummary(found), this.found(found), ...this.actionsFor(found), this.errorLine()];
  }

  private errorLine(): HTMLElement {
    return el('p', { class: 'field-error', role: 'alert' }, this.error);
  }

  private pathForm(): HTMLElement {
    const form = el(
      'form',
      { class: 'setup-form' },
      el('label', { for: PATH_ID, class: 'field-label' }, 'Folder on the daemon’s machine'),
      this.input,
      el('p', { id: `${PATH_ID}-help`, class: 'muted help' }, 'An absolute path, for example /home/you/code/my-app. Nothing changes until you confirm a step.'),
      this.errorLine(),
      this.button('Check folder', () => this.check(), { primary: true }),
    );
    form.addEventListener('submit', (event) => {
      event.preventDefault();
    });
    return form;
  }

  private pathSummary(found: SetupInspection): HTMLElement {
    const change = this.button('Change path', async () => {
      this.inspection = null;
      this.error = '';
      this.render();
      return Promise.resolve();
    });
    return el('p', { class: 'setup-path' }, el('span', { class: 'muted' }, 'Folder '), mono(found.path), ' ', change);
  }

  private found(found: SetupInspection): HTMLElement {
    const id = found.projectId;
    return el(
      'div',
      { class: `found found-${toneOf(found.state)}` },
      el('p', {}, found.message),
      id !== null && found.state !== 'registered' && el('p', { class: 'muted' }, `It is already registered (id ${id}); this repairs it.`),
      found.code !== null && el('p', {}, mono(found.code, 'muted')),
    );
  }

  private button(text: string, run: () => Promise<void>, options: ActionOptions = {}): HTMLButtonElement {
    const attrs = { type: 'button', class: options.primary === true ? 'button primary' : 'button', ...(options.autofocus === true ? { 'data-autofocus': '' } : {}) };
    const button = el('button', attrs, text);
    button.disabled = this.busy;
    button.addEventListener('click', () => void run());
    return button;
  }

  private actionsFor(found: SetupInspection): Node[] {
    switch (found.state) {
      case 'missing':
        return [el('p', { class: 'muted' }, 'This makes the folder and runs git init in it. Nothing else is created.'), this.button('Create folder and git repository', () => this.create(found, { createDirectory: true, gitInit: true }), { primary: true, autofocus: true })];
      case 'no_git':
        return [this.button('Run git init', () => this.create(found, { gitInit: true }), { primary: true, autofocus: true })];
      case 'not_initialised':
        return this.initActions(found);
      case 'config_invalid':
        return [commandBlock(`tinysdd --project ${shellQuote(found.path)} config validate`, 'check the TinySDD config'), this.button('Check again', () => this.check(), { primary: true, autofocus: true })];
      case 'ready':
        return this.registerActions(found);
      case 'registered':
        return [el('a', { class: 'button primary', href: projectPath(found.projectId ?? ''), 'data-autofocus': '' }, 'Open project')];
      case 'outside_roots':
      case 'not_a_directory':
        return [];
    }
  }

  private initActions(found: SetupInspection): Node[] {
    if (this.options === undefined) {
      return [el('p', { class: 'muted' }, 'Loading model profiles and Pi’s model list…')];
    }
    this.worker ??= createWorkerForm(this.options, this.pi);
    const worker = this.worker;
    const submit = this.button('Initialise project', () => this.initialise(found, worker), { primary: true });
    return [worker.root, submit];
  }

  private registerActions(found: SetupInspection): Node[] {
    if (this.name === '') {
      this.name = found.suggestedName;
    }
    const name = el('input', { id: 'setup-name', type: 'text', value: this.name, autocomplete: 'off' });
    name.addEventListener('input', () => {
      this.name = name.value;
    });
    return [
      el('div', { class: 'setup-field' }, el('label', { for: 'setup-name', class: 'field-label' }, 'Project name'), name),
      this.button('Register project', () => this.register(found), { primary: true, autofocus: true }),
    ];
  }

  private async run<T>(call: () => Promise<Reply<T>>, onOk: (value: T) => void): Promise<void> {
    this.busy = true;
    this.touched = true;
    this.error = '';
    this.render();
    const reply = await call();
    this.busy = false;
    if (reply.ok) {
      onOk(reply.data);
    } else {
      this.error = describeFailure(reply.error);
    }
    this.render();
  }

  private check(): Promise<void> {
    const path = this.input.value.trim();
    if (path === '') {
      this.error = 'Enter the path of a folder.';
      this.render();
      return Promise.resolve();
    }
    return this.run(() => api.setupInspect(path), (found) => {
      this.name = '';
      this.show(found);
    });
  }

  private create(found: SetupInspection, what: { readonly createDirectory?: boolean; readonly gitInit?: boolean }): Promise<void> {
    return this.run(() => api.setupCreate(found.path, what), (next) => {
      this.show(next);
    });
  }

  /** Takes a new state of the folder; the model profiles load once, when init is the next step. */
  private show(found: SetupInspection): void {
    this.inspection = found;
    if (found.state === 'not_initialised' && this.options === undefined) {
      void this.loadOptions(found.path);
    }
  }

  private async loadOptions(path: string): Promise<void> {
    const [reply, models] = await Promise.all([api.setupOptions(path), api.getPiModels()]);
    this.pi = models.ok ? models.data : null;
    this.options = reply.ok ? reply.data : null;
    this.error = reply.ok ? '' : describeFailure(reply.error);
    this.render();
  }

  private initialise(found: SetupInspection, worker: WorkerForm): Promise<void> {
    const choice = worker.choice();
    if (typeof choice === 'string') {
      this.error = choice;
      this.render();
      return Promise.resolve();
    }
    return this.run(() => api.setupInit(found.path, choice), (done) => {
      this.show(done.inspection);
    });
  }

  private register(found: SetupInspection): Promise<void> {
    return this.run(() => api.setupRegister(found.path, this.name.trim()), (done) => {
      this.actions.navigate(projectPath(done.project.id));
    });
  }
}

export function createSetupFlow(actions: FlowActions): SetupFlow {
  return new Flow(actions);
}
