import { isAbsolute, join } from 'node:path';

export type Env = Readonly<Record<string, string | undefined>>;

export interface Locations {
  readonly configFile: string;
  readonly defaultDataDir: string;
  /** Set when TINY_SDD_UI_DATA_DIR is present: it wins over the data directory in the config file. */
  readonly dataDirOverride?: string;
}

const APP_DIR = 'tiny-sdd-ui';
const CONFIG_FILE_NAME = 'config.json';
const PID_FILE_NAME = 'tiny-sdd-ui.pid';
const LOG_FILE_NAME = 'daemon.log';

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === '' ? undefined : value;
}

function xdgBase(value: string | undefined, fallback: string): string {
  const configured = nonEmpty(value);
  // The XDG spec says relative values are invalid and must be ignored.
  return configured !== undefined && isAbsolute(configured) ? configured : fallback;
}

export function resolveLocations(env: Env, homeDir: string): Locations {
  const configDir =
    nonEmpty(env['TINY_SDD_UI_CONFIG_DIR']) ??
    join(xdgBase(env['XDG_CONFIG_HOME'], join(homeDir, '.config')), APP_DIR);
  const dataDirOverride = nonEmpty(env['TINY_SDD_UI_DATA_DIR']);
  const defaultDataDir =
    dataDirOverride ?? join(xdgBase(env['XDG_STATE_HOME'], join(homeDir, '.local', 'state')), APP_DIR);
  const configFile = join(configDir, CONFIG_FILE_NAME);
  return dataDirOverride === undefined
    ? { configFile, defaultDataDir }
    : { configFile, defaultDataDir, dataDirOverride };
}

export function pidFilePath(dataDir: string): string {
  return join(dataDir, PID_FILE_NAME);
}

export function logFilePath(dataDir: string): string {
  return join(dataDir, LOG_FILE_NAME);
}
