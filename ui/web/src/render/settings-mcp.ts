// The MCP card of the global Settings page: the servers of Pi's mcp.json, who may use them, a check, and "Add a server".
// Every action goes to the daemon at once and the answer replaces the list; nothing here waits for the Save button.
import type { McpListData, McpServerCheck, McpServerEntry } from '../../../src/api/mcp-contract.js';
import { el, mono } from '../dom.js';
import { allowMcp, checkMcp, directMcp, getMcp, addMcp, removeMcp } from '../mcp-api.js';
import { checkText, problemLines, runsLines } from '../mcp-model.js';
import { sessionLost } from '../settings-controller.js';
import type { Failure, Reply } from '../api.js';
import { ERROR_CLASS, HINT_CLASS } from './settings-fields.js';
import { createAddForm } from './settings-mcp-add.js';

export interface McpCard {
  readonly root: HTMLElement;
  /** Reads the servers once; later calls do nothing. */
  load(): void;
}

interface Outcome {
  readonly tone: 'ok' | 'bad' | 'warn';
  readonly text: string;
}

const HELP = 'What the writer can look up outside the project. Reviewers never get these.';

class Card implements McpCard {
  readonly root: HTMLElement;
  private data: McpListData | null = null;
  private problem: Failure | null = null;
  private loaded = false;
  private confirming: string | null = null;
  private readonly results = new Map<string, Outcome>();
  private readonly errors = new Map<string, string>();
  private readonly checking = new Set<string>();
  private configErrors: readonly string[] = [];
  private readonly list = el('div', { class: 'mcp-list' });
  private readonly top = el('p', { class: ERROR_CLASS, hidden: '' });
  private readonly note = el('div', { class: 'mcp-config-errors', hidden: '' });

  constructor() {
    const titleId = 'settings-mcp-title';
    const add = createAddForm((body) => this.add(body));
    this.root = el(
      'section',
      { class: 'panel settings-card mcp-card', 'aria-labelledby': titleId },
      el('div', { class: 'settings-card-head' }, el('span', { class: 'section-label mono', id: titleId }, 'MCP SERVERS')),
      el('p', { class: HINT_CLASS }, HELP),
      this.top,
      this.list,
      this.note,
      add.root,
    );
  }

  load(): void {
    if (!this.loaded) {
      this.loaded = true;
      void this.refresh();
    }
  }

  private async refresh(): Promise<void> {
    this.apply(await getMcp(), null);
  }

  /** Takes the daemon's answer: the new list, or the refusal (shown on the row, or on top when no row is meant). */
  private apply(reply: Reply<McpListData>, name: string | null): boolean {
    if (reply.ok) {
      this.data = reply.data;
      this.problem = null;
      this.errors.clear();
    } else if (sessionLost(reply.error)) {
      this.loaded = false;
    } else {
      if (name === null) {
        this.problem = reply.error;
      } else {
        this.errors.set(name, `Not done. ${reply.error.message}`);
      }
    }
    this.draw();
    return reply.ok;
  }

  private async add(body: object): Promise<{ ok: boolean; message: string }> {
    const reply = await addMcp(body);
    if (!reply.ok) {
      return { ok: false, message: sessionLost(reply.error) ? 'You are logged out.' : `Not added. ${reply.error.message}` };
    }
    this.apply(reply, null);
    return { ok: true, message: 'Added.' };
  }

  private async act(name: string, action: () => Promise<Reply<McpListData>>): Promise<void> {
    this.confirming = null;
    this.apply(await action(), name);
  }

  private async check(): Promise<void> {
    const names = (this.data?.servers ?? []).filter((server) => !server.missing).map((server) => server.name);
    names.forEach((name) => this.checking.add(name));
    this.draw();
    const reply = await checkMcp();
    names.forEach((name) => this.checking.delete(name));
    if (reply.ok) {
      const found = new Map<string, McpServerCheck>(reply.data.servers.map((item) => [item.name, item]));
      names.forEach((name) => this.results.set(name, checkText(name, found.get(name))));
      this.configErrors = reply.data.errors;
    } else if (!sessionLost(reply.error)) {
      names.forEach((name) => this.results.set(name, { tone: 'bad', text: `The check did not run. ${reply.error.message}` }));
    }
    this.draw();
  }

