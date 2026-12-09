import type { ServerResponse } from 'node:http';
import type { McpService } from '../mcp/service.js';
import type { Result } from '../result.js';
import { sendData, sendFailure } from './respond.js';
import type { Handler, Route } from './router.js';

function reply<T>(response: ServerResponse, result: Result<T>): void {
  if (result.ok) {
    sendData(response, result.value);
  } else {
    sendFailure(response, result.error);
  }
}

/** The MCP routes (#270). Every one needs a session; the ones that change something are POSTs, so they get the Origin check of every mutating route. */
export function mcpRoutes(mcp: McpService): Route[] {
  const named = (act: (name: string, body: unknown) => Result<unknown>): Handler => ({ response, params, body }) => {
    reply(response, act(params['name'] ?? '', body));
  };
  return [
    { method: 'GET', pattern: '/api/mcp', access: 'session', handler: ({ response }) => { reply(response, mcp.list()); } },
    { method: 'POST', pattern: '/api/mcp/servers', access: 'session', handler: ({ response, body }) => { reply(response, mcp.add(body)); } },
    { method: 'POST', pattern: '/api/mcp/servers/:name/remove', access: 'session', handler: named((name) => mcp.remove(name)) },
    { method: 'POST', pattern: '/api/mcp/servers/:name/direct', access: 'session', handler: named((name) => mcp.setDirect(name)) },
    { method: 'POST', pattern: '/api/mcp/servers/:name/allow', access: 'session', handler: named((name, body) => mcp.allow(name, body)) },
    { method: 'POST', pattern: '/api/mcp/check', access: 'session', handler: async ({ response }) => { reply(response, await mcp.check()); } },
  ];
}
