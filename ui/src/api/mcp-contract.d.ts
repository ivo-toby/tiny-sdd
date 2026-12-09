// The wire shapes of the MCP routes (#270), shared by the daemon and the page.
// A declaration file, imported with `import type` only.
// The values of `env` and `headers` never appear in it: only their key names.

export type McpKind = 'command' | 'url';

/** One server of Pi's `mcp.json`, or a name in `controller.mcpServers` that has no server there (`missing`). */
export interface McpServerEntry {
  readonly name: string;
  /** True when `controller.mcpServers` names it but `mcp.json` has no such server. Then the fields below are empty. */
  readonly missing: boolean;
  /** Null when the entry has neither a command nor a URL (or is missing). */
  readonly kind: McpKind | null;
  /** The command with its arguments, one line; null for a URL server. */
  readonly command: string | null;
  /** The URL without credentials, query or fragment; null for a command server. */
  readonly url: string | null;
  readonly envKeys: readonly string[];
  readonly headerKeys: readonly string[];
  /** As written in the file, `codemode` when absent; null when missing. */
  readonly exposure: string | null;
  /** The exposure the daemon's Pi processes need. */
  readonly direct: boolean;
  readonly enabled: boolean;
  readonly description: string | null;
  /** Is it in `controller.mcpServers`. */
  readonly allowed: boolean;
}

/** `GET /api/mcp` and the answer of every route that changes something. */
export interface McpListData {
  /** Pi's `mcp.json`. */
  readonly file: string;
  readonly servers: readonly McpServerEntry[];
}

export interface McpServerCheck {
  readonly name: string;
  /** Pi's own word: `connected`, `failed`, `needs-auth`, `disabled`. */
  readonly state: string;
  readonly connected: boolean;
  readonly tools: readonly string[];
  readonly error: string | null;
}

/** `POST /api/mcp/check`: what `pi mcp list --json` found. */
export interface McpCheckData {
  readonly servers: readonly McpServerCheck[];
  /** Entries of the config that Pi found invalid. */
  readonly errors: readonly string[];
}
