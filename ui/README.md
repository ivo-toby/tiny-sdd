# tiny-sdd-ui

`tiny-sdd-ui` is a daemon that runs next to TinySDD on the machine where the
work happens and serves a web page. For each registered project the page shows
what waits for you, which task is where, which worker and model is on it, and
what a running worker is doing.

In step 1 it is read-only. It reads project state through the `tinysdd` CLI
and a few files under `.tinysdd/`, and it changes nothing in a project. Every
action stays a CLI command: the page shows the exact command next to each item
and a Copy button, and you run it yourself.

It is not a replacement for the CLI, it does not start workers, and it does not
approve, apply, review or accept anything. See [Not yet](#not-yet).

The daemon is a separate program in `ui/`. It has its own `package.json` and
dependencies and is written in TypeScript. The `tinysdd` package in the
repository root stays dependency-free. `ui/` is private and not published to
npm yet, so you build it from a checkout.

## Requirements

- Node.js 22.19.0 or newer (`engines` in `ui/package.json`).
- The `tinysdd` CLI at the same version as the daemon or newer. `start` refuses
  an older CLI with `BINARY_TOO_OLD`.
- `git` on `PATH`; the daemon uses it to check that a project is a git work tree.
- Linux. Other systems are not tried.

The daemon finds the CLI in this order and uses the first one that is set:

1. `tinysddBin` in the config file.
2. The `TINYSDD_BIN` environment variable.
3. `bin/tinysdd.mjs` of the same checkout (`../bin/tinysdd.mjs` from `ui/`).
4. `tinysdd` on `PATH`.

A path named by 1 or 2 that is not a file is an error (`BINARY_NOT_FOUND`); the
daemon does not fall through to the next source. `tiny-sdd-ui status` prints the
path and version it uses.

## Build

```sh
cd ui
npm ci
npm run build   # compiles the daemon to dist/ and the page to dist/web/
```

Run it from the checkout:

```sh
node dist/bin.js start
```

`dist/bin.js` is what the `tiny-sdd-ui` command stands for in the rest of this
document. There is no install step that puts `tiny-sdd-ui` on `PATH`: call
`node /path/to/tiny-sdd/ui/dist/bin.js`, or make an alias.

## Commands

| Command | What it does |
| --- | --- |
| `tiny-sdd-ui start` | Runs the daemon in the foreground until SIGINT or SIGTERM. Creates the config file on first use. |
| `tiny-sdd-ui start --detach` | Starts it in the background, waits until `/health` answers, prints the address and pid, and exits. Output goes to `daemon.log` in the data directory. |
| `tiny-sdd-ui stop [--json]` | Stops the running daemon with SIGTERM and waits up to 10 seconds for it to exit. |
| `tiny-sdd-ui status [--json]` | Prints whether it runs, the pid, the address, the daemon version and the CLI path and version. |
| `tiny-sdd-ui project add PATH [--name NAME] [--json]` | Registers a project. |
| `tiny-sdd-ui project remove ID [--json]` | Unregisters a project. It deletes nothing in the project. |
| `tiny-sdd-ui project list [--json]` | Lists projects and whether each is available. |

Exit codes:

| Command | 0 | 1 | 2 | 3 |
| --- | --- | --- | --- | --- |
| `start` | Started (`--detach`), or stopped cleanly after a signal | Any failure, for example `ALREADY_RUNNING`, `CONFIG_INVALID`, `BINARY_NOT_FOUND`, `BINARY_TOO_OLD`, `LISTEN_FAILED` | Wrong usage | |
| `stop` | Stopped, or it was not running | `STOP_UNVERIFIED`, `STOP_TIMEOUT`, other failure | Wrong usage | |
| `status` | Running | Failure, for example an invalid config file | Wrong usage | Not running |
| `project ...` | Done | Failure (codes below) | Wrong usage | |

With `--json`, `stop`, `status` and `project` print one JSON object on stdout.
A failure is `{ "ok": false, "error": { "code", "message" } }`. Without
`--json`, a failure prints its message on stderr.

`stop` sends a signal only after it has checked that the recorded pid is the
daemon: `/health` at the recorded address must answer with the same pid, or,
if nothing answers, `/proc/<pid>/cmdline` must show the daemon's entry file.
Otherwise it fails with `STOP_UNVERIFIED`, sends nothing and tells you how to
check by hand. A pid file whose process is gone is removed.

## Where things are

| What | Default | Override |
| --- | --- | --- |
| Config file | `$XDG_CONFIG_HOME/tiny-sdd-ui/config.json`, else `~/.config/tiny-sdd-ui/config.json` | `TINY_SDD_UI_CONFIG_DIR` (the folder that holds `config.json`) |
| Data directory | `$XDG_STATE_HOME/tiny-sdd-ui`, else `~/.local/state/tiny-sdd-ui` | `dataDir` in the config file; `TINY_SDD_UI_DATA_DIR` wins over it |

A relative `XDG_CONFIG_HOME` or `XDG_STATE_HOME` is ignored.

The data directory holds `projects.json` (the registry), `tiny-sdd-ui.pid` and
`daemon.log` (detached runs; it grows and is not rotated). The daemon writes
only there and to its config file. It never writes a project's `.tinysdd/`.

Only `start` creates the config file; `project` and `status` work without it.

## Configuration

The config file is JSON. `start` creates it on first use with mode 0600 (its
folder 0700) and a random access key:

```json
{
  "host": "127.0.0.1",
  "port": 4817,
  "dataDir": "/home/you/.local/state/tiny-sdd-ui",
  "accessKey": "<64 hex characters>"
}
```

The daemon reads the file once at start. Change it, then restart. An unknown
key, or a value of the wrong type, fails with `CONFIG_INVALID`; the message
names the key.

| Key | Required | Default when created | Meaning |
| --- | --- | --- | --- |
| `host` | yes | `127.0.0.1` | Address to listen on. A non-empty string. |
| `port` | yes | `4817` | Integer from 0 to 65535. 0 picks a free port; `status` then shows the real one. |
| `dataDir` | yes | the state directory above | Absolute path. |
| `accessKey` | yes | 32 random bytes as 64 hex characters | At least 32 characters. |
| `tinysddBin` | no | not set | Path of the `tinysdd` executable to use. See [Requirements](#requirements). |
| `allowedHosts` | no | not set | List of extra `Host` header values the daemon answers to. Required when `host` is `0.0.0.0` or `::`. |
| `trustProxy` | no | `false` | `true` when a reverse proxy in front of the daemon terminates TLS. |

## Access key

The key is the `accessKey` value in the config file. Anyone who reads that
file, or knows the key, can use the page and the API.

- The daemon never prints the key. `start` only prints the path of the config
  file when it creates it. Read the key from the file.
- The login page takes the key once and does not keep it. The daemon answers
  with a session cookie (see [Security](#security)).
- API clients can send `Authorization: Bearer <key>` instead of logging in.
- To rotate the key, put a new value of at least 32 characters in `accessKey`
  (for example `openssl rand -hex 32`) and restart the daemon. Sessions live in
  memory, so a restart logs everyone out.

## Registering projects

A project is a git repository in which `tinysdd init` has run.

```sh
tiny-sdd-ui project add /path/to/project --name "My app"
tiny-sdd-ui project list
tiny-sdd-ui project remove my-app
```

`add` checks these, in this order, and stops at the first that fails:

1. The path exists.
2. It is a directory.
3. It is a git work tree.
4. It has `.tinysdd/config.json`.
5. `tinysdd config validate` accepts the TinySDD config.

It stores the real path, so a symlink to an already registered project is
refused. The id is the name in lower case with other characters turned into
`-`, with `-2`, `-3` and so on added when the id is taken. Without `--name` the
name is the folder name.

| Code | Meaning | Fix |
| --- | --- | --- |
| `PROJECT_PATH_MISSING` | The path does not exist or cannot be read. | Correct the path. For a registered project, `project remove ID`. |
| `PROJECT_NOT_A_DIRECTORY` | The path is a file. | Use the project folder. |
| `GIT_NOT_FOUND` | `git` is not on `PATH`. | Install git. |
| `PROJECT_NOT_A_GIT_REPO` | The folder is not a git work tree. | `git init` in it. |
| `PROJECT_NOT_INITIALISED` | There is no `.tinysdd/config.json`. | `tinysdd init` in it. |
| `PROJECT_CONFIG_INVALID` | `tinysdd config validate` failed. The message carries the CLI's own code, for example `CONFIG_MALFORMED`. | Run `tinysdd --project PATH config validate` and fix what it reports. |
| `PROJECT_ALREADY_REGISTERED` | The same folder is registered. | None needed; `project list` shows its id. |
| `PROJECT_NOT_FOUND` | `remove` found no project with that id. | `project list` for the ids. |
| `REGISTRY_IO`, `REGISTRY_INVALID`, `REGISTRY_UNSUPPORTED_VERSION` | `projects.json` cannot be read or written, is malformed, or has a `schemaVersion` this daemon does not read. The file is left untouched. | Fix or move the file. |

A running daemon follows `project add` and `project remove` without a restart.
A project that stops being valid (the folder moved, `.tinysdd` removed) stays
listed as unavailable with its code and message. The daemon checks it again
when its folder changes and every 60 seconds, and it becomes available again
when the cause is fixed.

## The page

Open `http://127.0.0.1:4817/` (or the address `status` prints) and log in with
the access key. The page needs JavaScript. It follows changes without a reload,
follows the system light or dark theme (with a toggle in the top bar), works by
keyboard and fits a phone.

- **Projects** (`/`). One row per registered project: name, path, whether it is
  available, how many items wait for you, how many workers run, and when its
  state was last read. An unavailable project shows its reason and a command to
  fix it.
- **Overview** (`/p/ID`). The stage of the tasks as counts, then **Your turn**,
  the task table and token usage. **Your turn** lists what waits for you, most
  urgent first: a task to approve (or to approve again because its inputs
  changed), a finished run to apply, an applied run to review, a stale task to
  review again, a task the controller says is next to start, a feature whose
  tasks are all accepted, and tasks blocked by an unaccepted dependency. Each
  item has the exact `tinysdd` command with `<...>` where you fill in a value,
  and a Copy button. The task table shows status, worker and model, what each
  task waits for, and how long a running worker has been going. Usage shows,
  per feature, what the strong model and the workers used; a number TinySDD did
  not get from every source shows as unknown, not as zero.
- **Task view** (`/p/ID/t/TASK`, beside the table). The task's brief, allowed
  and protected paths, dependencies and dependents, the checks manifest,
  approval, the runs that were started for it, the review and, for a closed or
  superseded task, why. File text is cut at 256 KiB.
- **Run view** (`/p/ID/r/RUN`). Opened from a run in the task view or from
  "follow" in the task table. It shows the worker, model, runner and start time,
  tool calls and check runs against their limits, tokens, and the run's events
  as a list: text, tools, results and checks, with filters. The list follows the
  newest event while you are at the bottom. It keeps the newest 3000 rows (up to
  5000 when you ask for earlier ones, 500 at a time), and a run that kept no output or does not
  exist gets its own message. Events come from `tinysdd worker events`, so they
  are not verification or acceptance evidence.

## Reaching it over a VPN

The default is `127.0.0.1`: only the machine itself can connect. To reach the
daemon from another machine, set `host` to an address of this machine, for
example its VPN address, or to `0.0.0.0` or `::` for every interface.

The daemon answers only to `Host` header values that name it: the configured
`host` with the port, `localhost`, `127.0.0.1` and `[::1]` with the port, and
the entries of `allowedHosts`. Anything else gets `421 HOST_NOT_ALLOWED`. This
stops DNS rebinding, where a hostile web page resolves its own name to this
machine and reads the API through your browser. A wildcard `host` does not name
an address you would type, so with `0.0.0.0` or `::` and an empty
`allowedHosts`, `start` refuses to run (`CONFIG_INVALID`). Add the names you
type in the browser. An entry must equal the `Host` header exactly, so include
the port unless the browser sends none:

```json
{ "host": "0.0.0.0", "allowedHosts": ["tinysdd.example.net:4817"] }
```

The daemon speaks plain HTTP. Over a VPN the access key and the page travel
inside the VPN's encryption and nothing more. For TLS, put a reverse proxy in
front:

- Keep `host` at `127.0.0.1` so only the proxy can connect, and set
  `trustProxy` to `true`.
- The proxy must pass the public name in `Host` (and that name must be in
  `allowedHosts`, without a port when the proxy listens on 443), and set
  `X-Forwarded-Proto` and `X-Forwarded-For`.
- With `trustProxy`, `X-Forwarded-Proto: https` adds `Secure` to the session
  cookie, and the last `X-Forwarded-For` hop is the address used for rate
  limiting. Do not set `trustProxy` when clients can reach the daemon directly:
  they could then choose their own address.
- The event streams are server-sent events. The daemon sends
  `x-accel-buffering: no` and a heartbeat comment every 15 to 20 seconds; a
  proxy that buffers responses still breaks them.

## Security

- **What it can read.** The daemon reads the state of every registered project
  through the CLI, plus task files (brief, context manifest, checks manifest)
  and the retained files of runs under `.tinysdd/runs/`. A task file name is
  resolved against the project folder and through symlinks; a name that ends
  outside the project, or is not a regular file, is refused. Run events can
  contain whatever the worker printed or read. Whoever holds the access key can
  read all of it for every registered project. Register only projects you are
  willing to show to the people who have the key.
- **What it cannot do.** It runs only read commands of the CLI (`status`,
  `next`, `config show`, `config validate`, `phase status`, `usage report`,
  `feature report`, `worker status`, `worker events`). On a small test project
  these commands changed no file. The HTTP API has no route that changes a
  project.
- **Session.** A successful login sets the cookie `tsui_session`: `HttpOnly`,
  `SameSite=Strict`, `Path=/`, and `Secure` only behind a trusted proxy that
  reports HTTPS. A session ends after 12 hours without a request or 7 days at
  most, and when the daemon restarts.
- **Rate limiting.** After five failed key attempts within a minute, an address is
  locked out until the oldest of them is a minute old (`429 RATE_LIMITED` with
  `Retry-After`). A wrong bearer key counts as a failed attempt. Successes are
  not counted.
- **Request guards.** Every route except `/health` checks the `Host` header
  (421). A POST needs an `Origin` equal to its `Host` (403), `content-type:
  application/json` (415) and at most 64 KiB (413). Responses carry
  `nosniff`, `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer`, and
  JSON responses `cache-control: no-store`.
- **Page.** The page is served with a Content Security Policy that allows only
  its own script and style (`default-src 'self'`, no inline script or style).
  It sets event text as text, never as markup.
- **Logs.** The daemon logs its start line, project availability changes with
  the path and reason, registry problems and the error behind an internal
  server error. It has no access log, and it logs neither the access key nor
  request headers. `/health` shows the version, pid and CLI path without a key.

## HTTP API

Every route returns JSON, `{ "ok": true, "data": ... }` or
`{ "ok": false, "error": { "code", "message" } }`, except the event streams and
the static files of the page. Nothing in it changes TinySDD state.

| Route | Key | Purpose |
| --- | --- | --- |
| `GET /health` | no | Version, pid, CLI path and version. |
| `POST /api/login` `{ "key" }`, `POST /api/logout`, `GET /api/session` | no | Session cookie. |
| `GET /api/projects` | yes | Projects with availability and reason, task counts per status, `refreshedAt`. |
| `GET /api/projects/:id` | yes | Snapshot: tasks, next action, launches, workers, usage, acceptance per feature, `refreshedAt`, `lastError`, `eventId`. |
| `GET /api/projects/:id/tasks/:taskId` | yes | The task plus the text of its brief, context manifest and checks manifest (256 KiB each, with a `truncated` flag). |
| `GET /api/projects/:id/events` | yes | Server-sent events: `snapshot` with the names of the changed parts, a heartbeat comment every 20 seconds, replay from `Last-Event-ID` (or `?lastEventId=`), one `resync` event when that id is older than the 256-event buffer. |
| `GET /api/projects/:id/runs/:runId` | yes | What the run folder retains: task, runner, provider, model, worker, limits, outcome, duration. |
| `GET /api/projects/:id/runs/:runId/events?after=N&limit=N` | yes | A page of normalized events (`limit` from 1 to 2000). |
| `GET /api/projects/:id/runs/:runId/stream` | yes | Server-sent events of a run: `run-event`, `problem`, `complete` and `gone`; heartbeat every 15 seconds; resumes from `Last-Event-ID`. |

The daemon keeps each project's snapshot current by watching the project's
`.tinysdd/` files (150 ms after a change, plus a full read every 30 seconds)
and calling the CLI again for the parts that changed. A followed run is read
every 1.5 seconds, slowing to 8 seconds while nothing is new. When the CLI
answers `LOCKED`, the daemon retries up to five times.

## Development

```sh
cd ui
npm ci
npm run gate            # build, typecheck, lint, then the daemon and page unit tests
npm test                # build, then node --test on dist/
npm run test:browser    # one end-to-end test in headless Chromium; not part of gate
```

`test:browser` needs a Chromium for Playwright: `npx playwright install chromium`.

Where things are:

- `src/`: the daemon. Tests sit next to the code as `*.test.ts` and run with
  `node:test` after the build.
- `web/`: the page: `index.html`, `styles.css` and `src/`, compiled by
  `web/tsconfig.json` into `dist/web/`. Logic without a DOM (what is "your
  turn", sorting, status pills, usage with unknown values) is in pure modules
  with tests next to them.
- `src/api/contract.d.ts`: the wire types shared by daemon and page, imported
  with `import type` only.
- `e2e/`: the browser test.

CI runs `npm run gate` on Node 22.19.0 and 24 (`.github/workflows/ci.yml`).
The conventions for changing `ui/` are in [AGENTS.md](../AGENTS.md).

## Known limits

Only what was not verified is listed here.

- The page was tried only in Chromium.
- Nothing was run against a live Pi or OpenCode worker. The run view and the
  `worker events` parsers were tested with recorded and fake run output.
- A launch that is still running records no run id. The daemon matches it to
  the first run folder of the same task that began after the launch was
  requested (and before that task's next launch). It is a heuristic: if the
  match is wrong or the run folder is not there yet, "follow" is missing or
  points at the wrong run.
- `tinysdd worker events` exits 1 with a `WORKER_FAILED` error for a run whose
  outcome is not `completed` (for example `tool_limit` or `timeout`). The
  events are still in the error's `data`, and the daemon reads them from there.
  The daemon only knows `WORKER_FAILED` and `WORKER_SCOPE_VIOLATION` this way.
- Linux only. macOS and Windows were not tried.
- A reverse proxy with TLS, and access from another machine, were not tried
  against a real proxy or VPN.
- Local runs used Node 26; Node 22.19.0 and 24 are covered by CI only.

## Not yet

These are planned for later steps and do not exist in step 1: scheduling
several tasks at once with slots per worker, settings pages, approving,
applying or reviewing from the page, documents with inline feedback, the chat
with the controlling agent, and the product stage (interview and brief).
