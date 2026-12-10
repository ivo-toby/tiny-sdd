// The run limits of one worker: the time one run may take (whole minutes) and the number of tool calls. A group that is closed
// until wanted; its line says what applies now. With a CLI that cannot set them, the fields show what applies and stay disabled.
import type { WorkerEntry, WorkerSupport } from '../../../src/api/settings-contract.js';
import { el } from '../dom.js';
import { CALLS_HELP, DEFAULT_TIMEOUT_MS, DEFAULT_TOOL_CALLS, limitsSummary, minutesText, placeholderOf, TIME_HELP, type LimitField, type LimitsDraft } from '../workers-limits.js';
import { fieldBox, HINT_CLASS, type Box } from './settings-fields.js';
import type { Picker } from './settings-worker-pickers.js';

function numberField(id: string, label: string, help: string, onEdit: () => void): { readonly picker: Picker; readonly input: HTMLInputElement } {
  const input = el('input', { id, type: 'number', min: '1', step: '1', inputmode: 'numeric', autocomplete: 'off' });
  input.addEventListener('input', onEdit);
  const box = fieldBox({ id, label, control: input, hints: [el('p', { class: HINT_CLASS }, help)] });
  return { picker: { box, get: () => input.value, set: (value) => { input.value = value; }, focus: () => { input.focus(); } }, input };
}

export class LimitsControls {
  readonly node: HTMLDetailsElement;
  readonly time: Picker;
  readonly calls: Picker;
  private readonly timeInput: HTMLInputElement;
  private readonly callsInput: HTMLInputElement;
  private readonly line = el('span', { class: 'worker-limits-line mono' });
  private readonly reason = el('p', { class: HINT_CLASS, hidden: '' });

  constructor(idPrefix: string, onEdit: () => void) {
    const time = numberField(`${idPrefix}-timeout-minutes`, 'Time limit (minutes)', TIME_HELP, onEdit);
    const calls = numberField(`${idPrefix}-max-tool-calls`, 'Tool calls', CALLS_HELP, onEdit);
    [this.time, this.timeInput, this.calls, this.callsInput] = [time.picker, time.input, calls.picker, calls.input];
    this.node = el('details', { class: 'worker-limits' }, el('summary', {}, 'Run limits ', this.line), this.reason, el('div', { class: 'sfield-row' }, this.time.box.node, this.calls.box.node));
  }

  get(): LimitsDraft {
    return { timeoutMinutes: this.time.get(), maxToolCalls: this.calls.get() };
  }

  reset(draft: LimitsDraft): void {
    this.time.set(draft.timeoutMinutes);
    this.calls.set(draft.maxToolCalls);
  }

  /** Opens the group, for a refusal that is about one of its fields. */
  open(): void {
    this.node.open = true;
  }

  picker(field: LimitField): Picker {
    return field === 'timeoutMinutes' ? this.time : this.calls;
  }

  boxes(): Box[] {
    return [this.time.box, this.calls.box];
  }

  /** What applies now (the line), what an empty field means (the placeholder) and whether the CLI can change it. */
  show(saved: WorkerEntry | null, support: WorkerSupport): void {
    this.line.textContent = `· ${limitsSummary(saved)}`;
    this.timeInput.placeholder = placeholderOf(saved?.limits.timeoutMs, DEFAULT_TIMEOUT_MS, minutesText);
    this.callsInput.placeholder = placeholderOf(saved?.limits.maxToolCalls, DEFAULT_TOOL_CALLS, String);
    for (const input of [this.timeInput, this.callsInput]) {
      input.disabled = !support.limits;
    }
    this.reason.hidden = support.limits;
    this.reason.textContent = support.limitsMessage ?? '';
  }
}
