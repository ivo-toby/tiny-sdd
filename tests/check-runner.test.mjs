import { afterEach, after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { CHECK_LIMIT_DEFAULTS, checkRunnerAvailable, runCheck, sandboxArguments } from '../src/check-runner.mjs';
import { buildSeatbeltCheckProfile } from '../src/macos-sandbox.mjs';

const execFileAsync = promisify(execFile);
const MIB = 1024 * 1024;
// process.getuid and getgid do not exist on Windows; this file must still load there.
const AS_ROOT = process.getuid?.() === 0;
// A root caller drops to nobody:nogroup; anyone else runs as itself.
const TARGET = AS_ROOT ? { uid: 65534, gid: 65534 } : { uid: process.getuid?.() ?? -1, gid: process.getgid?.() ?? -1 };
// Spawn options that make the test's own helper processes belong to TARGET.
const AS_TARGET = AS_ROOT ? { uid: TARGET.uid, gid: TARGET.gid } : {};

// The runner needs Linux, bwrap and prlimit (and setpriv for a root caller). A
// host that has the binaries but cannot build the sandbox, for example because
// it forbids user namespaces or the uid the check drops to cannot reach node, is
// skipped instead of failing every test. That is decided with plain bwrap, not
// with the runner: a runner bug must fail the tests, not skip them.
async function skipReason() {
  const availability = checkRunnerAvailable();
  if (!availability.available) return `check runner unavailable: ${availability.reason}`;
  const first = (paths) => paths.find((path) => existsSync(path));
  const bwrap = first(['/usr/bin/bwrap', '/bin/bwrap']);
  const drop = AS_ROOT ? [first(['/usr/bin/setpriv', '/bin/setpriv']), `--reuid=${TARGET.uid}`, `--regid=${TARGET.gid}`, '--clear-groups', '--no-new-privs', '--'] : [];
  const nodeRoot = dirname(dirname(process.execPath));
  const sandbox = [
    '--clearenv', '--die-with-parent', '--unshare-all', '--new-session', '--cap-drop', 'ALL',
    '--ro-bind', '/usr', '/usr', '--ro-bind', '/bin', '/bin', '--ro-bind', '/lib', '/lib', '--ro-bind-try', '/lib64', '/lib64',
    '--dir', '/opt', '--ro-bind', nodeRoot, '/opt/node', '--proc', '/proc', '--dev', '/dev',
    '--size', String(MIB), '--tmpfs', '/tmp', '--remount-ro', '/dev',
    '--', '/opt/node/bin/node', '-e', '0',
  ];
  try {
    const [command, ...args] = [...drop, bwrap, ...sandbox];
    await execFileAsync(command, args, { env: {}, timeout: 30000 });
    return false;
  } catch (error) {
    return `this host cannot build the check sandbox as uid ${TARGET.uid}: ${(error.stderr || error.message).trim()}`;
  }
}

const SKIP = await skipReason();

const PASSING_TEST = "import test from 'node:test';\ntest('adds', () => { if (1 + 1 !== 2) throw new Error('math'); });\n";
const VALID_CHECK = { id: 'c1', argv: ['node', '--test', 't.test.mjs'], timeoutMs: 30000 };
const FAILING_TEST = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('fails on purpose', () => { assert.equal(1 + 1, 3, 'two plus one is three'); });\n";
// Network rules of a Seatbelt profile other than the always-on Unix sockets
// below the check's own scratch (#224).
const foreignNetworkRules = (profile) => profile.split('\n').filter((line) => line.includes('network') && !line.includes('unix-socket (subpath'));

// Binds a Unix socket in each scratch directory, exchanges a byte over it, then
// tries to connect to and bind at the host paths given after `--outside`. It
// prints one JSON line: per directory 'ok' or the error code, and per host path
// 'connected'/'bound' or the error code.
const UNIX_SOCKET_PROBE = [
  "import { createServer, connect } from 'node:net';",
  "import { homedir, tmpdir } from 'node:os';",
  "import { join } from 'node:path';",
  "const exchange = (path) => new Promise((resolve) => {",
  "  const server = createServer((socket) => socket.end('y'));",
  "  server.on('error', (error) => resolve(error.code));",
  "  server.listen(path, () => {",
  "    const client = connect(path, () => client.write('x'));",
  "    client.on('data', (chunk) => { server.close(); resolve(String(chunk) === 'y' ? 'ok' : `reply ${chunk}`); });",
  "    client.on('error', (error) => { server.close(); resolve(error.code); });",
  "  });",
  "});",
  "const reach = (path) => new Promise((resolve) => {",
  "  const client = connect(path, () => { client.destroy(); resolve('connected'); });",
  "  client.on('error', (error) => resolve(error.code));",
  "});",
  "const bind = (path) => new Promise((resolve) => {",
  "  const server = createServer();",
  "  server.on('error', (error) => resolve(error.code));",
  "  server.listen(path, () => { server.close(); resolve('bound'); });",
  "});",
  "const outside = process.argv.slice(process.argv.indexOf('--outside') + 1);",
  "const seen = {",
  "  tmp: await exchange(join(tmpdir(), 'st')),",
  "  work: await exchange(join(process.cwd(), 'sw')),",
  "  home: await exchange(join(homedir(), 'sh')),",
  "  connect: await reach(outside[0]),",
  "  bind: await bind(outside[1]),",
  "};",
  "console.log(JSON.stringify(seen));",
  '',
].join('\n');

describe('check runner', { skip: SKIP }, () => {
  let fixtures;
  let scratchRoot;
  let counter = 0;

  before(async () => {
    fixtures = await mkdtemp(join(await realpath(tmpdir()), 'tinysdd-check-runner-'));
    // The check runs as another uid when this process is root, and the stub
    // executables write their dumps and markers here, so it has to be open to them.
    await chmod(fixtures, 0o777);
    scratchRoot = join(fixtures, 'scratch');
    await mkdir(scratchRoot);
  });

  after(async () => {
    await rm(fixtures, { recursive: true, force: true });
  });

  // Every run, successful or refused, must remove its scratch copy.
  afterEach(async () => {
    assert.deepEqual(await readdir(scratchRoot), [], 'scratch directories were left behind');
  });

  // files: path -> content, or { content, mode }.
  async function makeDir(files = {}) {
    counter += 1;
    const root = join(fixtures, `fixture-${counter}`);
    await mkdir(root);
    for (const [path, entry] of Object.entries(files)) {
      const { content, mode } = typeof entry === 'string' ? { content: entry } : entry;
      const target = join(root, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
      if (mode !== undefined) await chmod(target, mode);
    }
    return root;
  }

  async function stubExecutable(script) {
    counter += 1;
    const path = join(fixtures, `stub-${counter}.sh`);
    await writeFile(path, `#!/bin/sh\n${script}\n`);
    await chmod(path, 0o755);
    return path;
  }

  function run(candidateDir, check, extra = {}) {
    return runCheck({
      candidateDir,
      check: { id: 'c1', argv: ['node', '--test', 't.test.mjs'], timeoutMs: 30000, ...check },
      tempRoot: scratchRoot,
      ...extra,
    });
  }

  async function snapshot(root, prefix = '') {
    const files = {};
    for (const entry of await readdir(root, { withFileTypes: true })) {
      const path = `${prefix}${entry.name}`;
      if (entry.isDirectory()) {
        files[`${path}/`] = null;
        Object.assign(files, await snapshot(join(root, entry.name), `${path}/`));
      } else {
        files[path] = await readFile(join(root, entry.name), 'utf8');
      }
    }
    return files;
  }

  // Total size of the regular files below a directory, tolerant of entries that vanish.
  async function treeBytes(root) {
    let total = 0;
    let entries;
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch {
      return 0;
    }
    for (const entry of entries) {
      const path = join(root, entry.name);
      if (entry.isDirectory()) total += await treeBytes(path);
      else total += await stat(path).then((info) => info.size, () => 0);
    }
    return total;
  }

  async function processesMatching(token) {
    const found = [];
    for (const entry of await readdir('/proc')) {
      if (!/^\d+$/.test(entry)) continue;
      try {
        if ((await readFile(`/proc/${entry}/cmdline`, 'utf8')).includes(token)) found.push(entry);
      } catch {
        // The process exited while it was being listed.
      }
    }
    return found;
  }

  test('a passing node:test file exits 0 and reports the sandbox it ran in', async () => {
    const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
    const result = await run(candidate, {}, { gitPath: null });
    assert.equal(result.exitCode, 0);
    assert.equal(result.signal, null);
    assert.equal(result.timedOut, false);
    assert.equal(result.id, 'c1');
    assert.deepEqual(result.argv, ['node', '--test', 't.test.mjs']);
    // TAP prints "# pass 1"; the spec reporter, Node 26's default, prints "ℹ pass 1".
    assert.match(result.output.text, /^(?:# |ℹ )pass 1$/mu);
    assert.equal(result.output.truncated, false);
    assert.equal(result.output.storedBytes, result.output.totalBytes);
    assert.equal(result.output.tail, result.output.text);
    assert.deepEqual(result.limits, CHECK_LIMIT_DEFAULTS);
    assert.ok(Number.isInteger(result.durationMs) && result.durationMs >= 0);
    assert.equal(CHECK_LIMIT_DEFAULTS.scratchBytes, 512 * MIB);
    assert.equal(CHECK_LIMIT_DEFAULTS.maxProcesses, 512);
    assert.deepEqual(result.sandbox, {
      runner: 'linux-bubblewrap',
      bwrap: result.sandbox.bwrap,
      prlimit: result.sandbox.prlimit,
      network: 'none',
      env: ['PATH', 'HOME', 'CI', 'LANG', 'PWD'],
      tools: { git: null },
      setpriv: AS_ROOT ? result.sandbox.setpriv : null,
      runAs: TARGET,
      processBaseline: result.sandbox.processBaseline,
      nestedUserNamespaces: result.sandbox.nestedUserNamespaces,
    });
    if (AS_ROOT) assert.match(result.sandbox.setpriv, /\/setpriv$/u);
    assert.ok(Number.isInteger(result.sandbox.processBaseline) && result.sandbox.processBaseline >= 1);
    assert.ok(['disabled', 'allowed'].includes(result.sandbox.nestedUserNamespaces));
  });

  test('a check runs the host git from /usr and commits in a scratch repository (#220)', { skip: existsSync('/usr/bin/git') ? false : 'no /usr/bin/git on this host' }, async () => {
    const candidate = await makeDir({
      'git.mjs': [
        "import { execFileSync } from 'node:child_process';",
        "import { mkdtempSync, writeFileSync } from 'node:fs';",
        "const repo = mkdtempSync('/tmp/repo-');",
        "const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();",
        "git('init', '-q');",
        "writeFileSync(`${repo}/a.txt`, 'a');",
        "git('add', 'a.txt');",
        "git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'first');",
        "console.log(`log=${git('log', '--format=%s')} nosystem=${process.env.GIT_CONFIG_NOSYSTEM}`);",
        '',
      ].join('\n'),
    });
    const result = await run(candidate, { argv: ['node', 'git.mjs'] }, { gitPath: '/usr/bin/git' });
    assert.equal(result.exitCode, 0, result.output.text);
    assert.match(result.output.text, /^log=first nosystem=1$/mu);
    assert.deepEqual(result.sandbox.tools, { git: await realpath('/usr/bin/git') });
    assert.ok(result.sandbox.env.includes('GIT_CONFIG_NOSYSTEM'));
  });

  test('a relative symlink inside the candidate is recreated as the same link', async () => {
    const candidate = await makeDir({
      'CLAUDE.md': 'shared instructions\n',
      'check.mjs': [
        "import { lstatSync, readFileSync, readlinkSync } from 'node:fs';",
        "if (!lstatSync('AGENTS.md').isSymbolicLink() || readlinkSync('AGENTS.md') !== 'CLAUDE.md') process.exit(3);",
        "if (readlinkSync('docs/guide.md') !== '../CLAUDE.md') process.exit(4);",
        "process.exit(readFileSync('docs/guide.md', 'utf8') === 'shared instructions\\n' ? 0 : 5);",
        '',
      ].join('\n'),
    });
    await symlink('CLAUDE.md', join(candidate, 'AGENTS.md'));
    await mkdir(join(candidate, 'docs'));
    await symlink('../CLAUDE.md', join(candidate, 'docs', 'guide.md'));
    const result = await run(candidate, { argv: ['node', 'check.mjs'] });
    assert.equal(result.exitCode, 0, result.output.text);
  });

  test('a failing test exits non-zero and its failure text is in the tail', async () => {
    const candidate = await makeDir({ 't.test.mjs': FAILING_TEST });
    const result = await run(candidate, {});
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.timedOut, false);
    assert.match(result.output.tail, /fails on purpose/u);
    assert.match(result.output.tail, /two plus one is three/u);
  });

  test('stdout and stderr both land in the combined output', async () => {
    const candidate = await makeDir({ 'both.mjs': "console.log('to-stdout'); console.error('to-stderr'); process.exit(4);\n" });
    const result = await run(candidate, { argv: ['node', 'both.mjs'] });
    assert.equal(result.exitCode, 4);
    assert.match(result.output.text, /to-stdout/u);
    assert.match(result.output.text, /to-stderr/u);
  });

  // #224: bubblewrap gives the check a private /tmp and /work, so Unix sockets
  // there work, and a host socket is simply not in the mount namespace.
  test('a check binds and uses Unix sockets in its scratch but cannot reach a host socket (#224)', async () => {
    const hostDir = await mkdtemp(join(await realpath(tmpdir()), 'tsdd-us-'));
    const hostSocket = join(hostDir, 'h.sock');
    const host = createNetServer((socket) => socket.end('host'));
    await new Promise((resolve) => host.listen(hostSocket, resolve));
    try {
      const candidate = await makeDir({ 'sock.mjs': UNIX_SOCKET_PROBE });
      const result = await run(candidate, { argv: ['node', 'sock.mjs', '--outside', hostSocket, join(hostDir, 'b.sock')] });
      assert.equal(result.exitCode, 0, result.output.text);
      const seen = JSON.parse(result.output.text.trim().split('\n').at(-1));
      assert.deepEqual({ tmp: seen.tmp, work: seen.work, home: seen.home }, { tmp: 'ok', work: 'ok', home: 'ok' });
      assert.notEqual(seen.connect, 'connected');
      assert.notEqual(seen.bind, 'bound');
      assert.equal(existsSync(join(hostDir, 'b.sock')), false);
    } finally {
      await new Promise((resolve) => host.close(resolve));
      await rm(hostDir, { recursive: true, force: true });
    }
  });

  test('localhost resolves inside the sandbox, as test runners such as vitest need', async () => {
    const candidate = await makeDir({ 'lookup.mjs': "import { lookup } from 'node:dns/promises';\nconsole.log((await lookup('localhost', { family: 4 })).address);\n" });
    const result = await run(candidate, { argv: ['node', 'lookup.mjs'] });
    assert.equal(result.exitCode, 0, result.output.text);
    assert.equal(result.output.text.trim(), '127.0.0.1');
  });

  // A fake Docker API on a unix socket plus a host loopback listener stand in
  // for the daemon and a published container port.
  test('declared docker access reaches only the declared socket and host loopback', async () => {
    counter += 1;
    const dockerDir = join(fixtures, `docker-${counter}`);
    await mkdir(dockerDir);
    await chmod(dockerDir, 0o777);
    const socket = join(dockerDir, 'docker.sock');
    const link = join(dockerDir, 'link.sock');
    const daemon = createServer((request, response) => response.end(`docker ${request.url}`));
    // HTTP/1.0 keeps the raw probe simple: the server closes after one response.
    const published = createServer((request, response) => response.end('published'));
    await new Promise((resolve) => daemon.listen(socket, resolve));
    await chmod(socket, 0o777);
    await symlink(socket, link);
    await new Promise((resolve) => published.listen(0, '127.0.0.1', resolve));
    const port = String(published.address().port);
    try {
      const candidate = await makeDir({
        'probe.mjs': [
          "import { connect } from 'node:net';",
          // Raw sockets: the HTTP client's wasm parser cannot reserve memory under RLIMIT_AS.
          'const get = (options) => new Promise((resolve) => {',
          "  const socket = connect(options, () => socket.end('GET /_ping HTTP/1.0\\r\\n\\r\\n'));",
          "  let body = '';",
          "  socket.on('data', (chunk) => { body += chunk; });",
          "  socket.on('end', () => resolve(body.split('\\r\\n\\r\\n').at(-1)));",
          "  socket.on('error', (error) => resolve(`error ${error.code}`));",
          "  socket.setTimeout(3000, () => { socket.destroy(); resolve('error timeout'); });",
          '});',
          "const host = process.env.DOCKER_HOST ?? '';",
          "const path = host.startsWith('unix://') ? host.slice('unix://'.length) : process.argv[3];",
          'const viaSocket = await get({ path });',
          "const viaTcp = await get({ host: '127.0.0.1', port: Number(process.argv[2]) });",
          "let user = null;",
          "try { user = (await import('node:os')).userInfo().username; } catch (error) { user = `error ${error.code}`; }",
          'console.log(JSON.stringify({ host, override: process.env.TESTCONTAINERS_HOST_OVERRIDE ?? null, daemon: process.env.TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE ?? null, viaSocket, viaTcp, user }));',
          '',
        ].join('\n'),
      });
      const probe = (result) => JSON.parse(result.output.text.trim().split('\n').at(-1));
      const granted = await run(candidate, { argv: ['node', 'probe.mjs', port, socket] }, { docker: { socket: link } });
      assert.equal(granted.exitCode, 0, granted.output.text);
      assert.deepEqual(probe(granted), {
        host: 'unix:///run/tinysdd/docker.sock',
        override: '127.0.0.1',
        daemon: '/var/run/docker.sock',
        viaSocket: 'docker /_ping',
        viaTcp: 'published',
        user: 'check',
      });
      assert.equal(granted.sandbox.network, 'host');
      assert.deepEqual(granted.sandbox.docker, { socket: link, resolvedSocket: socket, daemonSocket: '/var/run/docker.sock' });
      assert.deepEqual(granted.sandbox.env.slice(-3), ['DOCKER_HOST', 'TESTCONTAINERS_HOST_OVERRIDE', 'TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE']);

      const denied = await run(candidate, { argv: ['node', 'probe.mjs', port, socket] });
      assert.equal(denied.exitCode, 0, denied.output.text);
      const deniedProbe = probe(denied);
      assert.equal(deniedProbe.host, '');
      assert.equal(deniedProbe.override, null);
      assert.match(deniedProbe.viaSocket, /^error /u);
      assert.match(deniedProbe.viaTcp, /^error /u);
      assert.match(deniedProbe.user, /^error /u);
      assert.equal(denied.sandbox.network, 'none');
      assert.equal(denied.sandbox.docker, undefined);
    } finally {
      await new Promise((resolve) => daemon.close(resolve));
      await new Promise((resolve) => published.close(resolve));
    }
  });

  test('a declared docker socket that is missing or not a socket is refused before anything runs', async () => {
    const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
    await assert.rejects(run(candidate, {}, { docker: { socket: join(fixtures, 'no-such.sock') } }), { code: 'CHECK_DOCKER_SOCKET' });
    const regular = join(fixtures, `regular-${counter}.sock`);
    await writeFile(regular, '');
    await assert.rejects(run(candidate, {}, { docker: { socket: regular } }), { code: 'CHECK_DOCKER_SOCKET', message: /not a unix socket/u });
    await assert.rejects(run(candidate, {}, { docker: { socket: 'relative.sock' } }), { code: 'CHECK_INVALID' });
    await assert.rejects(run(candidate, {}, { docker: { socket: regular, extra: true } }), { code: 'CHECK_INVALID', message: /unknown key: extra/u });
  });

  test('the sandbox has no network: a listener on the host sees no connection', async () => {
    let connections = 0;
    const server = createServer((request, response) => response.end('reached'));
    server.on('connection', () => { connections += 1; });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}/`;
    try {
      const candidate = await makeDir({
        'net.mjs': [
          "import { writeFileSync } from 'node:fs';",
          'try {',
          '  const response = await fetch(process.argv[2]);',
          "  writeFileSync('/work/reached.txt', String(response.status));",
          "  console.log('REACHED', response.status);",
          '} catch (error) {',
          "  console.log('fetch failed', error.cause?.code ?? error.message);",
          '  process.exit(7);',
          '}',
          '',
        ].join('\n'),
      });
      const result = await run(candidate, { argv: ['node', 'net.mjs', url] });
      assert.equal(result.exitCode, 7);
      assert.match(result.output.text, /fetch failed/u);
      assert.doesNotMatch(result.output.text, /REACHED/u);
      assert.equal(connections, 0);

      // The listener is reachable from the host, so zero connections above is the sandbox's doing.
      const response = await fetch(url);
      assert.equal(await response.text(), 'reached');
      assert.equal(connections, 1);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('the sandbox inherits no environment from the host', async () => {
    const previous = process.env.TINYSDD_SECRET_PROBE;
    process.env.TINYSDD_SECRET_PROBE = 'x';
    try {
      const candidate = await makeDir({ 'env.mjs': 'console.log(JSON.stringify(process.env));\n' });
      // With git on the host the runner also sets GIT_CONFIG_NOSYSTEM; gitPath null pins the fixed set.
      const result = await run(candidate, { argv: ['node', 'env.mjs'] }, { gitPath: null });
      assert.equal(result.exitCode, 0);
      const environment = JSON.parse(result.output.text.trim());
      assert.equal(environment.TINYSDD_SECRET_PROBE, undefined);
      assert.doesNotMatch(result.output.text, /TINYSDD_SECRET_PROBE/u);
      // The four documented values, plus the PWD that bwrap adds for --chdir.
      assert.deepEqual(environment, {
        CI: '1',
        HOME: '/tmp',
        LANG: 'C.UTF-8',
        PATH: '/opt/node/bin:/usr/bin:/bin',
        PWD: '/work',
      });
      assert.deepEqual(Object.keys(environment).sort(), [...result.sandbox.env].sort());
    } finally {
      if (previous === undefined) delete process.env.TINYSDD_SECRET_PROBE;
      else process.env.TINYSDD_SECRET_PROBE = previous;
    }
  });

  test('the sandbox holds no capabilities and cannot see host processes', async () => {
    const candidate = await makeDir({
      'caps.mjs': [
        "import { readFileSync, readdirSync } from 'node:fs';",
        "const status = readFileSync('/proc/self/status', 'utf8');",
        "console.log(status.split('\\n').filter((line) => /^Cap(Eff|Prm|Bnd)/.test(line)).join('|'));",
        "console.log('pids', readdirSync('/proc').filter((name) => /^\\d+$/.test(name)).length);",
        '',
      ].join('\n'),
    });
    const result = await run(candidate, { argv: ['node', 'caps.mjs'] });
    assert.equal(result.exitCode, 0);
    assert.match(result.output.text, /CapPrm:\t0+\|CapEff:\t0+\|CapBnd:\t0+/u);
    // bwrap's init and the check itself; the host's processes are not visible.
    const visible = Number(/pids (\d+)/u.exec(result.output.text)[1]);
    assert.ok(visible >= 1 && visible <= 3, `${visible} processes visible`);
  });

  test('dependency mounts are read-only and the mount source is untouched', async () => {
    const dependencies = await makeDir({ 'pkg/index.js': 'module.exports = 42;\n' });
    const before = await snapshot(dependencies);
    const candidate = await makeDir({
      'write.mjs': [
        "import { writeFileSync } from 'node:fs';",
        'try {',
        "  writeFileSync('/work/node_modules/pkg/x', '1');",
        "  console.log('WROTE');",
        '} catch (error) {',
        "  console.log('write failed', error.code);",
        '  process.exit(5);',
        '}',
        '',
      ].join('\n'),
      'overwrite.mjs': [
        "import { writeFileSync, unlinkSync } from 'node:fs';",
        "const outcomes = [];",
        "for (const action of [() => writeFileSync('/work/node_modules/pkg/index.js', 'changed'), () => unlinkSync('/work/node_modules/pkg/index.js')]) {",
        "  try { action(); outcomes.push('done'); } catch (error) { outcomes.push(error.code); }",
        '}',
        'console.log(outcomes.join(","));',
        '',
      ].join('\n'),
    });
    const mounts = [{ source: dependencies, target: 'node_modules' }];

    const created = await run(candidate, { argv: ['node', 'write.mjs'] }, { dependencyMounts: mounts });
    assert.equal(created.exitCode, 5);
    assert.match(created.output.text, /write failed EROFS/u);
    assert.doesNotMatch(created.output.text, /WROTE/u);

    const changed = await run(candidate, { argv: ['node', 'overwrite.mjs'] }, { dependencyMounts: mounts });
    assert.equal(changed.output.text.trim(), 'EROFS,EROFS');

    assert.deepEqual(await snapshot(dependencies), before);
  });

  test('an executable inside a dependency mount runs, and the mounted package resolves', async () => {
    const dependencies = await makeDir({
      '.bin/tool': { content: '#!/usr/bin/env node\nconsole.log("tool ran", process.argv.slice(2).join(","), "pkg", require("pkg"));\n', mode: 0o755 },
      'pkg/index.js': 'module.exports = 42;\n',
    });
    const candidate = await makeDir({});
    const result = await run(candidate, { argv: ['node_modules/.bin/tool', 'a', 'b'] }, { dependencyMounts: [{ source: dependencies, target: 'node_modules' }] });
    assert.equal(result.exitCode, 0, result.output.text);
    assert.equal(result.output.text.trim(), 'tool ran a,b pkg 42');
  });

  test('a nested mount target is created inside the scratch copy', async () => {
    const dependencies = await makeDir({ 'pkg/index.js': 'module.exports = 7;\n' });
    const candidate = await makeDir({ 'packages/a/src.mjs': "import { createRequire } from 'node:module';\nconsole.log(createRequire(import.meta.url)('pkg'));\n" });
    const result = await run(candidate, { argv: ['node', 'packages/a/src.mjs'] }, { dependencyMounts: [{ source: dependencies, target: 'packages/a/node_modules' }] });
    assert.equal(result.exitCode, 0, result.output.text);
    assert.equal(result.output.text.trim(), '7');
  });

  // #280: the mount is bound once, read-only; /work/<target> is a directory of
  // links made inside the sandbox, with the tool caches as empty scratch.
  test('the cache folders at the top of a mount are writable scratch, the rest stays read-only (#280)', async () => {
    const root = await makeDir({
      'node_modules/pkg-a/package.json': '{"name":"pkg-a","type":"module","exports":"./index.mjs"}',
      'node_modules/pkg-a/index.mjs': "import { b } from 'pkg-b';\nexport const a = `a+${b}`;\n",
      'node_modules/pkg-b/package.json': '{"name":"pkg-b","type":"module","exports":"./index.mjs"}',
      'node_modules/pkg-b/index.mjs': "export const b = 'b';\n",
      'node_modules/@scope/kept/package.json': '{"name":"@scope/kept","type":"module","exports":"./index.mjs"}',
      'node_modules/@scope/kept/index.mjs': "export const kept = 'kept';\n",
      'node_modules/.vite/stale.json': '{"host":true}\n',
      'node_modules/.package-lock.json': '{}\n',
    });
    const dependencies = join(root, 'node_modules');
    await symlink('../../packages/core', join(dependencies, '@scope', 'core'));
    const candidate = await makeDir({
      'packages/core/package.json': '{"name":"@scope/core","type":"module","exports":"./index.mjs"}',
      'packages/core/index.mjs': "export const core = 'candidate core';\n",
      'probe.mjs': [
        "import { existsSync, mkdirSync, writeFileSync } from 'node:fs';",
        "import { a } from 'pkg-a';",
        "import { kept } from '@scope/kept';",
        "import { core } from '@scope/core';",
        "mkdirSync('node_modules/.vite-temp', { recursive: true });",
        "writeFileSync('node_modules/.vite-temp/config.mjs', 'export default {};');",
        "writeFileSync('node_modules/.vite/results.json', '{}');",
        "const outcomes = [];",
        "for (const file of ['node_modules/pkg-a/x', 'node_modules/@scope/kept/x', 'node_modules/.package-lock.json']) {",
        "  try { writeFileSync(file, 'x'); outcomes.push('wrote'); } catch (error) { outcomes.push(error.code); }",
        '}',
        "console.log(JSON.stringify({ a, kept, core, stale: existsSync('node_modules/.vite/stale.json'), outcomes }));",
        '',
      ].join('\n'),
    });
    const result = await run(candidate, { argv: ['node', 'probe.mjs'] }, { dependencyMounts: [{ source: dependencies, target: 'node_modules' }] });
    assert.equal(result.exitCode, 0, result.output.text);
    assert.deepEqual(JSON.parse(result.output.text.trim().split('\n').at(-1)), { a: 'a+b', kept: 'kept', core: 'candidate core', stale: false, outcomes: ['EROFS', 'EROFS', 'EROFS'] });
    // Nothing reached the project's own node_modules.
    assert.deepEqual((await readdir(dependencies)).sort(), ['.package-lock.json', '.vite', '@scope', 'pkg-a', 'pkg-b']);
    assert.deepEqual(await readdir(join(dependencies, '.vite')), ['stale.json']);
    assert.deepEqual((await readdir(join(dependencies, '@scope'))).sort(), ['core', 'kept']);
    assert.deepEqual((await readdir(join(dependencies, 'pkg-a'))).sort(), ['index.mjs', 'package.json']);
  });

  test('an empty mount source still gets a writable top level (#280)', async () => {
    const dependencies = await makeDir({});
    const candidate = await makeDir({ 'probe.mjs': "import { mkdirSync, writeFileSync } from 'node:fs';\nmkdirSync('node_modules/.vite-temp');\nwriteFileSync('node_modules/.vite-temp/c.mjs', 'x');\nconsole.log('ok');\n" });
    const result = await run(candidate, { argv: ['node', 'probe.mjs'] }, { dependencyMounts: [{ source: dependencies, target: 'node_modules' }] });
    assert.equal(result.output.text.trim(), 'ok');
    assert.deepEqual(await readdir(dependencies), []);
  });

  // The review's measurements: a bind per entry grew quadratically and bwrap
  // refused near 3,000 arguments-worth of entries.
  test('a mount of thousands of top-level entries starts quickly (#280)', async () => {
    const dependencies = await makeDir({ 'real/package.json': '{"name":"real","type":"module","exports":"./i.mjs"}', 'real/i.mjs': 'export const v = 42;\n' });
    await Promise.all(Array.from({ length: 4000 }, (_, index) => mkdir(join(dependencies, `entry-${String(index).padStart(5, '0')}`))));
    const candidate = await makeDir({ 'probe.mjs': "import { readdirSync } from 'node:fs';\nimport { v } from 'real';\nconsole.log(JSON.stringify({ v, entries: readdirSync('node_modules').length }));\n" });
    const started = Date.now();
    const result = await run(candidate, { argv: ['node', 'probe.mjs'] }, { dependencyMounts: [{ source: dependencies, target: 'node_modules' }] });
    assert.equal(result.exitCode, 0, result.output.text);
    assert.deepEqual(JSON.parse(result.output.text.trim()), { v: 42, entries: 4001 });
    assert.ok(Date.now() - started < 45000, `took ${Date.now() - started} ms`);
  });

  test('entry names with any byte, a top-level file and a top-level link work in a mount (#280)', async () => {
    const dependencies = await makeDir({ 'pkg/i.mjs': 'export const v = 1;\n', 'top.json': '{"top":1}\n', 'a b/x': 'x', '-dash/x': 'x' });
    await mkdir(join(dependencies, 'new\nline'));
    await symlink('pkg', join(dependencies, 'alias'));
    let raw = true;
    try {
      await execFileAsync('/bin/sh', ['-c', 'mkdir "$1"/$(printf \'bad\\377name\')', 'sh', dependencies]);
    } catch {
      raw = false;
    }
    const candidate = await makeDir({
      'probe.mjs': [
        "import { readFileSync, readdirSync, writeFileSync } from 'node:fs';",
        "const names = readdirSync('node_modules', { encoding: 'buffer' }).map((name) => name.toString('latin1')).sort();",
        "let write; try { writeFileSync('node_modules/top.json', 'x'); write = 'wrote'; } catch (error) { write = error.code; }",
        "console.log(JSON.stringify({ names, top: readFileSync('node_modules/top.json', 'utf8'), alias: readFileSync('node_modules/alias/i.mjs', 'utf8'), write }));",
        '',
      ].join('\n'),
    });
    const result = await run(candidate, { argv: ['node', 'probe.mjs'] }, { dependencyMounts: [{ source: dependencies, target: 'node_modules' }] });
    assert.equal(result.exitCode, 0, result.output.text);
    const seen = JSON.parse(result.output.text.trim());
    const expected = ['-dash', 'a b', 'alias', 'new\nline', 'pkg', 'top.json', ...(raw ? ['bad\xffname'] : [])].sort();
    assert.deepEqual(seen.names, expected);
    assert.equal(seen.top, '{"top":1}\n');
    assert.equal(seen.alias, 'export const v = 1;\n');
    assert.equal(seen.write, 'EROFS');
  });

  test('a mount that cannot be linked is a setup failure, not a partial mount (#280)', async () => {
    // Long names make every link a page of the /work tmpfs: 6,000 of them exceed the 16 MiB of headroom.
    const dependencies = await makeDir({});
    await Promise.all(Array.from({ length: 6000 }, (_, index) => mkdir(join(dependencies, `${String(index).padStart(4, '0')}${'x'.repeat(240)}`))));
    const candidate = await makeDir({ 'probe.mjs': "console.log('ran');\n" });
    await assert.rejects(
      run(candidate, { argv: ['node', 'probe.mjs'] }, { dependencyMounts: [{ source: dependencies, target: 'node_modules' }], limits: { scratchBytes: 1024 * 1024 } }),
      (error) => error.code === 'CHECK_RUNNER_UNAVAILABLE' && /preparing the dependency mounts failed/u.test(JSON.stringify(error.details)),
    );
  });

  test('a candidate that fills its scratch budget still gets its mount links (#280)', async () => {
    const dependencies = await makeDir({});
    await Promise.all(Array.from({ length: 40 }, (_, index) => mkdir(join(dependencies, `${String(index).padStart(2, '0')}${'y'.repeat(200)}`))));
    const candidate = await makeDir({ 'big.bin': 'z'.repeat(2 * 1024 * 1024 - 16 * 1024), 'probe.mjs': "import { readdirSync } from 'node:fs';\nconsole.log(readdirSync('node_modules').length);\n" });
    const result = await run(candidate, { argv: ['node', 'probe.mjs'] }, { dependencyMounts: [{ source: dependencies, target: 'node_modules' }], limits: { scratchBytes: 2 * 1024 * 1024 } });
    assert.equal(result.exitCode, 0, result.output.text);
    assert.equal(result.output.text.trim(), '40');
  });

  test('with two mounts every sibling link sees the directories the other mount creates (#280)', async () => {
    const first = await makeDir({ 'ws-user/index.js': "module.exports = require('../via');\n" });
    // Followed from inside the first mount's bind, this lands in the second mount's target.
    await symlink('../packages/app/node_modules/inner', join(first, 'via'));
    const second = await makeDir({ 'inner/index.js': 'module.exports = 5;\n' });
    // The candidate has no packages directory: the second mount creates it.
    const candidate = await makeDir({ 'probe.cjs': "console.log(require('ws-user'));\n" });
    const result = await run(candidate, { argv: ['node', 'probe.cjs'] }, { dependencyMounts: [{ source: first, target: 'node_modules' }, { source: second, target: 'packages/app/node_modules' }] });
    assert.equal(result.exitCode, 0, result.output.text);
    assert.equal(result.output.text.trim(), '5');
  });

  test('a nested mount target keeps .bin working and its caches writable (#280)', async () => {
    const dependencies = await makeDir({
      'tool/cli.mjs': { content: "#!/opt/node/bin/node\nimport { mkdirSync } from 'node:fs';\nmkdirSync('packages/app/node_modules/.vite-temp');\nconsole.log('tool ran', process.argv.slice(2).join(','));\n", mode: 0o755 },
      'other/index.js': 'module.exports = 3;\n',
    });
    await mkdir(join(dependencies, '.bin'));
    await symlink('../tool/cli.mjs', join(dependencies, '.bin', 'tool'));
    const candidate = await makeDir({ 'packages/app/src/a.js': "console.log(require('other'));\n" });
    const bin = await run(candidate, { argv: ['packages/app/node_modules/.bin/tool', 'a', 'b'] }, { dependencyMounts: [{ source: dependencies, target: 'packages/app/node_modules' }] });
    assert.equal(bin.exitCode, 0, bin.output.text);
    assert.equal(bin.output.text.trim(), 'tool ran a,b');
    const required = await run(candidate, { argv: ['node', 'packages/app/src/a.js'] }, { dependencyMounts: [{ source: dependencies, target: 'packages/app/node_modules' }] });
    assert.equal(required.output.text.trim(), '3');
    const viaNode = await run(candidate, { argv: ['node', 'packages/app/node_modules/.bin/tool', 'x'] }, { dependencyMounts: [{ source: dependencies, target: 'packages/app/node_modules' }] });
    assert.equal(viaNode.output.text.trim(), 'tool ran x');
    assert.deepEqual((await readdir(dependencies)).sort(), ['.bin', 'other', 'tool']);
  });

  // Workspace packages: node_modules/@scope/core -> ../../packages/core.
  test('workspace links resolve into the work copy for candidate code, workspace packages and third-party packages (#280)', async () => {
    const dependencies = await makeDir({
      'third/package.json': '{"name":"third","type":"module","exports":"./index.mjs"}',
      // (c) a third-party package importing a workspace package (peer or plugin pattern)
      'third/index.mjs': "import { core } from '@scope/core';\nexport const viaThird = `third sees ${core}`;\n",
      'leaf/package.json': '{"name":"leaf","type":"module","exports":"./index.mjs"}',
      'leaf/index.mjs': "export const leaf = 'leaf';\n",
    });
    await mkdir(join(dependencies, '@scope'));
    await symlink('../../packages/core', join(dependencies, '@scope', 'core'));
    await symlink('../packages/direct', join(dependencies, 'direct'));
    const candidate = await makeDir({
      'packages/core/package.json': '{"name":"@scope/core","type":"module","exports":"./index.mjs"}',
      // (b) a workspace package importing a third-party package
      'packages/core/index.mjs': "import { leaf } from 'leaf';\nexport const core = `candidate core + ${leaf}`;\n",
      'packages/direct/package.json': '{"name":"direct","type":"module","exports":"./index.mjs"}',
      'packages/direct/index.mjs': "export const direct = 'candidate direct';\n",
      'probe.mjs': [
        "import { realpathSync } from 'node:fs';",
        "import { core } from '@scope/core';",
        "import { direct } from 'direct';",
        "import { viaThird } from 'third';",
        "console.log(JSON.stringify({ core, direct, viaThird, real: realpathSync('node_modules/@scope/core'), thirdReal: realpathSync('node_modules/third') }));",
        '',
      ].join('\n'),
    });
    const result = await run(candidate, { argv: ['node', 'probe.mjs'] }, { dependencyMounts: [{ source: dependencies, target: 'node_modules' }] });
    assert.equal(result.exitCode, 0, result.output.text);
    const seen = JSON.parse(result.output.text.trim());
    // (a) candidate code, (b) workspace package -> third party, (c) third party -> workspace package
    assert.equal(seen.core, 'candidate core + leaf');
    assert.equal(seen.direct, 'candidate direct');
    assert.equal(seen.viaThird, 'third sees candidate core + leaf');
    assert.equal(seen.real, '/work/packages/core');
    assert.match(seen.thirdReal, /\/node_modules\/third$/u);
  });

  test('inside one run the top level can be shadowed, and nothing reaches the project (#280)', async () => {
    const dependencies = await makeDir({ 'pkg/package.json': '{"name":"pkg","type":"module","exports":"./i.mjs"}', 'pkg/i.mjs': "export const v = 'real';\n" });
    const candidate = await makeDir({
      'probe.mjs': [
        "import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';",
        "rmSync('node_modules/pkg');",
        "mkdirSync('node_modules/pkg');",
        "writeFileSync('node_modules/pkg/package.json', '{\"name\":\"pkg\",\"type\":\"module\",\"exports\":\"./i.mjs\"}');",
        "writeFileSync('node_modules/pkg/i.mjs', \"export const v = 'shadow';\");",
        "const { v } = await import('pkg');",
        "renameSync('node_modules', 'aside');",
        "console.log(v);",
        '',
      ].join('\n'),
    });
    const result = await run(candidate, { argv: ['node', 'probe.mjs'] }, { dependencyMounts: [{ source: dependencies, target: 'node_modules' }] });
    assert.equal(result.exitCode, 0, result.output.text);
    assert.equal(result.output.text.trim(), 'shadow');
    assert.deepEqual(await readdir(dependencies), ['pkg']);
    assert.equal(await readFile(join(dependencies, 'pkg', 'i.mjs'), 'utf8'), "export const v = 'real';\n");
  });

  test('the candidate is copied faithfully, and the source is never modified', async () => {
    const files = {
      'data.txt': 'original\n',
      'sub/keep.txt': 'keep\n',
      'deep/er/file.txt': 'deep\n',
      'exec.sh': { content: '#!/bin/sh\n', mode: 0o755 },
      'mutate.mjs': [
        "import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';",
        "if (existsSync('/work/new.txt')) { console.log('DIRTY'); process.exit(3); }",
        "mkdirSync('/work/emptydir', { recursive: true });",
        "console.log('copy', readFileSync('/work/deep/er/file.txt', 'utf8').trim(), statSync('/work/exec.sh').mode & 0o100);",
        "writeFileSync('/work/data.txt', 'changed');",
        "writeFileSync('/work/new.txt', 'new');",
        "rmSync('/work/sub', { recursive: true });",
        "console.log('now', readFileSync('/work/data.txt', 'utf8'));",
        '',
      ].join('\n'),
    };
    const candidate = await makeDir(files);
    await mkdir(join(candidate, 'empty'));
    const before = await snapshot(candidate);
    const modeBefore = (await stat(join(candidate, 'exec.sh'))).mode;

    const first = await run(candidate, { argv: ['node', 'mutate.mjs'] });
    assert.equal(first.exitCode, 0, first.output.text);
    assert.match(first.output.text, /copy deep 64/u);
    assert.match(first.output.text, /now changed/u);
    assert.deepEqual(await snapshot(candidate), before);
    assert.equal((await stat(join(candidate, 'exec.sh'))).mode, modeBefore);

    // A second run starts from a fresh copy, not from what the first one left.
    const second = await run(candidate, { argv: ['node', 'mutate.mjs'] });
    assert.equal(second.exitCode, 0, second.output.text);
    assert.doesNotMatch(second.output.text, /DIRTY/u);
    assert.deepEqual(await snapshot(candidate), before);
  });

  test('the host copy is mounted read-only at /input and /work is a separate tmpfs', async () => {
    const candidate = await makeDir({
      't.test.mjs': PASSING_TEST,
      'probe.mjs': [
        "import { readFileSync, writeFileSync, readdirSync } from 'node:fs';",
        'const outcomes = [];',
        "for (const action of [() => writeFileSync('/input/new.txt', 'x'), () => writeFileSync('/input/t.test.mjs', 'x')]) {",
        "  try { action(); outcomes.push('wrote'); } catch (error) { outcomes.push(error.code); }",
        '}',
        "console.log(outcomes.join(','), readFileSync('/input/t.test.mjs', 'utf8') === readFileSync('/work/t.test.mjs', 'utf8'));",
        "writeFileSync('/work/t.test.mjs', 'changed in /work');",
        "console.log(readFileSync('/input/t.test.mjs', 'utf8').startsWith('import test'), readdirSync('/work').includes('probe.mjs'));",
        '',
      ].join('\n'),
    });
    const result = await run(candidate, { argv: ['node', 'probe.mjs'] });
    assert.equal(result.exitCode, 0, result.output.text);
    assert.equal(result.output.text, 'EROFS,EROFS true\ntrue true\n');
  });

  test('/work is size-limited while the check runs, and the host copy never grows', async () => {
    const script = [
      "import { writeFileSync } from 'node:fs';",
      'const chunk = Buffer.alloc(64 * 1024 * 1024, 1);',
      'let written = 0;',
      "let code = 'no error';",
      'for (let index = 0; index < 4; index += 1) {',
      '  try {',
      '    writeFileSync(`/work/big${index}`, chunk);',
      '    written += 64;',
      '  } catch (error) {',
      '    code = error.code;',
      '    break;',
      '  }',
      '}',
      'console.log(`written ${written} ${code}`);',
      '',
    ].join('\n');
    const candidate = await makeDir({ 'fill.mjs': script });
    let largest = 0;
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        largest = Math.max(largest, await treeBytes(scratchRoot));
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    })();
    let result;
    try {
      result = await run(candidate, { argv: ['node', 'fill.mjs'] }, { limits: { scratchBytes: 128 * MIB, fileSizeBytes: 128 * MIB } });
    } finally {
      sampling = false;
      await sampler;
    }
    assert.equal(result.exitCode, 0, result.output.text);
    // 64 MiB fit next to the candidate; the next file runs out of space in the tmpfs.
    assert.match(result.output.text, /written 64 ENOSPC/u);
    // What the host holds is the copy of the candidate and the fixed hosts
    // file, and nothing the check wrote.
    assert.ok(largest > 0, 'the sampler never saw the host copy');
    const hostsBytes = Buffer.byteLength('127.0.0.1 localhost\n::1 localhost\n');
    assert.ok(largest <= Buffer.byteLength(script) + hostsBytes, `the host scratch grew to ${largest} bytes`);
  });

  test('a timeout kills the process group and the sandbox, and reports timedOut', async () => {
    const token = `tinysdd-leak-${process.pid}-${Date.now()}`;
    const candidate = await makeDir({
      'loop.mjs': [
        "import { spawn } from 'node:child_process';",
        "spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', process.argv[2]], { stdio: 'ignore' });",
        "console.log('spawned');",
        'for (;;) {}',
        '',
      ].join('\n'),
    });
    const started = Date.now();
    const result = await run(candidate, { argv: ['node', 'loop.mjs', token], timeoutMs: 1500 });
    const elapsed = Date.now() - started;
    assert.equal(result.timedOut, true);
    assert.ok(elapsed < 5000, `returned after ${elapsed} ms`);
    assert.ok(result.exitCode === null || result.signal !== null);
    assert.equal(result.signal, 'SIGKILL');
    assert.match(result.output.text, /spawned/u);

    // Neither the busy loop nor its child may outlive the call.
    let remaining = await processesMatching(token);
    for (let attempt = 0; attempt < 30 && remaining.length > 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      remaining = await processesMatching(token);
    }
    assert.deepEqual(remaining, []);
  });

  test('an abort cancels the sandbox process group and removes its scratch copy', async () => {
    const token = `tinysdd-abort-${process.pid}-${Date.now()}`;
    const candidate = await makeDir({
      'loop.mjs': [
        "import { spawn } from 'node:child_process';",
        "spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', process.argv[2]], { stdio: 'ignore' });",
        "console.log('started');",
        'for (;;) {}',
        '',
      ].join('\n'),
    });
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), 700);
    try {
      let result;
      try {
        result = await run(candidate, { argv: ['node', 'loop.mjs', token], timeoutMs: 60_000 }, { signal: controller.signal });
      } catch (error) {
        assert.equal(error.code, 'CHECK_CANCELLED');
      }
      if (result) {
        assert.equal(result.signal, 'SIGKILL');
        assert.equal(result.timedOut, false);
      }
      let remaining = await processesMatching(token);
      for (let attempt = 0; attempt < 30 && remaining.length > 0; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        remaining = await processesMatching(token);
      }
      assert.deepEqual(remaining, []);
    } finally {
      clearTimeout(abortTimer);
    }
  });

  test('an abort during namespace preparation stops the probe before spawning the sandbox', async () => {
    const token = `tinysdd-probe-abort-${process.pid}-${Date.now()}`;
    const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
    const probeRuns = join(fixtures, `${token}.runs`);
    const bwrapPath = await stubExecutable([
      `count=$(cat '${probeRuns}' 2>/dev/null || printf '0')`,
      'count=$((count + 1))',
      `printf '%s\\n' "$count" > '${probeRuns}'`,
      `if [ "$count" -eq 1 ]; then exec /bin/sh -c 'sleep 2' '${token}'; fi`,
      'exit 0',
    ].join('\n'));
    const prlimitPath = await stubExecutable('exit 0');
    const controller = new AbortController();
    const pending = run(candidate, {}, { bwrapPath, signal: controller.signal }).then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    let settled = false;
    pending.then(() => { settled = true; });
    let probeStartedAt;
    for (let attempt = 0; attempt < 200 && !settled; attempt += 1) {
      if (await readFile(probeRuns, 'utf8').then((value) => value === '1\n', () => false)) {
        probeStartedAt = Date.now();
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (probeStartedAt === undefined) {
      controller.abort();
      await pending;
      assert.fail('namespace probe did not start before the test deadline');
    }
    controller.abort();
    const outcome = await pending;
    assert.equal(outcome.error?.code, 'CHECK_CANCELLED');
    assert.ok(Date.now() - probeStartedAt < 1500, 'namespace preparation ignored cancellation');
    let remaining = await processesMatching(token);
    for (let attempt = 0; attempt < 20 && remaining.length > 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      remaining = await processesMatching(token);
    }
    assert.deepEqual(remaining, []);
    const result = await run(candidate, {}, { bwrapPath, prlimitPath });
    assert.equal(result.exitCode, 0);
    assert.equal(await readFile(probeRuns, 'utf8'), '2\n');
  });

  test('concurrent namespace preparation keeps cancellation scoped to its probe', async () => {
    const firstToken = `tinysdd-probe-first-${process.pid}-${Date.now()}`;
    const secondToken = `tinysdd-probe-second-${process.pid}-${Date.now()}`;
    const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
    const probeRuns = join(fixtures, `${firstToken}.runs`);
    const bwrapPath = await stubExecutable([
      `count=$(cat '${probeRuns}' 2>/dev/null || printf '0')`,
      'count=$((count + 1))',
      `printf '%s\\n' "$count" > '${probeRuns}'`,
      `if [ "$count" -eq 1 ]; then exec /bin/sh -c 'sleep 3; exit 0' '${firstToken}'; fi`,
      `if [ "$count" -eq 2 ]; then exec /bin/sh -c 'sleep 3; exit 0' '${secondToken}'; fi`,
      'exit 0',
    ].join('\n'));
    const prlimitPath = await stubExecutable('exit 0');
    const firstController = new AbortController();
    const secondController = new AbortController();
    let firstSettled = false;
    const first = run(candidate, {}, { bwrapPath, prlimitPath, signal: firstController.signal }).then(
      (value) => { firstSettled = true; return { value }; },
      (error) => { firstSettled = true; return { error }; },
    );
    let second;
    try {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        if (await readFile(probeRuns, 'utf8').then((value) => value === '1\n', () => false)) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
        if (attempt === 199) assert.fail('first namespace probe did not start before the test deadline');
      }
      second = run(candidate, {}, { bwrapPath, prlimitPath, signal: secondController.signal }).then(
        (value) => ({ value }),
        (error) => ({ error }),
      );
      for (let attempt = 0; attempt < 200; attempt += 1) {
        if (await readFile(probeRuns, 'utf8').then((value) => value === '2\n', () => false)) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
        if (attempt === 199) assert.fail('second namespace probe did not start before the test deadline');
      }
      const abortedAt = Date.now();
      secondController.abort();
      const secondOutcome = await second;
      assert.equal(secondOutcome.error?.code, 'CHECK_CANCELLED');
      assert.ok(Date.now() - abortedAt < 1500, 'the second probe shared the first probe cancellation owner');
      assert.equal(firstSettled, false, 'cancelling the second probe cancelled the first probe');

      const secondRemaining = await processesMatching(secondToken);
      assert.deepEqual(secondRemaining, []);
      const firstRemaining = await processesMatching(firstToken);
      assert.ok(firstRemaining.length > 0, 'the first probe was reaped by the second cancellation');

      const firstOutcome = await first;
      assert.equal(firstOutcome.error, undefined);
      assert.equal(firstOutcome.value.exitCode, 0);
      assert.deepEqual(await processesMatching(firstToken), []);
    } finally {
      firstController.abort();
      secondController.abort();
      await first;
      if (second) await second;
    }
  });

  test('the address-space limit stops a runaway allocation without a timeout', async () => {
    const candidate = await makeDir({
      'alloc.mjs': [
        'const kept = [];',
        'let mib = 0;',
        'for (;;) {',
        // allocUnsafe only reserves address space, so the host's memory stays free.
        '  kept.push(Buffer.allocUnsafe(256 * 1024 * 1024));',
        '  mib += 256;',
        '  console.log(`allocated ${mib}`);',
        '}',
        '',
      ].join('\n'),
    });
    const result = await run(candidate, { argv: ['node', 'alloc.mjs'], timeoutMs: 60000 }, { limits: { addressSpaceBytes: 3 * 1024 * MIB } });
    assert.equal(result.timedOut, false);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.limits.addressSpaceBytes, 3 * 1024 * MIB);
    // Node started and allocated, and stopped short of the limit.
    const allocated = [...result.output.text.matchAll(/allocated (\d+)/gu)].map((match) => Number(match[1]));
    assert.ok(allocated.length > 0, result.output.text);
    assert.ok(Math.max(...allocated) < 3 * 1024, `allocated ${Math.max(...allocated)} MiB`);
  });

  test('memory-backed mounts are size-limited and /dev is read-only', async () => {
    const candidate = await makeDir({
      'fill.mjs': [
        "import { appendFileSync, writeFileSync } from 'node:fs';",
        'const chunk = Buffer.alloc(1024 * 1024, 1);',
        "for (const directory of ['/tmp', '/dev/shm']) {",
        '  let written = 0;',
        '  let code = \'no error\';',
        '  try {',
        '    for (let index = 0; index < 16; index += 1) {',
        "      appendFileSync(`${directory}/fill`, chunk);",
        '      written += 1;',
        '    }',
        '  } catch (error) {',
        '    code = error.code;',
        '  }',
        '  console.log(directory, code, written);',
        '}',
        'try {',
        "  writeFileSync('/dev/new-file', 'x');",
        "  console.log('/dev wrote');",
        '} catch (error) {',
        "  console.log('/dev', error.code);",
        '}',
        '',
      ].join('\n'),
    });
    const result = await run(candidate, { argv: ['node', 'fill.mjs'] }, { limits: { tmpfsBytes: 4 * MIB } });
    assert.equal(result.exitCode, 0, result.output.text);
    assert.match(result.output.text, /^\/tmp ENOSPC 4$/mu);
    assert.match(result.output.text, /^\/dev\/shm ENOSPC 4$/mu);
    assert.match(result.output.text, /^\/dev EROFS$/mu);
  });

  test('the process limit stops a spawn loop', async () => {
    const candidate = await makeDir({
      'spawn.mjs': [
        "import { spawn } from 'node:child_process';",
        'const children = [];',
        'let failure = null;',
        'for (let index = 0; index < 400 && !failure; index += 1) {',
        "  const child = spawn('/usr/bin/sleep', ['5'], { stdio: 'ignore' });",
        "  child.on('error', (error) => { failure = error; });",
        '  children.push(child);',
        '  await new Promise((resolve) => setTimeout(resolve, 10));',
        '}',
        'await new Promise((resolve) => setTimeout(resolve, 200));',
        "for (const child of children) child.kill('SIGKILL');",
        "console.log('spawned', children.length, failure?.code ?? 'no failure');",
        'process.exit(failure ? 6 : 0);',
        '',
      ].join('\n'),
    });
    // maxProcesses is what the check may add; the runner puts the uid's current
    // task count under it, so this works however busy the account already is.
    const result = await run(candidate, { argv: ['node', 'spawn.mjs'] }, { limits: { maxProcesses: 100 } });
    assert.equal(result.exitCode, 6, result.output.text);
    assert.match(result.output.text, /spawned \d+ EAGAIN/u);
    const spawned = Number(/spawned (\d+)/u.exec(result.output.text)[1]);
    // Other processes of this user that exit after the baseline add headroom, so
    // the exact count varies under load; the limit only has to stop the loop.
    assert.ok(spawned > 0 && spawned < 400, `${spawned} children were spawned`);
  });

  test('a uid that already runs more than maxProcesses tasks can still start a check', async () => {
    // A fixed limit of 512 would make bwrap fail to start here, which is what a
    // busy desktop account looks like. The sleepers belong to the uid the check
    // runs as, which for a root caller is not the caller's.
    const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
    const sleepers = Array.from({ length: 520 }, () => spawn('/usr/bin/sleep', ['60'], { stdio: 'ignore', ...AS_TARGET }));
    try {
      await Promise.all(sleepers.map((sleeper) => new Promise((resolve) => sleeper.once('spawn', resolve))));
      const result = await run(candidate, {});
      assert.equal(result.exitCode, 0, result.output.text);
      assert.ok(result.sandbox.processBaseline > 512, `baseline ${result.sandbox.processBaseline}`);
    } finally {
      for (const sleeper of sleepers) sleeper.kill('SIGKILL');
    }
  });

  test('the process limit is the task count of the uid the check runs as, plus maxProcesses', async () => {
    const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
    const dump = join(fixtures, `nproc-${counter}.txt`);
    const prlimitPath = await stubExecutable(`printf '%s\\n' "$@" > '${dump}'`);
    const limitOf = async (limits) => {
      const result = await run(candidate, {}, { prlimitPath, limits });
      const nproc = (await readFile(dump, 'utf8')).split('\n').find((line) => line.startsWith('--nproc='));
      return { result, nproc: Number(nproc.slice('--nproc='.length)) };
    };

    const quiet = await limitOf({ maxProcesses: 100 });
    assert.equal(quiet.nproc, quiet.result.sandbox.processBaseline + 100);
    assert.equal(quiet.result.limits.maxProcesses, 100);
    assert.deepEqual(quiet.result.sandbox.runAs, TARGET);

    // Other tasks of the uid the check runs as, started by the test, raise the
    // baseline. Tasks of the caller do not: for a root caller they are root's.
    const sleepers = Array.from({ length: 150 }, () => spawn('/usr/bin/sleep', ['30'], { stdio: 'ignore', ...AS_TARGET }));
    try {
      await Promise.all(sleepers.map((sleeper) => new Promise((resolve) => sleeper.once('spawn', resolve))));
      const busy = await limitOf({ maxProcesses: 100 });
      assert.equal(busy.nproc, busy.result.sandbox.processBaseline + 100);
      assert.ok(busy.result.sandbox.processBaseline >= quiet.result.sandbox.processBaseline + 100, `${quiet.result.sandbox.processBaseline} -> ${busy.result.sandbox.processBaseline}`);
    } finally {
      for (const sleeper of sleepers) sleeper.kill('SIGKILL');
    }
  });

  test('output is capped: the last stored bytes and a tail with an omission marker', async () => {
    const candidate = await makeDir({
      'big.mjs': [
        "const block = `${'x'.repeat(63)}\\n`.repeat(1024);",
        'for (let index = 0; index < 48; index += 1) process.stdout.write(block);',
        "process.stdout.write('LAST LINE\\n');",
        '',
      ].join('\n'),
    });
    const result = await run(candidate, { argv: ['node', 'big.mjs'] });
    assert.equal(result.exitCode, 0);
    const total = 3 * MIB + 'LAST LINE\n'.length;
    assert.equal(result.output.totalBytes, total);
    assert.equal(result.output.truncated, true);
    assert.equal(result.output.storedBytes, MIB);
    assert.equal(Buffer.byteLength(result.output.text), MIB);
    assert.ok(result.output.text.endsWith('LAST LINE\n'));
    const marker = `[... ${total - 16 * 1024} earlier bytes omitted ...]\n`;
    assert.ok(result.output.tail.startsWith(marker), result.output.tail.slice(0, 80));
    assert.ok(result.output.tail.endsWith('LAST LINE\n'));
    assert.equal(Buffer.byteLength(result.output.tail), Buffer.byteLength(marker) + 16 * 1024);
  });

  test('output limits are overridable and multibyte characters are not split', async () => {
    const candidate = await makeDir({ 'utf.mjs': "process.stdout.write('é'.repeat(100) + '\\n');\n" });
    const result = await run(candidate, { argv: ['node', 'utf.mjs'] }, { limits: { storedOutputBytes: 51, returnedTailBytes: 21 } });
    assert.equal(result.output.totalBytes, 201);
    assert.equal(result.output.truncated, true);
    assert.doesNotMatch(result.output.text, /\uFFFD/u);
    assert.doesNotMatch(result.output.tail, /\uFFFD/u);
    assert.ok(result.output.storedBytes <= 51);
    assert.match(result.output.tail, /^\[\.\.\. \d+ earlier bytes omitted \.\.\.\]\n(é)+\n$/u);
  });

  test('the check never has root\'s identity', async () => {
    const candidate = await makeDir({
      'who.mjs': [
        "import { readFileSync } from 'node:fs';",
        "const status = readFileSync('/proc/self/status', 'utf8');",
        "console.log(JSON.stringify({ uid: process.getuid(), gid: process.getgid(), euid: process.geteuid(), egid: process.getegid(), groups: process.getgroups(), status: status.split('\\n').filter((line) => /^(Uid|Gid|Groups|NoNewPrivs):/.test(line)) }));",
        '',
      ].join('\n'),
    });
    const result = await run(candidate, { argv: ['node', 'who.mjs'] });
    assert.equal(result.exitCode, 0, result.output.text);
    const seen = JSON.parse(result.output.text.trim());
    assert.notEqual(seen.uid, 0);
    assert.notEqual(seen.euid, 0);
    assert.notEqual(seen.gid, 0);
    assert.deepEqual([seen.uid, seen.euid], [TARGET.uid, TARGET.uid]);
    assert.deepEqual([seen.gid, seen.egid], [TARGET.gid, TARGET.gid]);
    assert.ok(!seen.groups.includes(0), `supplementary groups ${seen.groups}`);
    assert.deepEqual(result.sandbox.runAs, TARGET);
    // The saved ids are not root's either, so the drop cannot be undone.
    assert.ok(seen.status.some((line) => /^Uid:\t(\d+)\t\1\t\1\t\1$/u.test(line) && !line.includes('\t0')), seen.status.join(' | '));
  });

  test('a root caller can run as another uid through runAs', { skip: AS_ROOT ? false : 'only a root caller can switch users' }, async () => {
    const candidate = await makeDir({ 'who.mjs': 'console.log(process.getuid(), process.getgid());\n' });
    const result = await run(candidate, { argv: ['node', 'who.mjs'] }, { runAs: { uid: 65533, gid: 65532 } });
    assert.equal(result.exitCode, 0, result.output.text);
    assert.equal(result.output.text.trim(), '65533 65532');
    assert.deepEqual(result.sandbox.runAs, { uid: 65533, gid: 65532 });
  });

  test('an unprivileged caller may name itself in runAs', { skip: AS_ROOT ? 'a root caller always drops' : false }, async () => {
    const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
    const result = await run(candidate, {}, { runAs: TARGET });
    assert.equal(result.exitCode, 0, result.output.text);
    assert.deepEqual(result.sandbox.runAs, TARGET);
    assert.equal(result.sandbox.setpriv, null);
  });

  test('the scratch copy is handed to the uid the check runs as, and stays private', { skip: AS_ROOT ? false : 'nothing is handed over without a drop' }, async () => {
    const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
    const dump = join(fixtures, `owner-${counter}.txt`);
    // The stub prlimit runs as the target uid after the drop and records what it can see.
    const prlimitPath = await stubExecutable(`id -u > '${dump}'\nfor path in "${scratchRoot}"/tinysdd-check-*; do stat -c '%u:%g %a' "$path" "$path/input" >> '${dump}'; stat -c '%u:%g' "$path/input/t.test.mjs" >> '${dump}'; done`);
    const result = await run(candidate, {}, { prlimitPath });
    assert.equal(result.exitCode, 0);
    const lines = (await readFile(dump, 'utf8')).trim().split('\n');
    assert.equal(lines[0], String(TARGET.uid));
    assert.deepEqual(lines.slice(1), [`${TARGET.uid}:${TARGET.gid} 700`, `${TARGET.uid}:${TARGET.gid} 700`, `${TARGET.uid}:${TARGET.gid}`]);
  });

  describe('validation refuses before anything runs', () => {
    // The stub stands in for bwrap and records any invocation: a refusal must
    // leave no marker, and no scratch directory (checked after every test).
    async function assertRefused(message, build) {
      counter += 1;
      const marker = join(fixtures, `invoked-${counter}`);
      const bwrapPath = await stubExecutable(`touch '${marker}'`);
      const options = await build();
      await assert.rejects(runCheck({ tempRoot: scratchRoot, bwrapPath, ...options }), (error) => {
        assert.equal(error.code, 'CHECK_INVALID', error.message);
        assert.match(error.message, message);
        return true;
      });
      await assert.rejects(stat(marker), { code: 'ENOENT' });
    }

    async function withCandidate(overrides = {}) {
      const dependencies = await makeDir({ '.bin/tool': { content: '#!/bin/sh\n', mode: 0o755 } });
      return {
        candidateDir: await makeDir({ 't.test.mjs': PASSING_TEST }),
        check: VALID_CHECK,
        dependencyMounts: [{ source: dependencies, target: 'node_modules' }],
        ...overrides,
      };
    }

    const checkCases = [
      ['a string argv', /argv must be a nonempty array/u, { argv: 'node --test t.test.mjs' }],
      ['an empty argv', /argv must be a nonempty array/u, { argv: [] }],
      ['a non-string argv element', /argv\[1\]/u, { argv: ['node', 3] }],
      ['an empty argv element', /argv\[1\]/u, { argv: ['node', ''] }],
      ['a NUL in argv', /argv\[1\].*NUL/u, { argv: ['node', 'a\0b'] }],
      ['argv[0] outside the mounts', /declared dependency mount/u, { argv: ['scripts/run.sh'] }],
      ['argv[0] a bare command', /declared dependency mount/u, { argv: ['sh', '-c', 'true'] }],
      ['argv[0] absolute', /argv\[0\].*project-relative/u, { argv: ['/usr/bin/env', 'node'] }],
      ['argv[0] with ..', /argv\[0\].*parent/u, { argv: ['node_modules/../t.test.mjs'] }],
      ['argv[0] in .git', /argv\[0\].*\.git/u, { argv: ['node_modules/.git/hook'] }],
      ['argv[0] in .tinysdd', /argv\[0\].*\.tinysdd/u, { argv: ['node_modules/.tinysdd/x'] }],
      ['argv[0] not normalized', /normalized/u, { argv: ['./node_modules/.bin/tool'] }],
      ['argv[0] naming the mount itself', /declared dependency mount/u, { argv: ['node_modules'] }],
      ['a missing id', /check\.id/u, { id: undefined }],
      ['a timeout below 1000 ms', /timeoutMs/u, { timeoutMs: 999 }],
      ['a timeout above 600000 ms', /timeoutMs/u, { timeoutMs: 600001 }],
      ['a fractional timeout', /timeoutMs/u, { timeoutMs: 1500.5 }],
      ['a string timeout', /timeoutMs/u, { timeoutMs: '1500' }],
    ];
    for (const [name, message, override] of checkCases) {
      test(name, () => assertRefused(message, () => withCandidate({ check: { ...VALID_CHECK, ...override } })));
    }

    test('check that is not an object', () => assertRefused(/check must be an object/u, () => withCandidate({ check: 'node' })));

    test('an unknown option, which would otherwise silently drop a mount', () => assertRefused(/unknown key: dependencyMount/u, async () => ({ ...(await withCandidate()), dependencyMount: [] })));

    test('an unknown limit and a non-positive limit', async () => {
      await assertRefused(/unknown key: addressSpaceByte/u, async () => withCandidate({ limits: { addressSpaceByte: 1 } }));
      await assertRefused(/limits\.maxProcesses/u, async () => withCandidate({ limits: { maxProcesses: 0 } }));
      await assertRefused(/limits\.scratchBytes/u, async () => withCandidate({ limits: { scratchBytes: 1.5 } }));
    });

    test('a symlink inside candidateDir', () => assertRefused(/symlink/u, async () => {
      const options = await withCandidate();
      await symlink('/etc/passwd', join(options.candidateDir, 'link'));
      return options;
    }));

    test('a symlink nested in a subdirectory of candidateDir that climbs out of it', () => assertRefused(/subdir\/link/u, async () => {
      const options = await withCandidate();
      await mkdir(join(options.candidateDir, 'subdir'));
      await symlink('../../t.test.mjs', join(options.candidateDir, 'subdir', 'link'));
      return options;
    }));

    test('a symlink whose .. follows a name, which the kernel may resolve elsewhere', () => assertRefused(/symlink/u, async () => {
      const options = await withCandidate();
      await mkdir(join(options.candidateDir, 'subdir'));
      await symlink('subdir/../t.test.mjs', join(options.candidateDir, 'link'));
      return options;
    }));

    test('a special file inside candidateDir', () => assertRefused(/special file/u, async () => {
      const options = await withCandidate();
      await execFileAsync('mkfifo', [join(options.candidateDir, 'pipe')]);
      return options;
    }));

    test('a symlinked candidateDir', () => assertRefused(/candidateDir/u, async () => {
      const options = await withCandidate();
      const link = join(fixtures, `link-${counter}`);
      await symlink(options.candidateDir, link);
      return { ...options, candidateDir: link };
    }));

    test('a candidateDir below a symlinked parent', () => assertRefused(/symlink/u, async () => {
      const options = await withCandidate();
      const parent = join(fixtures, `parent-link-${counter}`);
      await symlink(dirname(options.candidateDir), parent);
      return { ...options, candidateDir: join(parent, options.candidateDir.split('/').pop()) };
    }));

    test('a relative or missing candidateDir', async () => {
      await assertRefused(/absolute/u, async () => withCandidate({ candidateDir: 'relative/dir' }));
      await assertRefused(/not a readable directory/u, async () => withCandidate({ candidateDir: join(fixtures, 'does-not-exist') }));
    });

    test('a candidateDir that exceeds the scratch limit while copying', () => assertRefused(/scratch limit/u, async () => {
      // t.test.mjs takes one page and each .bin two, so the second .bin is over three pages.
      const options = await withCandidate({ limits: { scratchBytes: 3 * 4096 } });
      await writeFile(join(options.candidateDir, 'a.bin'), Buffer.alloc(5000));
      await writeFile(join(options.candidateDir, 'b.bin'), Buffer.alloc(5000));
      return options;
    }));

    test('duplicate and nested mount targets', async () => {
      const first = await makeDir({});
      const second = await makeDir({});
      await assertRefused(/declared twice/u, async () => withCandidate({ dependencyMounts: [{ source: first, target: 'node_modules' }, { source: second, target: 'node_modules' }] }));
      await assertRefused(/must not nest/u, async () => withCandidate({ dependencyMounts: [{ source: first, target: 'node_modules' }, { source: second, target: 'node_modules/inner' }] }));
    });

    test('mount targets that are not clean project-relative paths', async () => {
      const source = await makeDir({});
      for (const target of ['../escape', '/abs', 'a/../b', '.git', 'x/.tinysdd', './node_modules', '']) {
        await assertRefused(/target/u, async () => withCandidate({ dependencyMounts: [{ source, target }] }));
      }
    });

    test('mount sources that are symlinks, relative or missing', async () => {
      const real = await makeDir({});
      const link = join(fixtures, `mount-link-${counter}`);
      await symlink(real, link);
      await assertRefused(/dependency mount source/u, async () => withCandidate({ dependencyMounts: [{ source: link, target: 'node_modules' }] }));
      await assertRefused(/absolute/u, async () => withCandidate({ dependencyMounts: [{ source: 'node_modules', target: 'node_modules' }] }));
      await assertRefused(/not a readable directory/u, async () => withCandidate({ dependencyMounts: [{ source: join(fixtures, 'missing'), target: 'node_modules' }] }));
      await assertRefused(/unknown key: mode/u, async () => withCandidate({ dependencyMounts: [{ source: real, target: 'node_modules', mode: 'rw' }] }));
    });

    // The mount is read-only, so the copy of the candidate cannot be merged
    // into it: anything at the target is refused, a directory included.
    test('a mount target that already exists in candidateDir as a file', () => assertRefused(/already exists in candidateDir: node_modules/u, async () => {
      const options = await withCandidate();
      await writeFile(join(options.candidateDir, 'node_modules'), 'a file, not a directory\n');
      return options;
    }));

    test('a mount target that already exists in candidateDir as a directory', () => assertRefused(/already exists in candidateDir: node_modules/u, async () => {
      const options = await withCandidate();
      await mkdir(join(options.candidateDir, 'node_modules'));
      return options;
    }));

    test('a mount target below a file in candidateDir', () => assertRefused(/below a file in candidateDir/u, async () => {
      const options = await withCandidate();
      await writeFile(join(options.candidateDir, 'packages'), 'a file\n');
      return { ...options, dependencyMounts: [{ source: options.dependencyMounts[0].source, target: 'packages/a/node_modules' }] };
    }));

    test('a candidateDir whose files would not fit the tmpfs once rounded up to pages', () => assertRefused(/scratch limit/u, async () => {
      // 20 one-byte files are 20 bytes, but a tmpfs charges a 4 KiB page for each.
      const options = await withCandidate({ limits: { scratchBytes: 16 * 1024 } });
      for (let index = 0; index < 20; index += 1) await writeFile(join(options.candidateDir, `f${index}.txt`), 'x');
      return options;
    }));

    test('a runAs that is root or malformed', async () => {
      for (const runAs of [{ uid: 0, gid: 0 }, { uid: 0, gid: 65534 }, { uid: 65534, gid: 0 }, { uid: -1, gid: 1 }, { uid: 1.5, gid: 1 }, { uid: '65534', gid: 65534 }, { uid: 65534 }, { gid: 65534 }, { uid: 4294967295, gid: 1 }, {}, 'nobody', null]) {
        await assertRefused(/runAs/u, async () => withCandidate({ runAs }));
      }
      await assertRefused(/runAs contains unknown key: shell/u, async () => withCandidate({ runAs: { uid: 65534, gid: 65534, shell: '/bin/sh' } }));
    });

    test('an unprivileged caller naming another uid or gid in runAs', async () => {
      // An unprivileged process cannot switch users; pretend to be one so this
      // is exercised whoever runs the suite.
      const original = { getuid: process.getuid, geteuid: process.geteuid, getgid: process.getgid };
      process.getuid = () => 1000;
      process.geteuid = () => 1000;
      process.getgid = () => 1000;
      try {
        await assertRefused(/an unprivileged process cannot switch users/u, async () => withCandidate({ runAs: { uid: 1001, gid: 1000 } }));
        await assertRefused(/an unprivileged process cannot switch users/u, async () => withCandidate({ runAs: { uid: 1000, gid: 1001 } }));
        await assertRefused(/an unprivileged process cannot switch users/u, async () => withCandidate({ runAs: { uid: 65534, gid: 65534 } }));
      } finally {
        Object.assign(process, original);
      }
    });

    test('a nodeRoot that is a symlink or has no bin/node', async () => {
      const empty = await makeDir({});
      const link = join(fixtures, `node-link-${counter}`);
      await symlink(dirname(dirname(process.execPath)), link);
      await assertRefused(/nodeRoot/u, async () => ({ ...(await withCandidate()), nodeRoot: link }));
      await assertRefused(/no executable bin\/node/u, async () => ({ ...(await withCandidate()), nodeRoot: empty }));
    });

    test('a tempRoot inside candidateDir, which the copy would recurse into', () => assertRefused(/tempRoot/u, async () => {
      const options = await withCandidate();
      await mkdir(join(options.candidateDir, 'tmp'));
      return { ...options, tempRoot: join(options.candidateDir, 'tmp') };
    }));
  });

  describe('runner availability and sandbox failures', () => {
    test('a missing bwrap or prlimit is CHECK_RUNNER_UNAVAILABLE', async () => {
      const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
      await assert.rejects(run(candidate, {}, { bwrapPath: '/nonexistent/bwrap' }), { code: 'CHECK_RUNNER_UNAVAILABLE' });
      await assert.rejects(run(candidate, {}, { prlimitPath: '/nonexistent/prlimit' }), { code: 'CHECK_RUNNER_UNAVAILABLE' });
      const notExecutable = join(candidate, 't.test.mjs');
      await assert.rejects(run(candidate, {}, { bwrapPath: notExecutable }), { code: 'CHECK_RUNNER_UNAVAILABLE' });
      await assert.rejects(run(candidate, {}, { bwrapPath: 'bwrap' }), { code: 'CHECK_RUNNER_UNAVAILABLE' });
    });

    test('checkRunnerAvailable says why it is unavailable', async () => {
      assert.deepEqual(checkRunnerAvailable(), { available: true, reason: null, runner: 'linux-bubblewrap' });
      const missing = checkRunnerAvailable({ bwrapPath: '/nonexistent/bwrap' });
      assert.equal(missing.available, false);
      assert.match(missing.reason, /bubblewrap.*\/nonexistent\/bwrap/u);
      const noPrlimit = checkRunnerAvailable({ prlimitPath: '/nonexistent/prlimit' });
      assert.equal(noPrlimit.available, false);
      assert.match(noPrlimit.reason, /prlimit.*\/nonexistent\/prlimit/u);
      const directory = checkRunnerAvailable({ bwrapPath: fixtures });
      assert.equal(directory.available, false);
    });

    test('a root caller without setpriv is refused: it never runs the check as root', { skip: AS_ROOT ? false : 'setpriv is only needed by a root caller' }, async () => {
      const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
      counter += 1;
      const marker = join(fixtures, `ran-as-root-${counter}`);
      // Anything that runs writes the marker; these stubs would run if the runner fell back.
      const bwrapPath = await stubExecutable(`touch '${marker}'`);
      const prlimitPath = await stubExecutable(`touch '${marker}'`);
      for (const setprivPath of ['/nonexistent/setpriv', join(candidate, 't.test.mjs'), fixtures]) {
        await assert.rejects(run(candidate, {}, { bwrapPath, prlimitPath, setprivPath }), (error) => {
          assert.equal(error.code, 'CHECK_RUNNER_UNAVAILABLE');
          assert.match(error.message, /will not run checks as root without dropping to an unprivileged user, and setpriv is unavailable/u);
          return true;
        });
      }
      await assert.rejects(stat(marker), { code: 'ENOENT' });
      const availability = checkRunnerAvailable({ setprivPath: '/nonexistent/setpriv' });
      assert.equal(availability.available, false);
      assert.match(availability.reason, /setpriv is unavailable/u);
    });

    test('a caller that is not root does not need setpriv', { skip: AS_ROOT ? 'a root caller needs setpriv' : false }, async () => {
      assert.deepEqual(checkRunnerAvailable({ setprivPath: '/nonexistent/setpriv' }), { available: true, reason: null, runner: 'linux-bubblewrap' });
      const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
      const result = await run(candidate, {}, { setprivPath: '/nonexistent/setpriv' });
      assert.equal(result.exitCode, 0, result.output.text);
    });

    test('a setpriv that fails to drop is a setup failure, and the check does not run', { skip: AS_ROOT ? false : 'only a root caller uses setpriv' }, async () => {
      const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
      counter += 1;
      const marker = join(fixtures, `ran-after-failed-drop-${counter}`);
      const prlimitPath = await stubExecutable(`touch '${marker}'`);
      const setprivPath = await stubExecutable("echo 'setpriv: setreuid failed: Operation not permitted' >&2\nexit 1");
      await assert.rejects(run(candidate, {}, { prlimitPath, setprivPath }), (error) => {
        assert.equal(error.code, 'CHECK_RUNNER_UNAVAILABLE');
        assert.match(error.details.output, /setreuid failed/u);
        return true;
      });
      await assert.rejects(stat(marker), { code: 'ENOENT' });
    });

    test('a root caller drops with setpriv before prlimit and bwrap, and probes through the same drop', { skip: AS_ROOT ? false : 'only a root caller uses setpriv' }, async () => {
      const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
      const dump = join(fixtures, `setpriv-${counter}.txt`);
      // A stand-in that records its arguments and does not run the rest.
      const setprivPath = await stubExecutable(`printf '%s\\n' "$@" >> '${dump}'\nprintf -- '--end\\n' >> '${dump}'`);
      const result = await run(candidate, {}, { setprivPath });
      assert.equal(result.exitCode, 0);
      const calls = (await readFile(dump, 'utf8')).split('--end\n').filter(Boolean).map((call) => call.split('\n').slice(0, -1));
      assert.equal(calls.length, 2, 'one userns probe and one run');
      const drop = ['--reuid=65534', '--regid=65534', '--clear-groups', '--no-new-privs', '--'];
      const [probe, real] = calls;
      assert.deepEqual(probe.slice(0, 6), [...drop, '/usr/bin/bwrap']);
      assert.ok(probe.includes('--disable-userns'));
      assert.deepEqual(real.slice(0, 6), [...drop, '/usr/bin/prlimit']);
      assert.ok(real[6].startsWith('--as=') && real[7].startsWith('--nproc='));
      assert.equal(real[10], '/usr/bin/bwrap');
    });

    test('the runner is unavailable on an unsupported platform', async () => {
      const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
      const platform = Object.getOwnPropertyDescriptor(process, 'platform');
      Object.defineProperty(process, 'platform', { value: 'win32' });
      try {
        const availability = checkRunnerAvailable();
        assert.equal(availability.available, false);
        assert.match(availability.reason, /requires Linux or macOS/u);
        await assert.rejects(run(candidate, {}), { code: 'CHECK_RUNNER_UNAVAILABLE' });
      } finally {
        Object.defineProperty(process, 'platform', platform);
      }
    });

    test('a sandbox that cannot be built is CHECK_RUNNER_UNAVAILABLE, not a failed check', async () => {
      const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
      const bwrapPath = await stubExecutable("echo 'bwrap: No permissions to create new namespace' >&2\nexit 1");
      await assert.rejects(run(candidate, {}, { bwrapPath }), (error) => {
        assert.equal(error.code, 'CHECK_RUNNER_UNAVAILABLE');
        assert.match(error.details.output, /No permissions to create new namespace/u);
        return true;
      });
      const prlimitPath = await stubExecutable("echo 'prlimit: failed to set the AS resource limit: Operation not permitted' >&2\nexit 1");
      await assert.rejects(run(candidate, {}, { prlimitPath }), { code: 'CHECK_RUNNER_UNAVAILABLE' });
    });

    test('a check command that does not exist is a failed check, not a setup failure', async () => {
      const dependencies = await makeDir({ 'pkg/index.js': 'module.exports = 1;\n' });
      const candidate = await makeDir({});
      const result = await run(candidate, { argv: ['node_modules/.bin/missing'] }, { dependencyMounts: [{ source: dependencies, target: 'node_modules' }] });
      assert.equal(result.exitCode, 127);
      assert.match(result.output.text, /node_modules\/\.bin\/missing: not found/u);
    });

    test('a wrapper copy failure (exit 125 with the tinysdd-setup prefix) is a setup failure', async () => {
      const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
      const message = 'tinysdd-setup: copying the candidate into the sandbox failed: cp: error writing /work/x: No space left on device';
      const failing = await stubExecutable(`echo '${message}' >&2\nexit 125`);
      await assert.rejects(run(candidate, {}, { bwrapPath: failing }), (error) => {
        assert.equal(error.code, 'CHECK_RUNNER_UNAVAILABLE');
        assert.match(error.details.output, /No space left on device/u);
        return true;
      });
      // The same text from a check that exited differently is just that check's output.
      const other = await stubExecutable(`echo '${message}' >&2\nexit 1`);
      const result = await run(candidate, {}, { bwrapPath: other });
      assert.equal(result.exitCode, 1);
      assert.match(result.output.text, /^tinysdd-setup: /u);
    });

    test('a bwrap that cannot even run /bin/sh is a setup failure', async () => {
      const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
      const bwrapPath = await stubExecutable("echo 'bwrap: execvp /bin/sh: No such file or directory' >&2\nexit 1");
      await assert.rejects(run(candidate, {}, { bwrapPath }), { code: 'CHECK_RUNNER_UNAVAILABLE' });
    });

    test('nested user namespaces are disabled where bwrap can, and an older bwrap still runs the check', async () => {
      const candidate = await makeDir({
        'userns.mjs': [
          "import { spawnSync } from 'node:child_process';",
          "const outcome = spawnSync('unshare', ['-U', 'true'], { encoding: 'utf8' });",
          "console.log('nested', outcome.error ? outcome.error.code : outcome.status);",
          '',
        ].join('\n'),
      });
      const real = await run(candidate, { argv: ['node', 'userns.mjs'] });
      assert.equal(real.exitCode, 0, real.output.text);
      assert.ok(['disabled', 'allowed'].includes(real.sandbox.nestedUserNamespaces));
      if (real.sandbox.nestedUserNamespaces === 'disabled') assert.doesNotMatch(real.output.text, /nested 0\n/u);

      // A bwrap without the option rejects the probe and the run is built without it.
      const dump = join(fixtures, `older-${counter}.txt`);
      const prlimitPath = await stubExecutable(`printf '%s\\n' "$@" > '${dump}'`);
      const older = await stubExecutable("case \"$*\" in *--disable-userns*) echo 'bwrap: Unknown option --disable-userns' >&2; exit 1;; esac\nexit 0");
      const result = await run(candidate, {}, { bwrapPath: older, prlimitPath });
      assert.equal(result.exitCode, 0);
      assert.equal(result.sandbox.nestedUserNamespaces, 'allowed');
      const args = (await readFile(dump, 'utf8')).split('\n');
      assert.ok(!args.includes('--disable-userns'));
      assert.ok(!args.includes('--unshare-user'));
      assert.ok(args.includes('--unshare-all'));
    });

    test('the sandbox command is built as documented and spawned without the host environment', async () => {
      const dependencies = await makeDir({});
      const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
      const dump = join(fixtures, `args-${counter}.txt`);
      const environmentDump = join(fixtures, `env-${counter}.txt`);
      const prlimitPath = await stubExecutable(`printf '%s\\n' "$@" > '${dump}'\n/usr/bin/env > '${environmentDump}'`);
      const previous = process.env.TINYSDD_SECRET_PROBE;
      process.env.TINYSDD_SECRET_PROBE = 'x';
      let sandbox;
      try {
        const result = await run(candidate, {}, { prlimitPath, dependencyMounts: [{ source: dependencies, target: 'node_modules' }] });
        assert.equal(result.exitCode, 0);
        sandbox = result.sandbox;
      } finally {
        if (previous === undefined) delete process.env.TINYSDD_SECRET_PROBE;
        else process.env.TINYSDD_SECRET_PROBE = previous;
      }
      const args = (await readFile(dump, 'utf8')).split('\n').slice(0, -1);
      assert.deepEqual(args.slice(0, 5), [`--as=${32 * 1024 * MIB}`, `--nproc=${sandbox.processBaseline + 512}`, `--fsize=${256 * MIB}`, '--', '/usr/bin/bwrap']);
      const bwrapArgs = args.slice(5);
      for (const flag of ['--clearenv', '--die-with-parent', '--unshare-all', '--new-session']) assert.ok(bwrapArgs.includes(flag), flag);
      assert.ok(!bwrapArgs.includes('--share-net'));
      const sequence = (...items) => bwrapArgs.some((_, index) => items.every((item, offset) => bwrapArgs[index + offset] === item));
      assert.ok(sequence('--cap-drop', 'ALL'));
      assert.equal(sequence('--unshare-user', '--disable-userns'), sandbox.nestedUserNamespaces === 'disabled');
      assert.ok(sequence('--ro-bind', dirname(dirname(process.execPath)), '/opt/node'));
      // The mount is bound once, read-only, below /mnt/tinysdd/<index>/<target> (#280); /work/<target> is built from links inside the sandbox.
      assert.ok(sequence('--ro-bind', dependencies, '/mnt/tinysdd/0/node_modules'));
      assert.ok(!bwrapArgs.includes('/work/node_modules'));
      assert.ok(sequence('--unshare-all', '--new-session'));
      assert.ok(sequence('--setenv', 'HOME', '/tmp'));
      assert.ok(sequence('--size', String(256 * MIB), '--tmpfs', '/tmp'));
      // The host copy is bound read-only at /input; /work is a tmpfs of scratchBytes.
      const input = bwrapArgs.indexOf('/input') - 2;
      assert.equal(bwrapArgs[input], '--ro-bind');
      assert.ok(bwrapArgs[input + 1].startsWith(`${scratchRoot}/tinysdd-check-`) && bwrapArgs[input + 1].endsWith('/input'));
      // localhost resolves through a fixed hosts file in the scratch, read-only.
      const hosts = bwrapArgs.indexOf('/etc/hosts') - 2;
      assert.equal(bwrapArgs[hosts], '--ro-bind');
      assert.ok(bwrapArgs[hosts + 1].startsWith(`${scratchRoot}/tinysdd-check-`) && bwrapArgs[hosts + 1].endsWith('/hosts'));
      assert.ok(sequence('--size', String(512 * MIB + 16 * MIB), '--tmpfs', '/work'), 'a mount gives /work headroom for its links');
      assert.ok(!bwrapArgs.includes('--bind'), 'nothing writable is bound from the host');
      assert.ok(bwrapArgs.indexOf('/work') < bwrapArgs.indexOf('/mnt/tinysdd/0/node_modules'), 'the dependency mounts come after the /work tmpfs');
      // The wrapper is fixed text and the argv follows it as separate arguments.
      const wrapper = bwrapArgs.lastIndexOf('--') + 1;
      assert.deepEqual(bwrapArgs.slice(wrapper, wrapper + 2), ['/bin/sh', '-c']);
      assert.match(bwrapArgs[wrapper + 2], /^err=\$\(cp -a \/input\/\. \/work\/ 2>&1\) \|\| \{ printf 'tinysdd-setup: /u);
      // Nothing of the check (its executable, argv or the mount targets) is in the script text: it is identical for another check and target.
      const scriptOf = (args) => args[args.indexOf('/bin/sh') + 2];
      const variant = (mounts) => sandboxArguments({ binaries: { bwrap: '/usr/bin/bwrap' }, nodeRoot: '/n', input: '/i', mounts, limits: CHECK_LIMIT_DEFAULTS, check: { id: 'x', argv: ['/usr/bin/other', '--flag'], executable: '/usr/bin/other' }, processLimit: 1, nestedUserns: 'disabled' });
      assert.equal(bwrapArgs[wrapper + 2], scriptOf(variant([{ source: '/s', target: 'other/dir' }])));
      assert.doesNotMatch(bwrapArgs[wrapper + 2], /t\.test\.mjs|--test|other\/dir|\/usr\/bin\/other/u);
      // The script without a mount is fixed too, and runs no node.
      assert.equal(scriptOf(variant([])), scriptOf(sandboxArguments({ binaries: { bwrap: '/usr/bin/bwrap' }, nodeRoot: '/n', input: '/i', mounts: [], limits: CHECK_LIMIT_DEFAULTS, check: { id: 'y', argv: ['node', 'a.mjs'], executable: '/opt/node/bin/node' }, processLimit: 1, nestedUserns: 'disabled' })));
      assert.doesNotMatch(scriptOf(variant([])), /node/u);
      // With a mount the wrapper builds its links first; a failure there is a setup failure (exit 125), never a partial mount.
      assert.match(bwrapArgs[wrapper + 2], /-- "\$count" "\$@" 2>&1\) \|\| \{ printf 'tinysdd-setup: preparing the dependency mounts failed: %s\\n' "\$err" >&2; exit 125; \}; shift "\$count"; exec "\$@"$/u);
      assert.deepEqual(bwrapArgs.slice(wrapper + 3), ['tinysdd-check', '1', 'node_modules', '/opt/node/bin/node', '--test', 't.test.mjs']);
      assert.doesNotMatch(await readFile(environmentDump, 'utf8'), /TINYSDD_SECRET_PROBE|^HOME=|^NODE_/mu);
    });

    test('tempRoot defaults to TINYSDD_TMPDIR, then TMPDIR', async () => {
      const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
      const dump = join(fixtures, `tmp-${counter}.txt`);
      const prlimitPath = await stubExecutable(`printf '%s\\n' "$@" > '${dump}'`);
      const saved = { TINYSDD_TMPDIR: process.env.TINYSDD_TMPDIR, TMPDIR: process.env.TMPDIR };
      try {
        process.env.TINYSDD_TMPDIR = scratchRoot;
        process.env.TMPDIR = fixtures;
        await runCheck({ candidateDir: candidate, check: VALID_CHECK, prlimitPath });
        assert.ok((await readFile(dump, 'utf8')).includes(`${scratchRoot}/tinysdd-check-`));

        delete process.env.TINYSDD_TMPDIR;
        process.env.TMPDIR = scratchRoot;
        await runCheck({ candidateDir: candidate, check: VALID_CHECK, prlimitPath });
        assert.ok((await readFile(dump, 'utf8')).includes(`${scratchRoot}/tinysdd-check-`));
      } finally {
        for (const [key, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });

  });
});

// The Seatbelt backend runs on macOS through sandbox-exec. This host is Linux,
// so these tests drive the darwin code path with a stub sandbox-exec that
// records its arguments and applies the same shape the real binary gets: the
// profile file is written, the environment is scrubbed and the check runs in
// the scratch work directory. What is verified here is the runner's own
// behavior: availability, profile content, spawn shape, evidence labeling and
// child cleanup. Live Seatbelt enforcement on macOS is not verified here.
describe('seatbelt check runner (darwin path, stubbed sandbox-exec)', { skip: (process.env.TINYSDD_NO_POSIX_IDS === '1' ? 'win32 emulation: no tmpdir' : false) || (AS_ROOT ? 'a root caller is refused before any run' : false) }, () => {
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  let fixtures;
  let scratchRoot;
  let counter = 0;

  before(async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    fixtures = await mkdtemp(join(await realpath(tmpdir()), 'tinysdd-seatbelt-runner-'));
    scratchRoot = join(fixtures, 'scratch');
    await mkdir(scratchRoot);
  });

  after(async () => {
    Object.defineProperty(process, 'platform', realPlatform);
    await rm(fixtures, { recursive: true, force: true });
  });

  afterEach(async () => {
    assert.deepEqual(await readdir(scratchRoot), [], 'scratch directories were left behind');
  });

  async function makeDir(files = {}) {
    counter += 1;
    const root = join(fixtures, `sb-fixture-${counter}`);
    await mkdir(root);
    for (const [path, content] of Object.entries(files)) {
      const target = join(root, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    }
    return root;
  }

  // A stub sandbox-exec: records argv and the profile passed with -f, then
  // execs the remaining command (the stub ignores the profile, like the real
  // binary applies it only to the exec it performs).
  async function stubSandboxExec() {
    counter += 1;
    const path = join(fixtures, `sandbox-exec-${counter}.sh`);
    const dump = join(fixtures, `sb-args-${counter}.txt`);
    await writeFile(path, [
      '#!/bin/sh',
      `printf '%s\\n' "$@" > '${dump}'`,
      'profile=""',
      'while [ "$#" -gt 0 ]; do',
      '  if [ "$1" = "-f" ]; then profile="$2"; shift 2; continue; fi',
      '  break',
      'done',
      `printf '%s\\n' "$profile" >> '${dump}'`,
      `cat "$profile" >> '${dump}'`,
      'exec "$@"',
      '',
    ].join('\n'));
    await chmod(path, 0o755);
    return { path, dump };
  }

  function run(candidateDir, check, extra = {}) {
    return runCheck({
      candidateDir,
      check: { id: 'c1', argv: ['node', '--test', 't.test.mjs'], timeoutMs: 30000, ...check },
      tempRoot: scratchRoot,
      ...extra,
    });
  }

  // A killed process can stay a zombie until it is reaped, and signal 0 still
  // reaches a zombie, so a zombie counts as gone (Linux /proc state Z).
  async function processGone(pid) {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      try { process.kill(pid, 0); } catch { return true; }
      const state = await readFile(`/proc/${pid}/stat`, 'utf8').then((text) => /\) (\S)/u.exec(text)?.[1], () => null);
      if (state === 'Z') return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  }

  // The stub prints argv, then the profile path again, then the profile text.
  function parseDump(dump) {
    const lines = readFileSync(dump, 'utf8').split('\n').filter(Boolean);
    let profilePathIndex = -1;
    for (let index = lines.length - 1; index > 0; index -= 1) {
      if (lines[index].endsWith('/check.sb')) { profilePathIndex = index; break; }
    }
    assert.ok(profilePathIndex > 0, dump);
    return {
      args: lines.slice(0, profilePathIndex),
      profile: lines.slice(profilePathIndex + 1).join('\n'),
    };
  }

  test('availability reports the seatbelt runner and a missing sandbox-exec reason', () => {
    const available = checkRunnerAvailable({ sandboxExecPath: process.execPath });
    assert.equal(available.available, true);
    assert.equal(available.reason, null);
    assert.equal(available.runner, 'seatbelt');
    const missing = checkRunnerAvailable({ sandboxExecPath: '/nonexistent/sandbox-exec' });
    assert.equal(missing.available, false);
    assert.match(missing.reason, /sandbox-exec is not an executable file/u);
  });

  test('a passing check runs through sandbox-exec and reports runner seatbelt', async () => {
    const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
    const stub = await stubSandboxExec();
    const result = await run(candidate, {}, { sandboxExecPath: stub.path, gitPath: null });
    assert.equal(result.exitCode, 0);
    assert.equal(result.timedOut, false);
    assert.match(result.output.text, /pass 1/mu);
    assert.equal(result.sandbox.runner, 'seatbelt');
    assert.deepEqual(result.sandbox.tools, { git: null });
    assert.equal(result.sandbox.sandboxExec, stub.path);
    assert.equal(result.sandbox.network, 'none');
    assert.deepEqual(result.sandbox.env, ['PATH', 'HOME', 'TMPDIR', 'CI', 'LANG', 'PWD']);
    assert.deepEqual(result.sandbox.runAs, { uid: process.getuid(), gid: process.getgid() });
    assert.ok(result.sandbox.limitsApplied.includes('fileSizeBytes'));
    assert.ok(result.sandbox.limitsApplied.includes('storedOutputBytes'));
    // scratchBytes is enforced at copy time only; addressSpaceBytes and
    // tmpfsBytes have no Darwin equivalent: all three are reported as not applied.
    assert.deepEqual(result.sandbox.limitsNotApplied.filter((key) => !['maxProcesses'].includes(key)).sort(), ['addressSpaceBytes', 'scratchBytes', 'tmpfsBytes']);
    assert.ok(Number.isInteger(result.sandbox.processBaseline) && result.sandbox.processBaseline >= 1);
    // The stub recorded argv: -f <profile>, then the fixed bash wrapper whose
    // argv follows it as "$@", then the check argv with the host node.
    const { args, profile } = parseDump(stub.dump);
    assert.ok(args[1].endsWith('/check.sb'), args[1]);
    assert.deepEqual(args.slice(2, 5), ["/bin/bash", "-c", args[4]]);
    assert.match(args[4], /^\{ read -r _ <&3 \|\| :; kill -9 0; \} & exec 3<&-; ulimit -f \d+ \|\| \{ printf 'tinysdd-setup: setting the file-size limit failed\\n' >&2; exit 125; \}; ulimit -u \d+ \|\| \{ printf 'tinysdd-setup: setting the process limit failed\\n' >&2; exit 125; \}; exec "\$@"$/u);
    assert.equal(args[5], 'tinysdd-check');
    assert.equal(args[6], join(dirname(dirname(process.execPath)), 'bin', 'node'));
    assert.deepEqual(args.slice(7), ['--test', 't.test.mjs']);
    // The recorded profile is the written one: deny default, no network allow
    // beyond Unix sockets in the scratch.
    assert.match(profile, /^\(version 1\)\n\(deny default\)/u);
    assert.deepEqual(foreignNetworkRules(profile), [], 'no network rule is allowed');
    assert.match(profile, /\(deny file-write-unlink /u);
  });

  test('whatever follows -f <profile> is covered by a process-exec rule', async () => {
    // The launcher and the profile must not drift apart: sandbox-exec checks
    // its own execvp against process-exec, so the first argv entry after the
    // profile has to be allowed.
    const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
    const stub = await stubSandboxExec();
    const result = await run(candidate, {}, { sandboxExecPath: stub.path });
    assert.equal(result.exitCode, 0);
    const { args, profile } = parseDump(stub.dump);
    const execRule = /^\(allow process-exec (.+)\)$/mu.exec(profile);
    assert.ok(execRule, profile);
    const allowed = [...execRule[1].matchAll(/\((?:subpath|literal) ("(?:[^"\\]|\\.)*")\)/gu)].map((match) => JSON.parse(match[1]));
    for (const launched of [args[2], args[6]]) {
      assert.ok(allowed.some((path) => launched === path || launched.startsWith(`${path}/`)), `${launched} is not covered by process-exec: ${allowed.join(', ')}`);
    }
    // /bin/bash (the wrapper) and the shebang interpreter /usr/bin/env stay
    // executable, matching what the Linux runner allows from /usr and /bin.
    assert.ok(allowed.includes('/bin') && allowed.includes('/usr/bin'), allowed.join(', '));
  });

  test('the seatbelt profile denies network and writes outside the scratch', () => {
    const profile = buildSeatbeltCheckProfile({
      work: '/private/tmp/tinysdd-check-x/work',
      home: '/private/tmp/tinysdd-check-x/home',
      tmp: '/private/tmp/tinysdd-check-x/tmp',
      nodeExecutable: '/usr/local/bin/node',
      mounts: [{ source: '/proj/node_modules', target: 'node_modules' }],
    });
    assert.match(profile, /^\(version 1\)\n\(deny default\)\n/u);
    assert.deepEqual(foreignNetworkRules(profile), []);
    assert.match(profile, /\(allow file-read\* file-write\* \(subpath "\/private\/tmp\/tinysdd-check-x\/work"\)\)/u);
    assert.match(profile, /\(subpath "\/proj\/node_modules"\)/u);
    assert.match(profile, /\(allow process-exec \(subpath "\/bin"\) \(subpath "\/usr\/bin"\) \(subpath "\/private\/tmp\/tinysdd-check-x\/work"\) \(subpath "\/proj\/node_modules"\) \(literal "\/usr\/local\/bin\/node"\)\)/u);
    // Only the Node executable, not its installation root (/usr/local with the macOS installer).
    assert.match(profile, /\(allow file-read\* [^\n]*\(literal "\/usr\/local\/bin\/node"\)/u);
    assert.doesNotMatch(profile, /\(subpath "\/usr\/local(?:\/bin)?"\)/u);
    // Signals reach the check's own sandbox (its group watchdog), never the host.
    assert.match(profile, /^\(allow signal \(target same-sandbox\)\)$/mu);
    // Nothing outside the scratch is writable.
    const writeRules = profile.split('\n').filter((line) => line.includes('file-write*'));
    for (const rule of writeRules) {
      assert.ok(/tinysdd-check-x|\/dev\/null/u.test(rule), rule);
    }
  });

  test('dependency mounts are linked into the work copy and argv[0] inside one runs', async () => {
    const dependencies = await makeDir({ 'pkg/cli.js': "#!/usr/bin/env node\nconsole.log('pkg ran');\n" });
    await chmod(join(dependencies, 'pkg/cli.js'), 0o755);
    const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
    const stub = await stubSandboxExec();
    const result = await run(candidate, { argv: ['pkg/cli.js'] }, { sandboxExecPath: stub.path, dependencyMounts: [{ source: join(dependencies, 'pkg'), target: 'pkg' }] });
    assert.equal(result.exitCode, 0);
    assert.match(result.output.text, /pkg ran/u);
    const { args } = parseDump(stub.dump);
    // argv[0] inside a mount is launched from the work copy path.
    assert.match(args[6], /\/work\/pkg\/cli\.js$/u, args.join(' '));
  });

  // #209: Node resolves a package's real path, so the mount must keep its
  // node_modules name, and tools write caches into the top of node_modules.
  test('a mounted node_modules resolves nested and workspace packages and its top level is writable scratch', async () => {
    const root = await makeDir({
      'node_modules/pkg-a/package.json': '{"name":"pkg-a","type":"module","exports":"./index.mjs"}',
      'node_modules/pkg-a/index.mjs': "import { b } from 'pkg-b';\nexport const a = `a+${b}`;\n",
      'node_modules/pkg-b/package.json': '{"name":"pkg-b","type":"module","exports":"./index.mjs"}',
      'node_modules/pkg-b/index.mjs': "export const b = 'b';\n",
      'node_modules/@scope/kept/package.json': '{"name":"@scope/kept","type":"module","exports":"./index.mjs"}',
      'node_modules/@scope/kept/index.mjs': "export const kept = 'kept';\n",
    });
    const dependencies = join(root, 'node_modules');
    await symlink('../../packages/core', join(dependencies, '@scope', 'core'));
    const candidate = await makeDir({
      'packages/core/package.json': '{"name":"@scope/core","type":"module","exports":"./index.mjs"}',
      'packages/core/index.mjs': "export const core = 'candidate core';\n",
      'probe.mjs': [
        "import { mkdirSync, writeFileSync } from 'node:fs';",
        "import { a } from 'pkg-a';",
        "import { kept } from '@scope/kept';",
        "import { core } from '@scope/core';",
        "mkdirSync('node_modules/.vite-temp', { recursive: true });",
        "writeFileSync('node_modules/.vite-temp/config.mjs', 'export default {};');",
        'console.log(JSON.stringify({ a, kept, core }));',
        '',
      ].join('\n'),
    });
    const stub = await stubSandboxExec();
    const result = await run(candidate, { argv: ['node', 'probe.mjs'] }, { sandboxExecPath: stub.path, dependencyMounts: [{ source: dependencies, target: 'node_modules' }] });
    assert.equal(result.exitCode, 0, result.output.text);
    assert.deepEqual(JSON.parse(result.output.text.trim().split('\n').at(-1)), { a: 'a+b', kept: 'kept', core: 'candidate core' });
    // The write went to the scratch link directory, never into the mount.
    await assert.rejects(stat(join(dependencies, '.vite-temp')), { code: 'ENOENT' });
  });

  test('cache directories the project already has become fresh writable scratch (#212)', async () => {
    const root = await makeDir({
      'node_modules/.vite-temp/stale.mjs': 'export default "host";\n',
      'node_modules/.vite/vitest/results.json': '{"host":true}\n',
      'node_modules/pkg/index.mjs': 'export const pkg = 1;\n',
    });
    const dependencies = join(root, 'node_modules');
    // A read-only source proves the check never writes through to the project.
    await chmod(join(dependencies, '.vite-temp'), 0o555);
    await chmod(join(dependencies, '.vite'), 0o555);
    const candidate = await makeDir({
      'probe.mjs': [
        "import { existsSync, writeFileSync } from 'node:fs';",
        "writeFileSync('node_modules/.vite-temp/config.mjs', 'export default {};');",
        "writeFileSync('node_modules/.vite/results.json', '{}');",
        "console.log(JSON.stringify({ stale: existsSync('node_modules/.vite-temp/stale.mjs'), pkg: existsSync('node_modules/pkg/index.mjs') }));",
        '',
      ].join('\n'),
    });
    const stub = await stubSandboxExec();
    try {
      const result = await run(candidate, { argv: ['node', 'probe.mjs'] }, { sandboxExecPath: stub.path, dependencyMounts: [{ source: dependencies, target: 'node_modules' }] });
      assert.equal(result.exitCode, 0, result.output.text);
      assert.deepEqual(JSON.parse(result.output.text.trim().split('\n').at(-1)), { stale: false, pkg: true });
      await assert.rejects(stat(join(dependencies, '.vite-temp', 'config.mjs')), { code: 'ENOENT' });
    } finally {
      await chmod(join(dependencies, '.vite-temp'), 0o755);
      await chmod(join(dependencies, '.vite'), 0o755);
    }
  });

  test('a loopback check resolves localhost in Node and records the loopback network (#212)', async () => {
    const candidate = await makeDir({
      'probe.mjs': [
        "import { lookup } from 'node:dns/promises';",
        "const one = await lookup('localhost', { family: 4 });",
        "console.log(JSON.stringify({ address: one.address, options: process.env.NODE_OPTIONS ?? null }));",
        '',
      ].join('\n'),
    });
    const stub = await stubSandboxExec();
    const plain = await run(candidate, { argv: ['node', 'probe.mjs'] }, { sandboxExecPath: stub.path });
    assert.equal(plain.sandbox.network, 'none');
    assert.equal(JSON.parse(plain.output.text.trim().split('\n').at(-1)).options, null);
    assert.deepEqual(foreignNetworkRules(parseDump(stub.dump).profile), []);
    const looped = await run(candidate, { argv: ['node', 'probe.mjs'] }, { sandboxExecPath: stub.path, loopback: true });
    assert.equal(looped.exitCode, 0, looped.output.text);
    const seen = JSON.parse(looped.output.text.trim().split('\n').at(-1));
    assert.equal(seen.address, '127.0.0.1');
    assert.match(seen.options, /^--require ".*\/home\/\.tinysdd-localhost\.cjs"$/u);
    assert.equal(looped.sandbox.network, 'loopback');
    assert.ok(looped.sandbox.env.includes('NODE_OPTIONS'));
    const network = foreignNetworkRules(parseDump(stub.dump).profile);
    assert.deepEqual(network, ['(allow network-outbound (remote ip "localhost:*"))', '(allow network-bind network-inbound (local ip "localhost:*"))']);
    await assert.rejects(run(candidate, {}, { sandboxExecPath: stub.path, loopback: 'yes' }), { code: 'CHECK_INVALID', message: /loopback must be a boolean/u });
  });

  test('a mount symlink that leaves the project is refused', async () => {
    const root = await makeDir({ 'node_modules/pkg/index.mjs': 'export {};\n' });
    await symlink('../../../outside', join(root, 'node_modules', 'escape'));
    const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
    const stub = await stubSandboxExec();
    await assert.rejects(run(candidate, {}, { sandboxExecPath: stub.path, dependencyMounts: [{ source: join(root, 'node_modules'), target: 'node_modules' }] }), { code: 'CHECK_INVALID', message: /node_modules\/escape/u });
  });

  test('a write outside the scratch is not granted by the profile', async () => {
    const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
    const stub = await stubSandboxExec();
    const result = await run(candidate, {}, { sandboxExecPath: stub.path });
    assert.equal(result.exitCode, 0);
    const { profile } = parseDump(stub.dump);
    assert.doesNotMatch(profile, new RegExp(`file-write\\* \\(subpath "${candidate.replace(/[/.]/gu, '\\$&')}"\\)`, 'u'));
  });

  test('the sandbox inherits no environment from the host', async () => {
    const previous = process.env.TINYSDD_SECRET_PROBE;
    process.env.TINYSDD_SECRET_PROBE = 'x';
    try {
      const candidate = await makeDir({ 'env.mjs': 'console.log(JSON.stringify(process.env));\n' });
      const stub = await stubSandboxExec();
      const result = await run(candidate, { argv: ['node', 'env.mjs'] }, { sandboxExecPath: stub.path, gitPath: null });
      assert.equal(result.exitCode, 0);
      // The bash wrapper adds SHLVL; the check's JSON is the last { line.
      const environment = JSON.parse(result.output.text.trim().split('\n').filter((line) => line.startsWith('{')).pop());
      assert.equal(environment.TINYSDD_SECRET_PROBE, undefined);
      assert.deepEqual(Object.keys(environment).sort(), ['CI', 'HOME', 'LANG', 'PATH', 'PWD', 'SHLVL', 'TMPDIR'].sort());
      assert.ok(environment.HOME.includes('/home'), environment.HOME);
      assert.ok(environment.TMPDIR.includes('/tmp'), environment.TMPDIR);
    } finally {
      if (previous === undefined) delete process.env.TINYSDD_SECRET_PROBE;
      else process.env.TINYSDD_SECRET_PROBE = previous;
    }
  });

  test('background processes are killed when the check exits', async () => {
    const leaves = "import { spawn } from 'node:child_process';\nconst child = spawn('/bin/sleep', ['30'], { stdio: 'inherit' });\nchild.unref();\nconsole.log('SLEEPER ' + child.pid);\n";
    const candidate = await makeDir({ 'leave.mjs': leaves });
    const stub = await stubSandboxExec();
    const started = Date.now();
    const result = await run(candidate, { argv: ['node', 'leave.mjs'] }, { sandboxExecPath: stub.path });
    assert.equal(result.exitCode, 0);
    assert.equal(result.timedOut, false);
    assert.ok(Date.now() - started < 20000, 'the sleeper held the run open');
    const pid = Number(/SLEEPER (\d+)/u.exec(result.output.text)[1]);
    assert.ok(await processGone(pid), 'the sleeper survived the check');
  });

  test('a check does not outlive a host that is killed', async () => {
    const stub = await stubSandboxExec();
    const pidFile = join(fixtures, `hang-${counter}.pid`);
    const candidate = await makeDir({ 'hang.mjs': "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.argv[2], String(process.pid));\nsetInterval(() => {}, 1000);\n" });
    // The host is a separate process that kills itself mid-check, so nothing
    // in it can clean up: only the in-sandbox watchdog can stop the check.
    const host = join(fixtures, `host-${counter}.mjs`);
    await writeFile(host, [
      "Object.defineProperty(process, 'platform', { value: 'darwin' });",
      `const { runCheck } = await import(${JSON.stringify(new URL('../src/check-runner.mjs', import.meta.url).href)});`,
      "setTimeout(() => process.kill(process.pid, 'SIGKILL'), 1500);",
      `await runCheck({ candidateDir: ${JSON.stringify(candidate)}, check: { id: 'c1', argv: ['node', 'hang.mjs', ${JSON.stringify(pidFile)}], timeoutMs: 60000 }, tempRoot: ${JSON.stringify(scratchRoot)}, sandboxExecPath: ${JSON.stringify(stub.path)} });`,
      '',
    ].join('\n'));
    await assert.rejects(execFileAsync(process.execPath, [host], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, timeout: 30000 }), (error) => error.signal === 'SIGKILL');
    const pid = Number(await readFile(pidFile, 'utf8'));
    const survived = !(await processGone(pid));
    if (survived) process.kill(pid, 'SIGKILL');
    // The killed host could not remove its scratch copy.
    for (const entry of await readdir(scratchRoot)) await rm(join(scratchRoot, entry), { recursive: true, force: true });
    assert.equal(survived, false, 'the check kept running after its host was killed');
  });

  test('a timeout kills the process group and reports timedOut', async () => {
    const token = `tinysdd-sb-leak-${process.pid}-${Date.now()}`;
    const candidate = await makeDir({
      'loop.mjs': [
        "import { spawn } from 'node:child_process';",
        "spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', process.argv[2]], { stdio: 'ignore' });",
        "console.log('spawned');",
        'for (;;) {}',
        '',
      ].join('\n'),
    });
    const stub = await stubSandboxExec();
    const started = Date.now();
    const result = await run(candidate, { argv: ['node', 'loop.mjs', token], timeoutMs: 1500 }, { sandboxExecPath: stub.path });
    const elapsed = Date.now() - started;
    assert.equal(result.timedOut, true);
    assert.ok(elapsed < 5000, `returned after ${elapsed} ms`);
    assert.equal(result.signal, 'SIGKILL');
    assert.match(result.output.text, /spawned/u);
    let remaining = [];
    for (const entry of await readdir('/proc')) {
      if (!/^\d+$/u.test(entry)) continue;
      try {
        if ((await readFile(`/proc/${entry}/cmdline`, 'utf8')).includes(token)) remaining.push(entry);
      } catch { /* exited during the scan */ }
    }
    for (let attempt = 0; attempt < 30 && remaining.length > 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      remaining = [];
      for (const entry of await readdir('/proc')) {
        if (!/^\d+$/u.test(entry)) continue;
        try {
          if ((await readFile(`/proc/${entry}/cmdline`, 'utf8')).includes(token)) remaining.push(entry);
        } catch { /* exited during the scan */ }
      }
    }
    assert.deepEqual(remaining, []);
  });

  test('a missing sandbox-exec is CHECK_RUNNER_UNAVAILABLE', async () => {
    const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
    await assert.rejects(run(candidate, {}, { sandboxExecPath: '/nonexistent/sandbox-exec' }), { code: 'CHECK_RUNNER_UNAVAILABLE' });
  });

  test('a wrapper whose ulimit fails is a setup failure, not a run without limits', async () => {
    const candidate = await makeDir({ 't.test.mjs': PASSING_TEST });
    // A fake bash whose ulimit builtin always fails, like a
    // kern.maxprocperuid-capped RLIMIT_NPROC on a real Mac. The stub rewrites
    // argv[0] (/bin/bash) to this fake, so no PATH quoting is involved.
    counter += 1;
    const fakeBash = join(fixtures, `fake-bash-${counter}.sh`);
    await writeFile(fakeBash, [
      '#!/bin/sh',
      'script="$3"',
      'shift 3',
      'exec /bin/bash -c \'ulimit() { return 1; }; eval "$0"\' "$script" "$@"',
      '',
    ].join('\n'));
    await chmod(fakeBash, 0o755);
    counter += 1;
    const stub = join(fixtures, `sandbox-exec-${counter}.sh`);
    const dump = join(fixtures, `sb-args-${counter}.txt`);
    await writeFile(stub, [
      '#!/bin/sh',
      `printf '%s\\n' "$@" > '${dump}'`,
      'while [ "$#" -gt 0 ]; do',
      '  if [ "$1" = "-f" ]; then shift 2; continue; fi',
      '  break',
      'done',
      'if [ "$1" = "/bin/bash" ]; then',
      `  set -- '${fakeBash}' "$@"`,
      'fi',
      'exec "$@"',
      '',
    ].join('\n'));
    await chmod(stub, 0o755);
    await assert.rejects(run(candidate, {}, { sandboxExecPath: stub }), (error) => {
      assert.equal(error.code, 'CHECK_RUNNER_UNAVAILABLE');
      assert.match(error.details.output, /tinysdd-setup: setting the (file-size|process) limit failed/u);
      return true;
    });
  });
});

test('a root caller is refused at availability on darwin: Seatbelt cannot drop privileges', { skip: AS_ROOT ? false : 'only a root caller is refused this way' }, () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  try {
    const availability = checkRunnerAvailable({ sandboxExecPath: process.execPath });
    assert.equal(availability.available, false);
    assert.match(availability.reason, /will not run checks as root/u);
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
});

// Windows has no process.getuid, geteuid or getgid. This host has them, so a
// child process emulates such a host: the runner must refuse with a code and
// this file must still load and skip.
test('without POSIX identity APIs the runner reports unavailable and this file still loads', { skip: process.env.TINYSDD_NO_POSIX_IDS === '1' ? 'already inside the emulation' : false }, async () => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'tinysdd-no-posix-'));
  try {
    const preload = join(dir, 'no-posix-ids.mjs');
    await writeFile(preload, [
      "Object.defineProperty(process, 'platform', { value: 'win32' });",
      "for (const name of ['getuid', 'geteuid', 'getgid', 'getegid', 'getgroups']) process[name] = undefined;",
      '',
    ].join('\n'));
    const env = { ...process.env, TINYSDD_NO_POSIX_IDS: '1', TYPESAFE_API_KEY: 'stub' };
    delete env.NODE_TEST_CONTEXT;
    delete env.NODE_OPTIONS;
    const runner = new URL('../src/check-runner.mjs', import.meta.url).href;
    const probe = `const m = await import(${JSON.stringify(runner)}); let code; try { await m.runCheck({ candidateDir: '/x', check: { id: 'c', argv: ['node'], timeoutMs: 1000 } }); } catch (error) { code = error.code; } console.log(JSON.stringify({ available: m.checkRunnerAvailable().available, code }));`;
    const { stdout } = await execFileAsync(process.execPath, ['--import', preload, '--input-type=module', '-e', probe], { env });
    assert.deepEqual(JSON.parse(stdout), { available: false, code: 'CHECK_RUNNER_UNAVAILABLE' });
    const suite = await execFileAsync(process.execPath, ['--import', preload, '--test', '--test-reporter=tap', fileURLToPath(import.meta.url)], { env });
    assert.match(suite.stdout, /^# fail 0$/mu);
    assert.match(suite.stdout, /check runner unavailable: the check runner requires Linux or macOS \(this is win32\)/u);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('bubblewrap arguments share the network and bind the socket only when docker is declared', () => {
  const base = {
    binaries: { bwrap: '/usr/bin/bwrap' },
    nodeRoot: '/opt/node-root',
    input: '/tmp/scratch/input',
    mounts: [],
    limits: CHECK_LIMIT_DEFAULTS,
    check: { id: 'c1', argv: ['node', 'x.mjs'], executable: '/opt/node/bin/node' },
    processLimit: 600,
    nestedUserns: 'disabled',
  };
  const plain = sandboxArguments({ ...base, hosts: '/tmp/scratch/hosts' });
  assert.ok(plain.includes('--unshare-all'));
  // A fixed hosts file so localhost resolves; no passwd or group without docker.
  const hostsBind = plain.indexOf('/etc/hosts');
  assert.deepEqual(plain.slice(hostsBind - 2, hostsBind + 1), ['--ro-bind', '/tmp/scratch/hosts', '/etc/hosts']);
  assert.equal(plain.includes('/etc/passwd'), false);
  assert.equal(plain.includes('--share-net'), false);
  assert.equal(plain.some((arg) => /docker|TESTCONTAINERS/u.test(arg)), false);
  const docker = sandboxArguments({ ...base, docker: { socket: '/var/run/docker.sock', resolvedSocket: '/run/docker.sock', daemonSocket: '/var/run/docker.sock' } });
  const command = docker.slice(0, docker.indexOf('/bin/sh'));
  assert.ok(command.indexOf('--share-net') > command.indexOf('--unshare-all'));
  const bind = command.indexOf('--bind');
  assert.deepEqual(command.slice(bind, bind + 3), ['--bind', '/run/docker.sock', '/run/tinysdd/docker.sock']);
  assert.equal(command.filter((arg) => arg === '--bind').length, 1);
  const env = Object.fromEntries(command.flatMap((arg, index) => (arg === '--setenv' ? [[command[index + 1], command[index + 2]]] : [])));
  assert.equal(env.DOCKER_HOST, 'unix:///run/tinysdd/docker.sock');
  assert.equal(env.TESTCONTAINERS_HOST_OVERRIDE, '127.0.0.1');
  assert.equal(env.TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE, '/var/run/docker.sock');
  const identity = sandboxArguments({ ...base, docker: { socket: '/var/run/docker.sock', resolvedSocket: '/run/docker.sock', daemonSocket: '/var/run/docker.sock', passwd: '/tmp/scratch/passwd', group: '/tmp/scratch/group' } });
  const passwd = identity.indexOf('/etc/passwd');
  assert.deepEqual(identity.slice(passwd - 2, passwd + 4), ['--ro-bind', '/tmp/scratch/passwd', '/etc/passwd', '--ro-bind', '/tmp/scratch/group', '/etc/group']);
});

test('the seatbelt check profile allows the declared docker sockets and loopback TCP only', () => {
  const paths = { work: '/private/tmp/c/work', home: '/private/tmp/c/home', tmp: '/private/tmp/c/tmp', nodeExecutable: '/usr/local/bin/node' };
  assert.deepEqual(foreignNetworkRules(buildSeatbeltCheckProfile(paths)), []);
  const sockets = ['/var/run/docker.sock', '/private/var/run/docker.sock', '/Users/op/.orbstack/run/docker.sock'];
  const profile = buildSeatbeltCheckProfile({ ...paths, docker: { sockets } });
  const network = foreignNetworkRules(profile);
  assert.deepEqual(network, [
    '(allow network-outbound (remote ip "localhost:*"))',
    '(allow network-bind network-inbound (local ip "localhost:*"))',
    '(allow network-outbound (remote unix-socket (path-literal "/var/run/docker.sock")) (remote unix-socket (path-literal "/private/var/run/docker.sock")) (remote unix-socket (path-literal "/Users/op/.orbstack/run/docker.sock")))',
  ]);
  assert.doesNotMatch(profile, /ip "\*/u);
  // Loopback alone opens localhost and nothing of Docker.
  const loopbackOnly = buildSeatbeltCheckProfile({ ...paths, loopback: true });
  assert.deepEqual(foreignNetworkRules(loopbackOnly), network.slice(0, 2));
  assert.doesNotMatch(loopbackOnly, /path-literal|mach-lookup/u);
  // The only mach service is the user lookup testcontainers needs, and only with docker.
  assert.deepEqual(profile.split('\n').filter((line) => line.includes('mach-lookup')), ['(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))']);
  assert.doesNotMatch(buildSeatbeltCheckProfile(paths), /mach-lookup/u);
  assert.match(profile, /\(allow file-read-metadata \(literal "\/var\/run\/docker\.sock"\) \(literal "\/private\/var\/run\/docker\.sock"\) \(literal "\/Users\/op\/\.orbstack\/run\/docker\.sock"\)\)/u);
  // Resolving the OrbStack link needs metadata of its parents, not their contents.
  assert.match(profile, /\(literal "\/Users\/op\/\.orbstack\/run"\)/u);
  assert.doesNotMatch(profile, /subpath "\/Users/u);
  assert.throws(() => buildSeatbeltCheckProfile({ ...paths, docker: { sockets: [] } }), /socket/u);
  assert.throws(() => buildSeatbeltCheckProfile({ ...paths, docker: { sockets: ['relative.sock'] } }), /normalized absolute/u);
});

test('the seatbelt check profile grants a provided git read-only and executable, nothing writable (#220)', () => {
  const paths = { work: '/private/tmp/c/work', home: '/private/tmp/c/home', tmp: '/private/tmp/c/tmp', nodeExecutable: '/usr/local/bin/node' };
  const git = {
    executable: '/opt/homebrew/Cellar/git/2.56.0/bin/git',
    binDir: '/opt/homebrew/Cellar/git/2.56.0/bin',
    execPaths: ['/opt/homebrew/opt/git/libexec/git-core', '/opt/homebrew/Cellar/git/2.56.0/libexec/git-core'],
    libraries: ['/opt/homebrew/opt/pcre2/lib/libpcre2-8.0.dylib', '/opt/homebrew/Cellar/pcre2/10.49/lib/libpcre2-8.0.dylib'],
    readable: ['/opt/homebrew/Cellar/git/2.56.0/share/git-core'],
  };
  assert.doesNotMatch(buildSeatbeltCheckProfile(paths), /homebrew|mailname/u);
  const profile = buildSeatbeltCheckProfile({ ...paths, git });
  const exec = /^\(allow process-exec (.+)\)$/mu.exec(profile)[1];
  assert.match(exec, /\(literal "\/opt\/homebrew\/Cellar\/git\/2\.56\.0\/bin\/git"\)/u);
  for (const path of git.execPaths) assert.ok(exec.includes(`(subpath ${JSON.stringify(path)})`), exec);
  // Only git, never its bin directory or the Homebrew prefix, may be started.
  assert.doesNotMatch(exec, /\(subpath "\/opt\/homebrew(?:\/bin|\/Cellar\/git\/2\.56\.0\/bin)?"\)/u);
  assert.doesNotMatch(exec, /pcre2|share/u);
  const read = profile.split('\n').find((line) => line.startsWith('(allow file-read* (subpath'));
  for (const path of [...git.libraries, git.executable]) assert.ok(read.includes(`(literal ${JSON.stringify(path)})`), read);
  assert.ok(read.includes('(subpath "/opt/homebrew/Cellar/git/2.56.0/share/git-core")'), read);
  // The symlinked opt/ paths resolve through their parents' metadata only.
  assert.match(profile, /\(allow file-read-metadata [^\n]*\(literal "\/opt\/homebrew\/opt\/pcre2"\)/u);
  assert.doesNotMatch(profile, /\(subpath "\/opt\/homebrew(?:\/opt|\/etc)?"\)/u);
  for (const rule of profile.split('\n').filter((line) => line.includes('file-write*'))) assert.doesNotMatch(rule, /homebrew/u);
  assert.throws(() => buildSeatbeltCheckProfile({ ...paths, git: { ...git, libraries: ['relative.dylib'] } }), /normalized absolute/u);
});

test('bubblewrap puts a provided git on PATH and keeps the system gitconfig out (#220)', () => {
  const base = {
    binaries: { bwrap: '/usr/bin/bwrap' },
    nodeRoot: '/opt/node-root',
    input: '/tmp/scratch/input',
    mounts: [],
    limits: CHECK_LIMIT_DEFAULTS,
    check: { id: 'c1', argv: ['node', 'x.mjs'], executable: '/opt/node/bin/node' },
    processLimit: 600,
    nestedUserns: 'disabled',
  };
  const environment = (args) => Object.fromEntries(args.flatMap((arg, index) => (arg === '--setenv' ? [[args[index + 1], args[index + 2]]] : [])));
  const plain = environment(sandboxArguments(base));
  assert.equal(plain.PATH, '/opt/node/bin:/usr/bin:/bin');
  assert.equal(plain.GIT_CONFIG_NOSYSTEM, undefined);
  const system = environment(sandboxArguments({ ...base, git: { executable: '/usr/bin/git', binDir: '/usr/bin', execPaths: ['/usr/lib/git-core'], libraries: [], readable: [] } }));
  assert.equal(system.PATH, '/opt/node/bin:/usr/bin:/bin');
  assert.equal(system.GIT_CONFIG_NOSYSTEM, '1');
  const local = environment(sandboxArguments({ ...base, git: { executable: '/usr/local/bin/git', binDir: '/usr/local/bin', execPaths: ['/usr/local/libexec/git-core'], libraries: [], readable: [] } }));
  assert.equal(local.PATH, '/opt/node/bin:/usr/local/bin:/usr/bin:/bin');
});

test('the seatbelt check profile grants Unix sockets only below its own scratch (#224)', () => {
  const paths = { work: '/private/tmp/c/work', home: '/private/tmp/c/home', tmp: '/private/tmp/c/tmp', nodeExecutable: '/usr/local/bin/node' };
  const scratchRules = [
    '(allow network-bind network-inbound (local unix-socket (subpath "/private/tmp/c/work")) (local unix-socket (subpath "/private/tmp/c/home")) (local unix-socket (subpath "/private/tmp/c/tmp")))',
    '(allow network-outbound (remote unix-socket (subpath "/private/tmp/c/work")) (remote unix-socket (subpath "/private/tmp/c/home")) (remote unix-socket (subpath "/private/tmp/c/tmp")))',
  ];
  const network = (profile) => profile.split('\n').filter((line) => line.includes('network'));
  // Always on, with or without loopback, and nothing else of the network.
  assert.deepEqual(network(buildSeatbeltCheckProfile(paths)), scratchRules);
  assert.deepEqual(network(buildSeatbeltCheckProfile({ ...paths, loopback: true })).filter((line) => line.includes('unix-socket')), scratchRules);
  // Docker adds its own socket literal; the scratch rules stay subpaths of the three directories.
  const docker = network(buildSeatbeltCheckProfile({ ...paths, docker: { sockets: ['/var/run/docker.sock'] } })).filter((line) => line.includes('unix-socket'));
  assert.deepEqual(docker, [...scratchRules, '(allow network-outbound (remote unix-socket (path-literal "/var/run/docker.sock")))']);
});

// Real sandbox-exec, so these run on macOS only; the bubblewrap counterpart is
// in the 'check runner' suite above.
const REAL_SEATBELT_SKIP = process.platform !== 'darwin' ? 'needs macOS sandbox-exec' : AS_ROOT ? 'a root caller is refused before any run' : checkRunnerAvailable().available ? false : checkRunnerAvailable().reason;

describe('seatbelt check runner (real sandbox-exec)', { skip: REAL_SEATBELT_SKIP }, () => {
  test('a check binds and uses Unix sockets in its scratch but cannot reach or bind one outside it (#224)', async () => {
    const root = await mkdtemp(join(await realpath(tmpdir()), 'tsdd-us-'));
    const candidate = join(root, 'candidate');
    const hostSocket = join(root, 'h.sock');
    const host = createNetServer((socket) => socket.end('host'));
    let hostConnections = 0;
    host.on('connection', () => { hostConnections += 1; });
    await new Promise((resolve) => host.listen(hostSocket, resolve));
    try {
      await mkdir(candidate);
      await writeFile(join(candidate, 'sock.mjs'), UNIX_SOCKET_PROBE);
      for (const loopback of [false, true]) {
        const result = await runCheck({ candidateDir: candidate, loopback, check: { id: 'sock', argv: ['node', 'sock.mjs', '--outside', hostSocket, join(root, 'b.sock')], timeoutMs: 30000 } });
        assert.equal(result.exitCode, 0, result.output.text);
        const seen = JSON.parse(result.output.text.trim().split('\n').at(-1));
        assert.deepEqual(seen, { tmp: 'ok', work: 'ok', home: 'ok', connect: 'EPERM', bind: 'EPERM' }, `loopback ${loopback}`);
      }
      assert.equal(hostConnections, 0);
      assert.equal(existsSync(join(root, 'b.sock')), false);
    } finally {
      await new Promise((resolve) => host.close(resolve));
      await rm(root, { recursive: true, force: true });
    }
  });
});

test('bubblewrap binds a mount once below /mnt/tinysdd and builds the links in the wrapper (#280)', () => {
  const base = {
    binaries: { bwrap: '/usr/bin/bwrap' },
    nodeRoot: '/opt/node-root',
    input: '/tmp/scratch/input',
    limits: CHECK_LIMIT_DEFAULTS,
    check: { id: 'c1', argv: ['node', 'x.mjs'], executable: '/opt/node/bin/node' },
    processLimit: 600,
    nestedUserns: 'disabled',
  };
  const mounts = [{ source: '/proj/node_modules', target: 'node_modules' }, { source: '/proj/app/node_modules', target: 'packages/app/node_modules' }];
  const args = sandboxArguments({ ...base, mounts });
  // One read-only bind per mount, however many entries it has; never a writable bind.
  const binds = args.flatMap((arg, index) => (arg === '--ro-bind' && args[index + 2].startsWith('/mnt/tinysdd/') ? [[args[index + 1], args[index + 2]]] : []));
  assert.deepEqual(binds, [['/proj/node_modules', '/mnt/tinysdd/0/node_modules'], ['/proj/app/node_modules', '/mnt/tinysdd/1/packages/app/node_modules']]);
  assert.equal(args.includes('--bind'), false);
  assert.equal(args.includes('--symlink'), false);
  const scratch = args.indexOf('/mnt/tinysdd');
  assert.deepEqual(args.slice(scratch - 3, scratch + 1), ['--size', String(CHECK_LIMIT_DEFAULTS.tmpfsBytes), '--tmpfs', '/mnt/tinysdd']);
  const shell = args.indexOf('/bin/sh');
  assert.deepEqual(args.slice(shell + 3), ['tinysdd-check', '2', 'node_modules', 'packages/app/node_modules', '/opt/node/bin/node', 'x.mjs']);
  // The argument count does not depend on the number of entries; without a mount nothing changes.
  const plain = sandboxArguments({ ...base, mounts: [] });
  assert.equal(plain.includes('/mnt/tinysdd'), false);
  assert.deepEqual(plain.slice(plain.indexOf('/bin/sh') + 3), ['tinysdd-check', '/opt/node/bin/node', 'x.mjs']);
  assert.doesNotMatch(plain[plain.indexOf('/bin/sh') + 2], /dependency mounts/u);
});
