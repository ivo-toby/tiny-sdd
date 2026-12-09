// "Add a server": three kinds, one at a time. Only the fields of the chosen kind are in the page; the others keep their
// text in memory, so switching the kind back and forth loses nothing.
import { el } from '../dom.js';
import { addBody, SEARXNG, type AddInput } from '../mcp-model.js';
import { ERROR_CLASS, HINT_CLASS } from './settings-fields.js';

export interface AddOutcome {
  readonly ok: boolean;
  readonly message: string;
}

export interface AddForm {
  readonly root: HTMLElement;
}

type Kind = AddInput['kind'];

const KINDS: readonly (readonly [Kind, string])[] = [
  ['searxng', 'Web search with SearXNG'],
  ['command', 'A command'],
  ['url', 'A URL'],
];

interface Field {
  readonly node: HTMLElement;
  readonly control: HTMLInputElement | HTMLTextAreaElement;
  readonly error: HTMLElement;
}

function field(id: string, label: string, hint: string | null, multiline: boolean): Field {
  const control = multiline ? el('textarea', { id, rows: '3', spellcheck: 'false' }) : el('input', { id, type: 'text', autocomplete: 'off', spellcheck: 'false' });
  const error = el('p', { class: ERROR_CLASS, hidden: '' });
  const node = el('div', { class: 'sfield' }, el('label', { class: 'sfield-label', for: id }, label), control, hint === null ? null : el('p', { class: HINT_CLASS }, hint), error);
  return { node, control, error };
}

interface Fields {
  readonly address: Field;
  readonly name: Field;
  readonly command: Field;
  readonly variables: Field;
  readonly url: Field;
  readonly headers: Field;
  readonly description: Field;
}

function makeFields(): Fields {
  return {
    address: field('mcp-add-address', 'SearXNG address', `The address of your SearXNG, for example https://searx.example.internal. This adds the server "${SEARXNG.name}" and lets the writer use it.`, false),
    name: field('mcp-add-name', 'Name', 'Letters, digits, "_" and "-".', false),
    command: field('mcp-add-command', 'Command line', 'The program and its arguments, for example: npx -y some-mcp-server', false),
    variables: field('mcp-add-variables', 'Variables', 'One NAME=value per line. The values are saved in Pi\'s mcp.json and never shown again.', true),
    url: field('mcp-add-url', 'URL', 'The address of the MCP server, starting with http:// or https://.', false),
    headers: field('mcp-add-headers', 'Headers', 'One NAME=value per line, for example Authorization=Bearer ${TOKEN}. The values are never shown again.', true),
    description: field('mcp-add-description', 'Description (optional)', null, false),
  };
}

function nodesOf(kind: Kind, fields: Fields): HTMLElement[] {
  if (kind === 'searxng') {
    return [fields.address.node];
  }
  const rest = kind === 'command' ? [fields.command, fields.variables] : [fields.url, fields.headers];
  return [fields.name, ...rest, fields.description].map((item) => item.node);
}

function inputOf(kind: Kind, fields: Fields): AddInput {
  const text = (item: Field): string => item.control.value;
  if (kind === 'searxng') {
    return { kind, address: text(fields.address) };
  }
  const common = { name: text(fields.name), description: text(fields.description) };
  return kind === 'command' ? { kind, ...common, command: text(fields.command), variables: text(fields.variables) } : { kind, ...common, url: text(fields.url), headers: text(fields.headers) };
}

function target(fields: Fields, name: string): Field {
  const found: Readonly<Record<string, Field>> = { ...fields };
  return found[name] ?? fields.name;
}

function allOf(fields: Fields): Field[] {
  return [fields.address, fields.name, fields.command, fields.variables, fields.url, fields.headers, fields.description];
}

function clearAll(fields: Fields): void {
  for (const item of allOf(fields)) {
    item.control.value = '';
    item.error.toggleAttribute('hidden', true);
  }
}

function showRefusal(place: Field, message: string): void {
  place.error.replaceChildren(message);
  place.error.toggleAttribute('hidden', false);
  place.control.focus();
}

/** `onAdd` sends the body; the form clears itself when it succeeds. */
export function createAddForm(onAdd: (body: object) => Promise<AddOutcome>): AddForm {
  const fields = makeFields();
  let kind: Kind = 'searxng';
  const buttons = KINDS.map(([value, text]) => el('button', { type: 'button', class: 'seg-button', 'data-kind': value }, text));
  const choice = el('div', { class: 'seg-group', role: 'group', 'aria-label': 'Kind of server' }, ...buttons);
  const body = el('div', { class: 'mcp-add-fields' });
  const submit = el('button', { type: 'submit', class: 'button primary' }, 'Add server');
  const status = el('p', { class: 'settings-status mono', role: 'status', 'aria-live': 'polite' });
  const hideErrors = (): void => {
    allOf(fields).forEach((item) => {
      item.error.toggleAttribute('hidden', true);
    });
    status.replaceChildren();
  };
  const draw = (): void => {
    buttons.forEach((button) => {
      button.setAttribute('aria-pressed', String(button.getAttribute('data-kind') === kind));
    });
    body.replaceChildren(...nodesOf(kind, fields));
    hideErrors();
  };
  buttons.forEach((button, index) => {
    button.addEventListener('click', () => {
      kind = KINDS[index]?.[0] ?? kind;
      draw();
    });
  });
  const root = el('form', { class: 'settings-form mcp-add', novalidate: '', 'aria-label': 'Add a server' }, el('h3', { class: 'label' }, 'Add a server'), choice, body, el('div', { class: 'settings-actions' }, submit, status));
  root.addEventListener('submit', (event) => {
    event.preventDefault();
    hideErrors();
    const built = addBody(inputOf(kind, fields));
    if (!built.ok) {
      showRefusal(target(fields, built.field), built.message);
      return;
    }
    submit.disabled = true;
    void onAdd(built.value).then((outcome) => {
      submit.disabled = false;
      status.setAttribute('data-tone', outcome.ok ? 'ok' : 'bad');
      status.replaceChildren(outcome.message);
      if (outcome.ok) {
        clearAll(fields);
      }
    });
  });
  draw();
  return { root };
}
