import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord } from '../result.js';

const EXECUTABLE_MODE = 0o755;

export interface FakeMcpPi {
  readonly path: string;
  /** Sets what `pi mcp list --json` prints; `exit` is its exit code. */
  report(servers: readonly object[], errors?: readonly string[]): void;
  /** Makes it hang instead of answering. */
  hang(on: boolean): void;
  /** The names of the environment variables and the arguments of the last call. */
  lastCall(): { readonly envKeys: readonly string[]; readonly argv: readonly string[]; readonly cwd: string } | undefined;
}

const SCRIPT = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const dir = __dirname;
fs.writeFileSync(path.join(dir, 'fake-mcp-call.json'), JSON.stringify({ envKeys: Object.keys(process.env), argv: process.argv.slice(2), cwd: process.cwd() }));
if (fs.existsSync(path.join(dir, 'fake-mcp-hang'))) {
  setInterval(() => undefined, 1000);
} else {
  const text = fs.readFileSync(path.join(dir, 'fake-mcp-report.json'), 'utf8');
  process.stdout.write(text);
  const parsed = JSON.parse(text);
  process.exit(parsed.errors.length > 0 || parsed.servers.some((server) => server.enabled && server.state !== 'connected') ? 1 : 0);
}
`;

/** A stand-in for `pi mcp list --json`: no network, no real MCP server. */
function isCall(value: unknown): value is NonNullable<ReturnType<FakeMcpPi['lastCall']>> {
  return isRecord(value) && Array.isArray(value['envKeys']) && Array.isArray(value['argv']) && typeof value['cwd'] === 'string';
}

export function createFakeMcpPi(dir: string): FakeMcpPi {
  const path = join(dir, 'fake-mcp-pi.cjs');
  writeFileSync(path, SCRIPT);
  chmodSync(path, EXECUTABLE_MODE);
  const reportFile = join(dir, 'fake-mcp-report.json');
  const hangFile = join(dir, 'fake-mcp-hang');
  writeFileSync(reportFile, JSON.stringify({ servers: [], errors: [] }));
  return {
    path,
    report(servers, errors = []) {
      writeFileSync(reportFile, JSON.stringify({ servers, errors }));
    },
    hang(on) {
      if (on) {
        writeFileSync(hangFile, '');
      } else {
        rmSync(hangFile, { force: true });
      }
    },
    lastCall() {
      try {
        const parsed: unknown = JSON.parse(readFileSync(join(dir, 'fake-mcp-call.json'), 'utf8'));
        return isCall(parsed) ? parsed : undefined;
      } catch {
        return undefined;
      }
    },
  };
}
