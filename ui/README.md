# tiny-sdd-ui

Local daemon for the TinySDD operator UI. Separate from the dependency-free CLI in the repository root: it has its own `package.json`, is written in TypeScript and is not part of the published `tinysdd` package yet.

```sh
cd ui
npm ci
npm run build   # tsc to dist/
npm test        # builds, then runs node --test on dist/
npm run gate    # typecheck, lint, build, test
node dist/bin.js start [--detach]   # also: stop, status [--json]
```

The config file is created on first `start` at `$XDG_CONFIG_HOME/tiny-sdd-ui/config.json` (mode 0600, random access key). Data and the pid file live in `$XDG_STATE_HOME/tiny-sdd-ui`. Override both with `TINY_SDD_UI_CONFIG_DIR` and `TINY_SDD_UI_DATA_DIR`. The default port is 4817.

## HTTP API

Every route is JSON (`{ "ok": true, "data": ... }` or `{ "ok": false, "error": { "code", "message" } }`) with `cache-control: no-store`. Nothing in it changes TinySDD state.

| Route | Needs key | Purpose |
| --- | --- | --- |
| `GET /health` | no | version, `pid`, TinySDD binary |
| `POST /api/login` `{ "key" }`, `POST /api/logout`, `GET /api/session` | no | session cookie `tsui_session` (HttpOnly, SameSite=Strict) |
| `GET /api/projects` | yes | projects with availability and reason, task counts per status, `refreshedAt` |
| `GET /api/projects/:id` | yes | snapshot: tasks, next, launches, usage, `refreshedAt`, `lastError`, `eventId` |
| `GET /api/projects/:id/tasks/:taskId` | yes | the task plus the text of its brief, context manifest and checks manifest (256 KiB each, `truncated` flag) |
| `GET /api/projects/:id/events` | yes | server-sent events: `snapshot` events with the changed part names, a heartbeat comment every 20 s, replay from `Last-Event-ID` (or `?lastEventId=`), one `resync` event when the id is older than the 256-event buffer |

API clients may send `Authorization: Bearer <access key>` instead of logging in. Five failed key attempts per minute and remote address lock that address out for the rest of the minute (429 with `Retry-After`). Sessions live in memory, last 12 hours idle and 7 days at most, and are lost on restart.

Static files of the page are served from `dist/web/` (built by the page's own build step); `/` says so when the folder does not exist.

Request guards, applied to everything except `/health`: the `Host` header must be the configured address, `localhost`/`127.0.0.1`/`[::1]` with the port, or an entry of `allowedHosts` (421 otherwise); a POST needs an `Origin` equal to its `Host` (403) and `content-type: application/json` (415), at most 64 KiB (413).

Optional config keys:

- `allowedHosts`: list of extra `Host` values (`host` or `host:port`). Required when `host` is `0.0.0.0` or `::`: without it a hostile web page could reach the daemon by DNS rebinding, so `start` refuses.
- `trustProxy`: `true` when a reverse proxy terminates TLS in front of the daemon. Then `X-Forwarded-Proto: https` adds `Secure` to the cookie and the last `X-Forwarded-For` hop is the address used for rate limiting. Default `false`.

`stop` only signals the recorded pid after `/health` at the recorded address returns the same pid (or, if nothing answers, `/proc/<pid>/cmdline` shows the daemon entry file); otherwise it fails with `STOP_UNVERIFIED` and says how to check by hand.

A project added or removed with `tiny-sdd-ui project add|remove` while the daemon runs is followed without a restart. An unavailable project is checked again when its folder changes and every 60 seconds.
