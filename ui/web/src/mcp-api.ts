import type { McpCheckData, McpListData } from '../../src/api/mcp-contract.js';
import { call, GET, hasKeys, narrow, post, type Reply } from './api.js';

function isList(value: unknown): value is McpListData {
  return hasKeys(value, ['file', 'servers']) && Array.isArray(value['servers']);
}

function isCheck(value: unknown): value is McpCheckData {
  return hasKeys(value, ['servers', 'errors']) && Array.isArray(value['servers']) && Array.isArray(value['errors']);
}

const SHAPE = 'the MCP servers';
const BASE = '/api/mcp';

function server(name: string, action: string): string {
  return `${BASE}/servers/${encodeURIComponent(name)}/${action}`;
}

export async function getMcp(): Promise<Reply<McpListData>> {
  return narrow(await call(BASE, GET), isList, SHAPE);
}

/** `body` is what the add form built: kind, name, command or URL, and the rest. */
export async function addMcp(body: object): Promise<Reply<McpListData>> {
  return narrow(await call(`${BASE}/servers`, post(body)), isList, SHAPE);
}

export async function removeMcp(name: string): Promise<Reply<McpListData>> {
  return narrow(await call(server(name, 'remove'), post(undefined)), isList, SHAPE);
}

export async function directMcp(name: string): Promise<Reply<McpListData>> {
  return narrow(await call(server(name, 'direct'), post(undefined)), isList, SHAPE);
}

export async function allowMcp(name: string, allowed: boolean): Promise<Reply<McpListData>> {
  return narrow(await call(server(name, 'allow'), post({ allowed })), isList, SHAPE);
}

export async function checkMcp(): Promise<Reply<McpCheckData>> {
  return narrow(await call(`${BASE}/check`, post(undefined)), isCheck, 'the check result');
}
