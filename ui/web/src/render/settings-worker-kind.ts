// The controls that depend on what runs the worker: its type, the config file of an OpenCode worker, and the provider and model
// pickers of that type (Pi's lists, or names read from the OpenCode file). Both sets keep their text, so switching the type back
// and forth loses nothing; the shown provider and model are carried over to the other set when the type changes.
import type { PiModelsData } from '../../../src/api/contract.js';
import { el } from '../dom.js';
import type { WorkerDraft, WorkerField, WorkerType } from '../workers-model.js';
import type { Box } from './settings-fields.js';
import { OpenCodeControls } from './settings-worker-opencode.js';
import { createPair, createTypePicker, type Picker, type TypePicker } from './settings-worker-pickers.js';

export type KindDraft = Pick<WorkerDraft, 'type' | 'opencodeConfig' | 'provider' | 'model'>;

export class WorkerKind {
  readonly node: HTMLElement;
  private readonly type: TypePicker;
  private readonly oc: OpenCodeControls;
  private readonly pi: ReturnType<typeof createPair>;
  private readonly piNode: HTMLElement;
  // Only the controls of the shown type are in the page, so a label such as Provider names exactly one field.
  private readonly slot = el('div', { class: 'worker-kind-slot' });
  private active: WorkerType = 'pi';

  constructor(idPrefix: string, pi: PiModelsData | null, onEdit: () => void) {
    this.type = createTypePicker(`${idPrefix}-type`, () => {
      this.switchTo(this.type.typeNow());
      onEdit();
    });
    this.pi = createPair({ idPrefix, pi, onEdit });
    this.oc = new OpenCodeControls(idPrefix, onEdit);
    this.piNode = el('div', { class: 'worker-pi' }, el('div', { class: 'sfield-row' }, this.pi.provider.box.node, this.pi.model.box.node), this.pi.note);
    this.node = el('div', { class: 'worker-kind' }, this.type.box.node, this.slot);
    this.layout();
  }

  private pair(type: WorkerType): { readonly provider: Picker; readonly model: Picker } {
    return type === 'opencode' ? this.oc : this.pi;
  }

  private layout(): void {
    this.slot.replaceChildren(this.active === 'opencode' ? this.oc.node : this.piNode);
  }

  private switchTo(type: WorkerType): void {
    const from = this.pair(this.active);
    const to = this.pair(type);
    to.provider.set(from.provider.get());
    to.model.set(from.model.get());
    this.active = type;
    this.layout();
  }

  get(): KindDraft {
    const { provider, model } = this.pair(this.active);
    return { type: this.active, opencodeConfig: this.oc.path.get(), provider: provider.get(), model: model.get() };
  }

  /** Puts the saved (or blank) values into both sets of controls. */
  reset(draft: KindDraft): void {
    this.type.set(draft.type);
    this.active = draft.type;
    for (const pair of [this.pi, this.oc]) {
      pair.provider.set(draft.provider);
      pair.model.set(draft.model);
    }
    this.oc.setPath(draft.opencodeConfig);
    this.layout();
  }

  picker(field: WorkerField): Picker | undefined {
    const active = this.pair(this.active);
    const own: Partial<Record<WorkerField, Picker>> = { type: this.type, opencodeConfig: this.oc.path, provider: active.provider, model: active.model };
    return own[field];
  }

  boxes(): Box[] {
    return [this.type.box, this.oc.path.box, this.pi.provider.box, this.pi.model.box, this.oc.provider.box, this.oc.model.box];
  }
}
