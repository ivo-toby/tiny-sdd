// One worker as an editor: provider, model, the profile the CLI would use, Save, Make default and Remove. The editor owns its
// inputs, so unsaved text survives every redraw around it; the panel only tells it what is saved.
import type { PiModelsData } from '../../../src/api/contract.js';
import type { ProfileCatalogEntry, ProfileOptionsData, WorkerEntry, WorkerSupport } from '../../../src/api/settings-contract.js';
import { el } from '../dom.js';
import { workers } from '../workers-store.js';
import { dropWorker, lookupProfiles, makeDefault, saveWorker, type Done } from '../workers-controller.js';
import { buildBody, defaultMessage, draftOf, isChanged, launchNote, removedMessage, profileLine, readOnlyReason, refusalField, refusalText, savedMessage, typeLabel, type WorkerDraft, type WorkerField } from '../workers-model.js';
import { ERROR_CLASS, fieldBox, HINT_CLASS, type Box } from './settings-fields.js';
import { limitsProblem } from '../workers-limits.js';
import { WorkerKind } from './settings-worker-kind.js';
import { LimitsControls } from './settings-worker-limits.js';
import { createProfilePicker, type Picker } from './settings-worker-pickers.js';
import { ProfileForm } from './settings-profile-form.js';

export type Tone = 'ok' | 'bad';

export interface EditorOptions {
  /** `add` is the form for a new worker: it has a name field and one button. */
  readonly mode: 'edit' | 'add';
  readonly idPrefix: string;
  readonly pi: PiModelsData | null;
  /** The panel's own status line, for what outlives a row (a removed worker). */
  readonly announce: (text: string, tone: Tone) => void;
}

const LOOKUP_DEBOUNCE_MS = 300;
const CONFIRM_RESET_MS = 5000;
const NO_REASON: string | null = null;

function button(text: string, extra = 'button'): HTMLButtonElement {
  return el('button', { type: 'button', class: extra }, text);
}

export class WorkerEditor {
  readonly root: HTMLElement;
  private saved: WorkerEntry | null = null;
  private support: WorkerSupport = { ok: true, message: null, missing: [], limits: true, limitsMessage: null };
  private options: ProfileOptionsData | null = null;
  private lookupFailed = false;
  private sequence = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private armed: ReturnType<typeof setTimeout> | undefined;
  private readonly name: Picker | null;
  private readonly kind: WorkerKind;
  private readonly limits: LimitsControls;
  private readonly profile: ReturnType<typeof createProfilePicker>;
  private readonly profileForm: ProfileForm;
  private profileChosen = false;
  private readonly boxes = new Map<WorkerField, Box>();
  private readonly pickers = new Map<WorkerField, Picker>();
  private readonly title = el('span', { class: 'worker-name mono' });
  private readonly badges = el('span', { class: 'worker-badges' });
  private readonly note = el('p', { class: HINT_CLASS, role: 'status' });
  private readonly reason = el('p', { class: HINT_CLASS });
  private readonly summary = el('p', { class: 'worker-summary mono' });
  private readonly profileText = el('p', { class: 'worker-profile-line', 'aria-live': 'polite' });
  private readonly problem = el('p', { class: ERROR_CLASS, hidden: '' });
  private readonly save = el('button', { type: 'button', class: 'button primary', disabled: '' }, 'Save');
  private readonly discard = button('Discard');
  private readonly makeDefaultButton = button('Make default');
  private readonly removeButton = button('Remove');
  private readonly status = el('p', { class: 'settings-status mono', role: 'status', 'aria-live': 'polite' });
  private readonly controls: HTMLElement;

  constructor(private readonly config: EditorOptions) {
    const edited = (): void => {
      this.edited();
    };
    this.kind = new WorkerKind(config.idPrefix, config.pi, edited);
    this.limits = new LimitsControls(config.idPrefix, edited);
    this.profile = createProfilePicker(`${config.idPrefix}-profile`, () => { this.profileEdited(); }, () => { this.openProfileForm(); });
    this.profileForm = new ProfileForm({ idPrefix: config.idPrefix, onCreated: (id) => { this.profileCreated(id); } });
    this.name = config.mode === 'add' ? this.nameField(edited) : null;
    this.boxes.set('profile', this.profile.box);
    this.pickers.set('profile', this.profile);
    for (const [field, picker] of [['timeoutMinutes', this.limits.time], ['maxToolCalls', this.limits.calls]] as const) {
      this.boxes.set(field, picker.box);
      this.pickers.set(field, picker);
    }
    this.controls = el('div', { class: 'worker-controls' }, this.kind.node, this.profileText, this.profile.box.node, this.profileForm.root, this.limits.node, this.problem, this.actions());
    const head = el('div', { class: 'worker-head' }, this.name === null ? this.title : this.name.box.node, this.badges);
    this.root = el(config.mode === 'add' ? 'div' : 'li', { class: 'worker-row', ...(config.mode === 'edit' ? {} : { 'data-add': '' }) }, head, this.note, this.reason, this.summary, this.controls);
    this.wire();
    this.reset();
  }