  private row(server: McpServerEntry): HTMLElement {
    const { name } = server;
    const result = this.results.get(name);
    const error = this.errors.get(name);
    return el(
      'div',
      { class: 'mcp-row', 'data-name': name },
      el('div', { class: 'mcp-row-head' }, mono(name, 'mcp-name'), this.switchFor(server), this.buttons(server)),
      ...runsLines(server).map((line) => el('p', { class: HINT_CLASS }, line)),
      ...problemLines(server).map((line) => el('p', { class: 'mcp-warning' }, line)),
      this.confirming === name ? this.confirm(name) : null,
      this.checking.has(name) ? el('p', { class: 'mcp-result', role: 'status' }, 'Checking…') : null,
      result === undefined || this.checking.has(name) ? null : el('p', { class: 'mcp-result', role: 'status', 'data-tone': result.tone }, result.text),
      error === undefined ? null : el('p', { class: ERROR_CLASS }, error),
    );
  }

  private switchFor(server: McpServerEntry): HTMLElement {
    const box = el('input', { type: 'checkbox', role: 'switch' });
    box.checked = server.allowed;
    box.addEventListener('change', () => {
      box.disabled = true;
      void this.act(server.name, () => allowMcp(server.name, box.checked));
    });
    return el('label', { class: 'check-line mcp-switch' }, box, el('span', { class: 'check-title' }, 'The writer may use it'));
  }

  private buttons(server: McpServerEntry): HTMLElement {
    const make = (text: string, extra: string, run: () => void): HTMLButtonElement => {
      const button = el('button', { type: 'button', class: `button small ${extra}`.trim() }, text);
      button.addEventListener('click', run);
      return button;
    };
    const { name } = server;
    const direct = server.missing || server.direct ? null : make('Switch to direct', '', () => void this.act(name, () => directMcp(name)));
    const check = server.missing ? null : make('Check', '', () => void this.check());
    const remove = make('Remove', 'ghost', () => {
      this.confirming = name;
      this.draw();
    });
    check?.toggleAttribute('disabled', this.checking.size > 0);
    return el('div', { class: 'mcp-buttons' }, direct, check, remove);
  }

  private confirm(name: string): HTMLElement {
    const yes = el('button', { type: 'button', class: 'button small primary' }, 'Yes, remove it');
    const no = el('button', { type: 'button', class: 'button small ghost' }, 'Keep it');
    yes.addEventListener('click', () => {
      void this.act(name, () => removeMcp(name));
    });
    no.addEventListener('click', () => {
      this.confirming = null;
      this.draw();
    });
    return el('div', { class: 'mcp-confirm', role: 'group', 'aria-label': `Remove ${name}` }, el('p', {}, `Remove "${name}" from Pi's mcp.json and from the writer's list? The server's own settings in that file are deleted.`), yes, no);
  }

  private rows(): HTMLElement[] {
    if (this.data === null) {
      return [];
    }
    return this.data.servers.length === 0 ? [el('p', { class: HINT_CLASS }, 'No servers yet. Add one below.')] : this.data.servers.map((server) => this.row(server));
  }

  private draw(): void {
    this.top.toggleAttribute('hidden', this.problem === null);
    this.top.replaceChildren(this.problem?.message ?? '');
    this.list.replaceChildren(...this.rows());
    this.note.toggleAttribute('hidden', this.configErrors.length === 0);
    this.note.replaceChildren(...this.configErrors.map((line) => el('p', { class: 'mcp-warning' }, `Pi reports: ${line}`)));
  }
}

export function createMcpCard(): McpCard {
  return new Card();
}
