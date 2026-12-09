// The model of a Claude agent: a list read from Claude Code on this machine.
import type { ClaudeModelsData } from '../../../src/api/claude-contract.js';
import { getClaudeModels, type Reply } from '../api.js';
import { el } from '../dom.js';
import { aField, domId, emptyOption, fieldBox, originOf, register, selectOf, startOf, withCurrent, type Context } from './settings-fields.js';
import { selectControl, type ModelSection } from './settings-pickers.js';

let claudeList: Promise<Reply<ClaudeModelsData>> | undefined;

/** The Claude models, asked once per page; a failed read is asked again the next time a field needs it. */
function claudeModels(): Promise<Reply<ClaudeModelsData>> {
  claudeList ??= getClaudeModels().then((reply) => {
    if (!reply.ok) {
      claudeList = undefined;
    }
    return reply;
  });
  return claudeList;
}

/** What a model is called in the list: its name, what it is for, and the value that is saved when they differ. */
export function claudeLabel(model: { readonly value: string; readonly name: string; readonly about: string }): string {
  const about = model.about === '' ? '' : `: ${model.about}`;
  return `${model.name}${about}`;
}

/** The model of a Claude agent: a list of what this machine's sign-in can use, read from Claude Code. A saved name that is not listed stays selectable. */
export function claudeModelField(ctx: Context, section: ModelSection): Node {
  const field = aField(`${section}.model`);
  const start = startOf(ctx, field.id);
  const select = selectOf(domId(ctx.input.scope, field.id), withCurrent([emptyOption(field, ctx.input)], start), start);
  const origin = originOf(field, ctx.input);
  const state = el('p', { class: 'muted help', 'aria-live': 'polite' }, 'Reading the models from Claude Code…');
  const sync = (): void => {
    origin.refresh(select.value === '');
  };
  select.addEventListener('change', () => {
    sync();
    ctx.edited();
  });
  origin.reset.addEventListener('click', () => {
    select.value = '';
    sync();
    ctx.edited();
  });
  sync();
  void claudeModels().then((reply) => {
    if (!reply.ok) {
      state.replaceChildren(reply.error.message);
      return;
    }
    const keep = select.value;
    const options = reply.data.models.map((model) => el('option', { value: model.value }, claudeLabel(model)));
    select.replaceChildren(...withCurrent([emptyOption(field, ctx.input), ...options], keep));
    select.value = keep;
    state.replaceChildren('The models your Claude sign-in on this machine can use.');
    sync();
  });
  const control = selectControl(select, sync);
  return register(ctx, field.id, control, fieldBox({ id: select.id, label: 'Model', control: select, extras: [origin.badge], hints: [...origin.hints, state] }));
}