  private nameField(onEdit: () => void): Picker {
    const input = el('input', { id: `${this.config.idPrefix}-name`, type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'for example coder' });
    input.addEventListener('input', onEdit);
    const picker: Picker = { box: fieldBox({ id: input.id, label: 'Worker name', control: input }), get: () => input.value, set: (value) => { input.value = value; }, focus: () => { input.focus(); } };
    this.boxes.set('name', picker.box);
    this.pickers.set('name', picker);
    return picker;
  }

  private actions(): HTMLElement {
    const add = this.config.mode === 'add';
    this.save.textContent = add ? 'Add worker' : 'Save';
    return el('div', { class: 'settings-actions' }, this.save, add ? null : this.discard, add ? null : this.makeDefaultButton, add ? null : this.removeButton, this.status);
  }

  private wire(): void {
    this.save.addEventListener('click', () => {
      void this.submit();
    });
    this.discard.addEventListener('click', () => {
      this.reset();
      this.edited();
    });
    this.makeDefaultButton.addEventListener('click', () => {
      void this.settle(makeDefault(this.saved?.name ?? ''), defaultMessage);
    });
    this.removeButton.addEventListener('click', () => {
      this.confirmRemove();
    });
    this.removeButton.addEventListener('blur', () => {
      this.disarm();
    });
  }

  /** The panel tells the editor what is saved now; unsaved text is never replaced. */
  update(entry: WorkerEntry | null, support: WorkerSupport): void {
    // A row that has just been made has nothing typed yet; its blank draft must not count as a change from the worker it now shows.
    const fresh = this.saved === null && entry !== null;
    this.saved = entry;
    this.support = support;
    if (fresh || !this.dirty()) {
      this.reset();
    }
    this.draw();
  }

  dirty(): boolean {
    return isChanged(this.saved, this.draft()) || (this.name !== null && this.name.get().trim() !== '');
  }

  /** A new profile catalog arrived: redraw the profile line and picker without touching the saved row or its status. */
  refreshCatalog(): void {
    this.drawProfile();
  }

  private draft(): WorkerDraft {
    return { ...this.kind.get(), ...this.limits.get(), profile: this.profile.get() };
  }

  private reset(): void {
    const draft = draftOf(this.saved);
    this.kind.reset(draft);
    this.name?.set('');
    this.profile.set(draft.profile);
    this.profileChosen = false;
    this.profileForm.close();
    this.limits.reset(draft);
    this.options = null;
    this.clearErrors();
  }

  private clearErrors(): void {
    [...this.boxes.values(), ...this.kind.boxes()].forEach((box) => {
      box.showError(null);
    });
    this.problem.hidden = true;
    this.status.replaceChildren();
  }

  private profileEdited(): void { this.profileChosen = true; this.edited(); }

  private openProfileForm(): void { this.profileForm.open(this.kind.get().model.trim()); }

  private profileCreated(id: string): void { this.profile.set(id); this.profileChosen = true; this.edited(); }

  private edited(): void {
    const model = this.kind.get().model.trim();
    if (this.saved !== null && model !== this.saved.model && !this.profileChosen) {
      this.profile.set('');
    }
    this.clearErrors();
    this.lookup();
    this.draw();
  }

  private lookup(): void {
    clearTimeout(this.timer);
    const model = this.kind.get().model.trim();
    if (model === '' || model === this.saved?.model || this.options?.model === model) {
      this.lookupFailed = false;
      return;
    }
    const mine = (this.sequence += 1);
    this.timer = setTimeout(() => {
      void lookupProfiles(model).then((done) => {
        if (mine === this.sequence) {
          this.options = done.ok ? done.value : null;
          this.lookupFailed = !done.ok;
          this.draw();
        }
      });
    }, LOOKUP_DEBOUNCE_MS);
  }

  private draw(): void {
    const { saved, support } = this;
    const reason = this.reasonFor(saved, support);
    this.controls.hidden = reason !== null;
    this.summary.hidden = reason === null || saved === null;
    // An old CLI is explained once, by the panel; a row says only why it alone cannot be changed.
    const own = support.ok ? reason : null;
    this.reason.hidden = own === null;
    this.reason.textContent = own ?? '';
    this.drawHead(saved);
    this.drawProfile();
    this.limits.show(saved, support);
    this.save.disabled = !this.dirty();
    this.discard.disabled = !this.dirty();
  }

