import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadConfig } from './config.js';
import {
  daemonState,
  prepareStart,
  runForeground,
  startDetached,
  stopDaemon,
  type StartContext,
} from './daemon.js';
import { resolveLocations, type Env } from './paths.js';
import { fail, ok, type Failure, type Result } from './result.js';
import { resolveBinary } from './tinysdd-binary.js';
import { readOwnVersion } from './version.js';

const EXIT_OK = 0;
const EXIT_FAILURE = 1;
const EXIT_USAGE = 2;
const EXIT_NOT_RUNNING = 3;

const USAGE = `Usage: tiny-sdd-ui <command> [options]

Commands:
  start [--detach]   Start the daemon (foreground unless --detach)
  stop [--json]      Stop the running daemon
  status [--json]    Show whether the daemon runs, its address and versions
`;

type Command = 'start' | 'stop' | 'status';

interface Invocation {
  readonly command: Command;
  readonly json: boolean;
  readonly detach: boolean;
}

function out(text: string): void {
  process.stdout.write(text);
}

function err(text: string): void {
  process.stderr.write(text);
}

interface Flags {
  readonly json: boolean;
  readonly detach: boolean;
}

function toInvocation(positionals: readonly string[], flags: Flags): Result<Invocation> {
  const [command, ...rest] = positionals;
  if (rest.length > 0 || (command !== 'start' && command !== 'stop' && command !== 'status')) {
    return fail('USAGE', `Unknown command or extra arguments: ${positionals.join(' ')}`);
  }
  if ((flags.json && command === 'start') || (flags.detach && command !== 'start')) {
    return fail('USAGE', `Option not supported by "${command}".`);
  }
  return ok({ command, ...flags });
}

function parseInvocation(argv: readonly string[]): Result<Invocation | 'help'> {
  try {
    const { values, positionals } = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        json: { type: 'boolean' },
        detach: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
    if (values.help === true || positionals.length === 0) {
      return ok('help');
    }
    return toInvocation(positionals, { json: values.json === true, detach: values.detach === true });
  } catch (error) {
    return fail('USAGE', error instanceof Error ? error.message : 'Invalid arguments.');
  }
}

function reportFailure(failure: Failure, json: boolean): number {
  if (json) {
    out(`${JSON.stringify({ ok: false, error: failure })}\n`);
  } else {
    err(`tiny-sdd-ui: ${failure.message}\n`);
  }
  return failure.code === 'USAGE' ? EXIT_USAGE : EXIT_FAILURE;
}

async function runStart(context: StartContext, detach: boolean): Promise<number> {
  const prepared = await prepareStart(context);
  if (!prepared.ok) {
    return reportFailure(prepared.error, false);
  }
  if (prepared.value.configCreated) {
    err(`Created config with a new access key at ${prepared.value.configFile}\n`);
  }
  if (detach) {
    const started = await startDetached(prepared.value);
    if (!started.ok) {
      return reportFailure(started.error, false);
    }
    const { pid, host, port } = started.value;
    out(`tiny-sdd-ui ${context.version} running in the background on http://${host}:${String(port)} (pid ${String(pid)})\n`);
    return EXIT_OK;
  }
  const served = await runForeground(prepared.value, context.version, (line) => {
    out(`${line}\n`);
  });
  return served.ok ? EXIT_OK : reportFailure(served.error, false);
}

async function runStop(context: StartContext, json: boolean): Promise<number> {
  const dataDir = dataDirFor(context);
  if (!dataDir.ok) {
    return reportFailure(dataDir.error, json);
  }
  const stopped = await stopDaemon(dataDir.value);
  if (!stopped.ok) {
    return reportFailure(stopped.error, json);
  }
  if (json) {
    out(`${JSON.stringify({ ok: true, ...stopped.value })}\n`);
  } else {
    out(stopped.value.stopped ? `Stopped tiny-sdd-ui (pid ${String(stopped.value.pid)}).\n` : 'tiny-sdd-ui is not running.\n');
  }
  return EXIT_OK;
}

function dataDirFor(context: StartContext): Result<string> {
  const loaded = loadConfig(context.locations);
  if (!loaded.ok) {
    return loaded;
  }
  return ok(loaded.value?.dataDir ?? context.locations.dataDirOverride ?? context.locations.defaultDataDir);
}

async function runStatus(context: StartContext, json: boolean): Promise<number> {
  const dataDir = dataDirFor(context);
  if (!dataDir.ok) {
    return reportFailure(dataDir.error, json);
  }
  const state = daemonState(dataDir.value);
  if (!state.ok) {
    return reportFailure(state.error, json);
  }
  if (state.value.state !== 'running') {
    return reportNotRunning(context, json);
  }
  const { info } = state.value;
  const address = `http://${info.host}:${String(info.port)}`;
  if (json) {
    out(`${JSON.stringify({ ok: true, running: true, pid: info.pid, address, version: info.version, tinysdd: info.tinysdd })}\n`);
  } else {
    out(`tiny-sdd-ui is running (pid ${String(info.pid)}) at ${address}\n`);
    out(`daemon ${info.version}, tinysdd ${info.tinysdd.version} (${info.tinysdd.path})\n`);
  }
  return EXIT_OK;
}

async function reportNotRunning(context: StartContext, json: boolean): Promise<number> {
  const config = loadConfig(context.locations);
  const found = await resolveBinary({
    ...(config.ok && config.value?.tinysddBin !== undefined ? { configured: config.value.tinysddBin } : {}),
    env: context.env,
    siblingPath: context.siblingBinaryPath,
  });
  const tinysdd = found.ok ? found.value : null;
  if (json) {
    out(`${JSON.stringify({ ok: true, running: false, version: context.version, tinysdd })}\n`);
  } else {
    out(`tiny-sdd-ui is not running (daemon ${context.version}, tinysdd ${tinysdd?.version ?? 'not found'}).\n`);
  }
  return EXIT_NOT_RUNNING;
}

export async function runCli(argv: readonly string[], env: Env): Promise<number> {
  const invocation = parseInvocation(argv);
  if (!invocation.ok) {
    err(`tiny-sdd-ui: ${invocation.error.message}\n\n${USAGE}`);
    return EXIT_USAGE;
  }
  if (invocation.value === 'help') {
    out(USAGE);
    return EXIT_OK;
  }
  const version = readOwnVersion();
  if (!version.ok) {
    return reportFailure(version.error, invocation.value.json);
  }
  const context: StartContext = {
    locations: resolveLocations(env, homedir()),
    env,
    siblingBinaryPath: fileURLToPath(new URL('../../bin/tinysdd.mjs', import.meta.url)),
    version: version.value,
  };
  const { command, json, detach } = invocation.value;
  switch (command) {
    case 'start':
      return runStart(context, detach);
    case 'stop':
      return runStop(context, json);
    case 'status':
      return runStatus(context, json);
  }
}
