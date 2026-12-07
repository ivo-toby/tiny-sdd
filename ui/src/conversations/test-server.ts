import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeApiProject, writeRegistry } from '../api/harness.js';
import { createProjectHub } from '../projects/hub.js';
import { closeServer, createServer, listen } from '../server.js';
import { makeTempDir, TEST_ACCESS_KEY } from '../testing.js';
import { createStub } from '../tinysdd/stub-binary.js';
import { createFakePi } from './fake-pi.js';
import { createConversationManager } from './manager.js';
import { PROMPT_FILE } from './test-support.js';

const WEB_ROOT = fileURLToPath(new URL('../web/', import.meta.url));
const IDLE_MS = 60_000;

export interface ServerOptions {
  /** Reuse a folder (a "restart"): the project, the data directory and the sessions stay. */
  readonly root?: string;
  /** Reuse a port, so a page that reconnects finds the daemon again. */
  readonly port?: number;
  /** False leaves the `controller` config out. Default true. */
  readonly controlled?: boolean;
}

export interface TestServer {
  readonly root: string;
  readonly port: number;
  readonly key: string;
  readonly dataDir: string;
  readonly project: string;
  close(): Promise<void>;
}

/** A daemon on loopback with the page, one project, the stub `tinysdd` and the fake Pi as the controlling agent. For the browser test. */
export async function startConversationServer(options: ServerOptions = {}): Promise<TestServer> {
  const root = options.root ?? makeTempDir();
  const stub = createStub(join(root, 'stub'));
  stub.set({ replay: { 'config validate': 'config-validate.json' } });
  const project = existsSync(join(root, 'alpha')) ? join(root, 'alpha') : makeApiProject(root, 'alpha', true, true);
  const dataDir = join(root, 'data');
  writeRegistry(dataDir, { alpha: project });
  const skillPath = join(root, 'skill');
  mkdirSync(skillPath, { recursive: true });
  writeFileSync(join(skillPath, 'SKILL.md'), '---\nname: tinysdd\ndescription: test\n---\n');
  const controller = options.controlled === false ? undefined : { piBin: createFakePi(root), provider: 'test-provider', model: 'test-model', skillPath };
  const conversations = createConversationManager({ dataDir, controller, promptFile: PROMPT_FILE, env: { PATH: process.env['PATH'], HOME: root }, idleMs: IDLE_MS });
  const hub = await createProjectHub({ dataDir, binaryPath: stub.path, debounceMs: 20, registryRescanMs: 200, revalidateMs: 200, watcher: { debounceMs: 20, rescanMs: 200 } });
  const server = createServer({
    version: '0.0.0-test',
    tinysdd: { version: '0.0.0-test', path: stub.path },
    host: '127.0.0.1',
    allowedHosts: [],
    trustProxy: false,
    accessKey: TEST_ACCESS_KEY,
    hub,
    dataDir,
    projectRoots: [root],
    staticRoot: WEB_ROOT,
    conversations,
    heartbeatMs: 1000,
  });
  const listening = await listen(server, '127.0.0.1', options.port ?? 0);
  if (!listening.ok) {
    throw new Error(listening.error.message);
  }
  return {
    root,
    port: listening.value.port,
    key: TEST_ACCESS_KEY,
    dataDir,
    project,
    async close() {
      await conversations.close();
      await closeServer(server);
      await hub.close();
    },
  };
}