  private reasonFor(saved: WorkerEntry | null, support: WorkerSupport): string | null {
    if (saved !== null) {
      return readOnlyReason(saved, support.ok, support.message);
    }
    return support.ok ? NO_REASON : support.message;
  }

  private drawHead(saved: WorkerEntry | null): void {
    if (saved === null) {
      this.note.hidden = true;
      return;
    }
    const note = launchNote(saved);
    this.title.textContent = saved.name;
    this.badges.replaceChildren(el('span', { class: 'worker-badge worker-type mono' }, typeLabel(saved.type)), ...(saved.isDefault ? [el('span', { class: 'worker-badge mono' }, 'default')] : []), ...(saved.source === 'config.local.json' ? [el('span', { class: 'worker-badge mono' }, 'config.local.json')] : []));
    this.root.setAttribute('data-worker', saved.name);
    this.note.hidden = note === null;
    this.note.textContent = note ?? '';
    this.makeDefaultButton.hidden = saved.isDefault;
    this.summary.textContent = `${typeLabel(saved.type)} · ${saved.provider} · ${saved.model} · ${saved.profile === null ? 'no profile' : `${saved.profile.id} (${saved.profile.state})`}`;
  }

  private catalogEntries(): ProfileCatalogEntry[] {
    const model = this.kind.get().model.trim();
    const rank = (entry: ProfileCatalogEntry): string => {
      if (entry.route === model && model !== '') {
        return '0';
      }
      return entry.route === null ? '1' : '2';
    };
    return [...(workers.profiles?.profiles ?? [])]
      .filter((entry) => !entry.conflict)
      .sort((left, right) => (rank(left) === rank(right) ? left.id.localeCompare(right.id) : rank(left).localeCompare(rank(right))));
  }

  private drawProfile(): void {
    const line = profileLine({ saved: this.saved, draft: this.draft(), options: this.options, catalog: workers.profiles });
    const failed = this.lookupFailed && line.state === 'unknown';
    this.profileText.textContent = failed ? 'The CLI could not say which profile fits this model. Saving asks it again and shows what it says.' : line.text;
    this.profileText.setAttribute('data-state', failed ? 'unknown' : line.state);
    this.profile.show(this.catalogEntries(), this.draft().profile);
  }

  private async submit(): Promise<void> {
    const name = this.name === null ? (this.saved?.name ?? '') : this.name.get().trim();
    const body = buildBody(this.saved, this.draft());
    const wrong = name === '' ? { field: 'name' as const, message: 'Give the worker a name.' } : limitsProblem(this.saved, this.draft());
    if (wrong !== null) {
      this.refuse(wrong.field, wrong.message);
      return;
    }
    this.save.disabled = true;
    this.status.replaceChildren('Saving…');
    const done = await saveWorker(name, body);
    if (done.ok) {
      this.afterSave(savedMessage(done.value));
    } else {
      this.refuse(refusalField(done.error), refusalText(done.error));
    }
    this.save.disabled = !this.dirty();
  }

  private afterSave(message: string): void {
    if (this.name !== null) {
      this.reset();
    }
    this.status.replaceChildren(message);
    this.status.setAttribute('data-tone', 'ok');
  }

  /** The refusal goes next to the field it is about; one that names none goes to the row. */
  private refuse(field: WorkerField, message: string): void {
    this.status.replaceChildren('Not saved.');
    this.status.setAttribute('data-tone', 'bad');
    const box = this.boxes.get(field) ?? this.kind.picker(field)?.box;
    if (field === 'timeoutMinutes' || field === 'maxToolCalls') {
      this.limits.open();
    }
    if (box === undefined) {
      this.problem.hidden = false;
      this.problem.textContent = message;
      return;
    }
    box.showError(message);
    (this.pickers.get(field) ?? this.kind.picker(field))?.focus();
  }

  private async settle(pending: Promise<Done<string>>, success: (name: string) => string): Promise<void> {
    this.clearErrors();
    const done = await pending;
    if (done.ok) {
      this.config.announce(success(done.value), 'ok');
    } else {
      this.refuse(refusalField(done.error), refusalText(done.error));
    }
  }

  private confirmRemove(): void {
    if (this.armed === undefined) {
      this.removeButton.textContent = 'Click again to remove';
      this.armed = setTimeout(() => {
        this.disarm();
      }, CONFIRM_RESET_MS);
      return;
    }
    this.disarm();
    const name = this.saved?.name ?? '';
    void this.settle(dropWorker(name), removedMessage);
  }

  private disarm(): void {
    clearTimeout(this.armed);
    this.armed = undefined;
    this.removeButton.textContent = 'Remove';
  }
}
