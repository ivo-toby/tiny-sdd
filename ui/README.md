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
