// The workers of the open project: one editor per worker, one for a new worker, and what the CLI said. Editors outlive redraws,
// so text typed into one is never lost; the panel only adds, removes and updates them when the stored workers change.
import type { PiModelsData } from '../../../src/api/contract.js';
import type { WorkersData } from '../../../src/api/settings-contract.js';
import type { Failure } from '../api.js';
import { el } from '../dom.js';
import { settings } from '../settings-store.js';
import { workers } from '../workers-store.js';
import { groupHead, HINT_CLASS } from './settings-fields.js';
import { WorkerEditor, type Tone } from './settings-worker-row.js';

const ABOUT = 'The worker writes the code of a task. Changes here apply at once; a running worker keeps its old setting until it starts again. An approval is never changed: it binds the name of the worker a task asks for, not its model.';
const UNAVAILABLE = 'The project cannot be read now, so its workers are not shown.';

export interface WorkersPanel {
  readonly root: HTMLElement;
  update(): void;
}

class Panel implements WorkersPanel {
  readonly root: HTMLElement;
  private readonly rows = new Map<string, WorkerEditor>();
  private readonly list = el('ul', { class: 'worker-rows' });
  private readonly notice = el('p', { class: 'settings-notice', role: 'status', hidden: '' });
  private readonly problem = el('p', { class: 'file-error', hidden: '' });
  private readonly catalogProblem = el('p', { class: HINT_CLASS, hidden: '' });
  private readonly empty = el('p', { class: 'muted', hidden: '' });
  private readonly status = el('p', { class: 'settings-status mono', role: 'status', 'aria-live': 'polite' });
  private readonly adder: WorkerEditor;
  private readonly addBox: HTMLElement;
  private shown = -1;
  private shownCatalog = -1;
  private shownFor: string | null = null;

  constructor(private readonly pi: PiModelsData | null) {
    this.adder = new WorkerEditor({ mode: 'add', idPrefix: 'worker-new', pi, announce: (text, tone) => { this.say(text, tone); } });
    const head = groupHead({ id: 'workers-title', title: 'Workers', about: ABOUT, live: true });
    this.addBox = el('div', { class: 'worker-add' }, el('h3', { class: 'worker-add-title' }, 'Add a worker'), this.adder.root);
    this.root = el('div', { class: 'settings-form worker-panel' }, el('section', { class: 'panel settings-card settings-live', 'aria-labelledby': 'workers-title', 'data-workers': '' }, head, this.notice, this.problem, this.catalogProblem, this.empty, this.list, this.status, this.addBox));
  }

  private say(text: string, tone: Tone): void {
    this.status.textContent = text;
    this.status.setAttribute('data-tone', tone);
  }

  update(): void {
    const { projectFor } = settings;
    const mine = workers.projectId === projectFor ? workers : null;
    const data = mine?.data ?? null;
    const error = mine?.error ?? null;
    this.drawProblem(error);
    this.drawCatalogProblem(mine);
    this.root.hidden = data === null && error === null;
    if (data !== null) {
      this.apply(data, projectFor);
    }
  }

  private apply(data: WorkersData, projectFor: string | null): void {
    const catalogChanged = this.shownCatalog !== workers.catalogVersion;
    if (this.changed(projectFor)) {
      this.shownCatalog = workers.catalogVersion;
      this.show(data);
      return;
    }
    if (catalogChanged) {
      this.shownCatalog = workers.catalogVersion;
      for (const row of this.rows.values()) {
        row.refreshCatalog();
      }
      this.adder.refreshCatalog();
    }
  }

  private drawCatalogProblem(mine: typeof workers | null): void {
    const message = mine?.profilesError?.message ?? mine?.profiles?.remote.message ?? null;
    this.catalogProblem.hidden = message === null;
    this.catalogProblem.textContent = message ?? '';
  }

  /** True when the stored workers differ from what the rows show; records what is shown now. */
  private changed(projectFor: string | null): boolean {
    if (this.shown === workers.version && this.shownFor === projectFor) {
      return false;
    }
    if (this.shownFor !== projectFor) {
      this.clearRows();
    }
    this.shown = workers.version;
    this.shownFor = projectFor;
    return true;
  }

  private drawProblem(error: Failure | null): void {
    this.problem.hidden = error === null;
    this.problem.textContent = error?.code === 'PROJECT_UNAVAILABLE' ? UNAVAILABLE : (error?.message ?? '');
  }

  private clearRows(): void {
    this.rows.clear();
    this.list.replaceChildren();
    this.status.replaceChildren();
  }

  private show(data: WorkersData): void {
    const { support } = data;
    this.notice.hidden = support.ok;
    this.notice.textContent = support.message ?? '';
    const names = data.workers.map((worker) => worker.name);
    for (const [name, row] of this.rows) {
      if (!names.includes(name)) {
        row.root.remove();
        this.rows.delete(name);
      }
    }
    for (const entry of data.workers) {
      const row = this.rows.get(entry.name) ?? this.addRow(entry.name);
      row.update(entry, support);
    }
    this.order(names);
    this.addBox.hidden = !support.ok;
    this.adder.update(null, support);
    this.empty.hidden = data.workers.length > 0;
    this.empty.textContent = data.workers.length > 0 ? '' : 'No worker is configured in this project yet.';
  }

  private addRow(name: string): WorkerEditor {
    const row = new WorkerEditor({ mode: 'edit', idPrefix: `worker-${name}`, pi: this.pi, announce: (text, tone) => { this.say(text, tone); } });
    this.rows.set(name, row);
    return row;
  }

  /** Moves a row only when the order differs, so the focus of the others stays. */
  private order(names: readonly string[]): void {
    const current = [...this.list.children];
    const wanted = names.flatMap((name) => this.rows.get(name)?.root ?? []);
    if (current.length !== wanted.length || current.some((node, index) => node !== wanted[index])) {
      this.list.replaceChildren(...wanted);
    }
  }
}

/** Built once Pi's lists are known, so no editor starts without them. */
export function createWorkersPanel(pi: PiModelsData | null): WorkersPanel {
  return new Panel(pi);
}
