# tiny-sdd-ui

`tiny-sdd-ui` is a daemon that runs next to TinySDD on the machine where the
work happens and serves a web page. For each registered project the page shows
what waits for you, which task is where, which worker and model is on it, and
what a running worker is doing.

It reads project state through the `tinysdd` CLI and a few files under
`.tinysdd/`. For a task it changes state only when a logged-in operator presses a
button: approve, start a worker, stop it, apply a run, review it, accept a
feature (see [Actions from the page](#actions-from-the-page)). Each button runs
the one `tinysdd` command shown next to it, and the CLI decides; the daemon never
writes `.tinysdd/` itself. It also starts a project: from the page you can
register a folder, create it, run `git init` and run `tinysdd init` in it (see
[Adding a project from the page](#adding-a-project-from-the-page)).

It is not a replacement for the CLI. It does nothing on its own: approving does
not start a worker, a finished run is not applied, and nothing is accepted
without a request from the page. See [Not yet](#not-yet).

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
| `tiny-sdd-ui status [--json]` | Prints whether it runs, the pid, the address, the daemon version, the CLI path and version, and the config file path (`configFile` with `--json`), also when it does not run. It never prints the access key. |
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

The data directory holds `projects.json` (the registry), `tiny-sdd-ui.pid`, `reviews/` and `features/` (the loops' own state) and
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

The daemon reads the file at start. Change it by hand, then restart, or change
`controller`, `reviewer`, `review`, `projectRoots`, `host` and `port` through
the [settings routes](#settings-routes) (or the Settings view of the page), which write this file and apply what
can be applied without a restart. An unknown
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
| `projectRoots` | no | the home directory of the user running the daemon | Non-empty list of absolute folders. The page may only register, create or initialise projects inside one of them. `tiny-sdd-ui project add` on the command line is not limited by it. See [Adding a project from the page](#adding-a-project-from-the-page). |
| `trustProxy` | no | `false` | `true` when a reverse proxy in front of the daemon terminates TLS. |
| `reviewer`, `review` | no | not set | The adversarial review loop: the reviewing model and the loop's rules. Off unless `review.enabled`. See [The adversarial review loop](#the-adversarial-review-loop). |
| `documentReviewer` | no | not set | The reviewer of the [document loop](#the-document-loop-brief-design-slices): a different model than the controller, which writes. Same keys as `reviewer`. |
| `controller` | no | not set | The controlling agent of the page's conversations: an object with `provider`, `model` and more. Without a provider and a model no conversation can start. See [Conversations with the controlling agent](#conversations-with-the-controlling-agent). |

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

## Adding a project from the page

On the project list, **Add project** (`/add`) walks through four steps. The
worker's provider and model are chosen from the names in Pi's `models.json`
(in `$PI_CODING_AGENT_DIR`, else `~/.config/pi/agent`); the daemon reads only
provider names and model ids from it, never keys or other fields. The page then
lists the profiles from `tinysdd models` whose route equals the model, or the
`tinysdd profiles new --route <model id>` command when none matches. When the
file cannot be read, provider and model are free text. `tinysdd init` can only
create a Pi worker, so this flow offers no OpenCode choice: initialise without a
worker and add an OpenCode worker afterwards under Settings, in the Workers card.
Nothing changes until you press the button of a step.

1. **Path.** The absolute path of a folder on the daemon's machine. Checking it
   changes nothing.
2. **Check.** The page says what the folder is: it does not exist, is a file,
   is not in a git work tree, has no `.tinysdd/config.json` (not initialised),
   has a TinySDD config the CLI refuses (`config_invalid`, with the CLI's own
   code), is ready, is already registered, or is outside the project roots.
3. **Prepare.** For a folder that does not exist, **Create folder and git
   repository** makes it (with missing parents) and runs `git init`. For a
   folder that is not a work tree, **Run git init**. For a folder that is not
   initialised, **Initialise project** runs `tinysdd init`. The worker choice
   comes from `tinysdd models`: a profile that names a model route, a worker
   name (default `worker`) and the provider id. `init` gets the profile's
   route as `--model` and the profile as `--profile`, so a route with several
   profiles is no problem. The provider id is not in the CLI's output; the page
   suggests the first part of the route (`titan/llamacpp/x` gives `titan`) and
   you can change it. Untick **Set up a worker now** to initialise without a
   worker. When the CLI refuses, the page shows its message and code unchanged.
4. **Register.** **Register project** (name defaults to the folder name) adds
   the project and opens its inbox.

A registered project that is not a git work tree or not initialised shows a
**Repair** link in the list (and on its page); it opens the same steps at that
folder (`/p/ID/repair`). `tinysdd init` does not change an existing config, so
for an invalid config there is nothing the page can run: it shows the CLI's
message and `tinysdd config validate`, and **Check again** reads the folder
once you fixed the file by hand. A folder that is gone still offers only
`tiny-sdd-ui project remove ID`. A project outside `projectRoots` shows its
reason and command but cannot be repaired from the page.

Which folders the page may touch is set by `projectRoots`. A path is checked
twice before anything changes: as written (with `..` resolved), and after
following symbolic links for the nearest part that exists, so a link inside a
root that leads out is refused. The root itself is allowed. The refusal is
`PATH_OUTSIDE_ROOTS`. Every later step works on the real path that was checked.

| Code | Meaning | Fix |
| --- | --- | --- |
| `PATH_OUTSIDE_ROOTS` | The folder is not inside a project root. | Pick a folder inside one, or add its parent to `projectRoots` and restart. |
| `PROJECT_CREATE_FAILED` | The folder could not be made. | Check the permissions of its parent. |
| `GIT_INIT_FAILED` | `git init` failed. | Run `git init` in the folder by hand to see why. |
| `PROJECT_ALREADY_INITIALISED` | The folder has `.tinysdd/config.json`; `init` would not change it. | Use Check again, or fix the config by hand. |
| `TINYSDD_ERROR` | The CLI refused. The answer carries the CLI's `cli.code` and `cli.message`. | Do what the message says, for example choose another profile. |
| `INVALID_BODY` | The request is malformed, or asks for nothing (create needs `createDirectory` or `gitInit` set to true). | Use the page. |

## The page

Open `http://127.0.0.1:4817/` (or the address `status` prints) and log in with
the access key. The page needs JavaScript. It follows changes without a reload,
is dark by default (a toggle in the top bar switches to light, and the choice is
kept in this browser; the system's colour scheme does not pick the theme), works
by keyboard and fits a phone.

- **Settings** (`/settings`), linked from the project list: the daemon scope of
  the settings view alone, for when no project is open.
- **Projects** (`/`). One row per registered project: name, path, whether it is
  available, how many items wait for you, how many workers run, and when its
  state was last read. An unavailable project shows its reason, a command to
  fix it, and, when the page can fix it, a **Repair** link. **Add project**
  starts the steps above.
- **A project** has a shell: a top bar with a monospace trail
  (`tiny-sdd / project / view`), the connection state, the theme toggle and Log
  out; a navigation on the left (above the view on a narrow screen) with counts;
  and a status line at the bottom (project, feature, review loop settings,
  auto-accept, tokens, when the state was last read). The navigation has
  **Inbox** and **Features** on top (while a feature page is open, its title is
  an indented entry under Features), then a group **Project NAME** with **Work
  log**, **Runs** and **Usage**, then **Settings**. Conversations and Changes are
  no entries any more: a conversation belongs to the step of a feature (or to
  "Without a feature") and the changes are one button on a feature. The project
  opens on Features. Words for the person who decides are on the page; the
  TinySDD names (change, brief, design, slices, task) stay in files, the CLI,
  routes and the technical details. Each entry is a view with its own address:
  - **Features** (`/p/ID`, also `/p/ID/features`): see [The Features board and
    the feature page](#the-features-board-and-the-feature-page).
  - **Inbox** (`/p/ID/inbox`), written for the person who decides, not for the
    CLI. A cross-section **grouped per feature**: each group has the feature's
    title, a PRODUCT or BUILD badge and a link to the feature page, and holds
    the cards that wait for you there: a part to say go or OK to, a text to read
    (document), an interview question. An interview that asks a question is a
    group of its own; the parts that belong to no feature are the group "Without
    a feature". Product groups come before build groups (the earlier the step,
    the earlier the group). A blocked part stays in its group with what it waits
    for. A part's card is headed "Part N of M: <title>" (the brief's title without "Task brief:" and without the task id, which sits beside it as a small label). It has:
    - the **four steps** of the part (you say go, the worker builds it, the
      reviewer checks it, you accept the result), the current one marked and the
      finished ones done. They follow the project's settings: without the review
      loop there is no reviewer step, and with auto-accept on, step 4 says that
      it happens by itself when the review is clean and the checks pass. A run
      that failed or was stopped, or a review that hit the round limit, shows on
      its own step in one plain sentence that says the way forward, with the
      code after it.
    - **What gets built** and **Done when**, from the brief (see below), and on
      the right **what happens when you say go / OK**: only facts the page
      has (the worker and its model, or that you choose the worker when the
      project has several, the reviewer's model and the most rounds,
      whether the result returns to you or is accepted by itself, which parts can
      start afterwards). A duration appears only when earlier completed runs of
      the same worker in this project give a basis ("last time it took 3 min",
      "usually about 4 min").
    - at step 4 **what came out**: the checks, the review rounds and what was
      found, how many files and lines changed, and whether every file is inside
      the agreed paths (read from the same changes route as the diff view).
    - one **button** that does the whole job (see
      [Actions from the page](#actions-from-the-page)) and, under it, one line
      "as NAME · note “…” · change". The smaller choices sit beside it: read the
      full brief, approve without starting, look at the changes, send back with
      a remark, and "not yet" (which only stops this browser from showing the
      card at full size; nothing is recorded).
    - everything technical (the files, protected paths, checks and the exact
      `tinysdd` command with a Copy button) in **one disclosure** that remembers
      whether it is open across redraws.

    A feature that is ready to accept and tasks blocked by an unaccepted
    dependency stay in the Inbox in the same words. Below the groups, one row per
    running launch links to its run. The count beside **Inbox** (amber) is the
    number of items that wait for you. The count beside **Features** is how many
    features and ideas the project has (never amber: amber is only for what waits
    for you).

    **Columns** (the board of the parts of a feature, step 5 of its page). `pending_approval`, `stale_approval` -> waits for your go.
    `ready` -> worker builds (a working launch), or waits for your go to start it
    (approved, no worker running, also after a failed or stopped run and after a
    send-back). A finished completed run -> reviewer checks while the review loop
    reviews it, else waits for your OK; a clean review, a round limit, a failed
    check and `stale` are waits for your OK too. `accepted`, `closed`,
    `superseded` -> done. `blocked` (a dependency, or a verdict that blocked it)
    -> later. A status the page does not know keeps its task in "worker builds"
    instead of dropping it.

    **Where "what gets built" comes from.** The daemon reads the brief file of a
    task (cached by modification time and size) and puts `summary` next to
    `title` in the snapshot. No model is called and no brief is ever edited. A
    brief with an optional `## For the operator` section (new in the task and
    slice brief templates, and in the controller and slices-writer
    instructions) gives the text under its `What gets built:` and `Done when:`
    labels. A brief without it shows the first paragraph of "Outcome and
    boundaries", marked as such, with "Read the full brief"; "Done when" is then
    left out, never invented.
  - **Work log** (`/p/ID/tasks`): the table of all parts (the former Tasks view) with status, worker and model,
    what each task waits for and how long a running worker has been going. The
    count is accepted over total.
  - **Runs** (`/p/ID/runs`): every launch, newest first, with its run, task,
    worker, status, start and duration; a run links to its events.
  - **Conversations** (`/p/ID/conversations`) and **Changes** (`/p/ID/changes`)
    still open as before but are no longer in the navigation: the first lists
    every conversation, the second has the entries to the diff views, one per
    feature and one per task whose run is applied or accepted.
  - **Usage** (`/p/ID/usage`): per feature, what the strong model and the
    workers used; a number TinySDD did not get from every source shows as
    unknown, not as zero. The count in the navigation is the total, with a `+`
    when some numbers are unknown. The strong-model row includes the model use
    of the product steps (interview, writer, reviewer, comment answers) once the
    daemon recorded it (see "The use of the product steps"), also for a feature
    that has no part yet.
  - **Settings** (`/p/ID/settings`): the daemon defaults and this project's
    overrides, with a switch between **all projects** and the project. Every
    group has a title and one line on what it is for. The global page has four
    groups, in this order: **Who writes and who checks** (provider, model and
    thinking of the controller, the reviewer and the reviewer for specs and plans,
    chosen from Pi's list, names only; where the list comes from is said once for
    the group; each role keeps the names of its environment variables behind
    **Advanced**), **What the writer may look up** (the MCP servers), **Rules**
    (**Review**: whether it starts after every worker run, the threshold as P0 to
    P4 buttons, most rounds, the operator name and **Accept without me**;
    **Interview**: most questions) and **This daemon** (host, port and the folders
    that may hold projects, last because it is rarely touched). In a project, each
    field is marked **default** (it follows the setting for all projects, which is
    shown) or **own value** (with the default shown and a **Use default** button);
    clearing an override sends `null` and the
    project follows the default again; nothing a project cannot change is shown. The project page starts with the **Workers** group. Groups that apply at once
    (Workers, MCP servers) are marked **applies at once**, drawn with a dashed edge and are not part of the
    form; the fields of the other groups share one **Save** bar at the end of the groups (it is not fixed to the window, so it never covers a group).
    In a project, a **Workers** card lists the
    project's workers and edits them through the `tinysdd worker set|remove|default`
    commands (see [Worker routes](#worker-routes)): each row has a small label for its
    type, **Pi** or **OpenCode**, and the add and edit forms start with a choice of type. For
    a Pi worker, provider and model come from Pi's list (typed when the list cannot
    be read). For an OpenCode worker, the form asks for the absolute path of its OpenCode
    config file, and offers the provider and model names found in that file as
    suggestions (a name can always be typed; when the file cannot be read, the page says
    why in one sentence). Changing a worker's type is allowed when the result is a valid
    config; the file path is not kept for a Pi worker. The page shows the profile the CLI would use for the chosen model and whether it is
    measured, proposed or absent. Its **Profile** picker always starts with **New profile…**,
    then automatic selection and every profile from `tinysdd models` plus the repository's
    `profiles/` catalog on GitHub. **New profile…** opens a form with sane defaults (128000
    context window, 2 parallel slots, 32768 max response tokens, 10 minute timeout, medium
    thinking, reasoning on) and creates a local profile through `tinysdd profiles new`.
    Picking a GitHub profile installs it with `tinysdd profiles import` when the worker is
    saved; a GitHub read failure leaves the local profiles usable and shows one sentence.
    Each row also has **Save** (sends only what changed), **Make default**,
    **Remove** (asks twice), and a form to add a worker. Each row has a closed **Run limits**
    line (what applies now, for example "10 min (default), 100 tool calls (default)") that opens
    two number fields: **Time limit (minutes)** (whole minutes, default 10, at most 60; the page
    sends milliseconds as `--timeout-ms`) and **Tool calls** (default 100; `--max-tool-calls`).
    An empty field means the default and shows it as its placeholder (or the profile's value,
    when the profile sets one); emptying a saved value sends `default`, which removes it from
    the config. The other limit keys of the worker are not touched. With a CLI whose `worker set`
    lists no `--timeout-ms` and `--max-tool-calls` the fields show what applies, are disabled and
    say why in one sentence. A refusal of the CLI shows
    next to its field, or on the row when it names none; unsaved text in a row
    survives redraws and re-reads. With a CLI that lacks those commands the rows are
    read only, under one sentence that says what to upgrade. The daemon fields (host, port, folders)
    and the environment variable names are each marked **restart to apply**
    (a notice stays up while a saved value is not yet in use). **Save** sends only
    the fields you changed, shows a refusal next to its field and says which
    changes are live and which need a restart; **Discard** goes back to the saved
    values. What you typed is kept when the page redraws, and the status line and
    the inbox follow a saved review setting at once. The access key and the values
    of environment variables are never on the page.

  A task, a run, a conversation and a diff open inside the same shell and keep
  the navigation entry they belong to (Work log, Runs, and Features for a
  conversation, a feature's changes and the page of what has no feature).
- **Task panel** (`/p/ID/t/TASK`). A dialog that slides in from the right over
  the tasks view (full screen on a phone; no slide under reduced motion). Focus
  moves in and stays in; Escape, **Close** and a click on the backdrop close it
  and return focus to the task's row. A link to a task opens the tasks view with
  the panel open, and browser Back closes it. It shows the brief rendered as
  Markdown (a **Source** button shows the raw text), allowed and protected
  paths, dependencies and dependents, the checks manifest, approval, the runs
  started for it, the review and, for a closed or superseded task, why. File
  text is cut at 256 KiB. **Actions** at the top offers what fits the task's
  state, and Stop for a working launch.
- **Markdown** is rendered by the page's own renderer, because brief text is
  untrusted. It supports headings, paragraphs, lists, tables, code, quotes,
  emphasis and links. Only `http`, `https` and relative links become links;
  raw HTML is shown as text; an image is shown as its alt text and path and is
  never loaded.
- **Help.** A **?** next to a status, **Your turn**, an action, **Run**,
  **Worker**, **Checks** or the path lists explains it in place. It is a button
  (keyboard and screen reader), not a tooltip; Escape closes it. A first visit
  shows one hint at the top of the inbox; **Got it** hides it for good (kept
  in this browser's localStorage).
- **Copy** uses the clipboard API where the page is a secure context, and falls
  back to selecting the text and `execCommand('copy')` on plain HTTP. It says
  **Copied** only when it worked; otherwise the text is selected and the button
  says to press Ctrl+C.
- **Breadcrumb and Back.** Every view below the project list has a breadcrumb
  (project, then the view, task or run), each a link. Navigation uses the history, so
  Back and Forward work everywhere. The product name links to the project list
  (there is no project switcher in the top bar).
- **Run view** (`/p/ID/r/RUN`). Opened from a run in the task view or from
  "follow" in the task table. It shows the worker, model, runner (Pi or OpenCode) and start time,
  tool calls and check runs against their limits, tokens, and the run's events
  as a list: text, tools, results and checks, with filters. A working launch has
  a **Stop worker** button; a launch that failed shows its launcher's code and
  message above the events. The list follows the
  newest event while you are at the bottom. It keeps the newest 3000 rows (up to
  5000 when you ask for earlier ones, 500 at a time), and a run that kept no output or does not
  exist gets its own message. Events come from `tinysdd worker events`, so they
  are not verification or acceptance evidence.

## Actions from the page

Every action is one `tinysdd` command, or two for the three one-click buttons
below, that the daemon runs for a logged-in operator and nothing else. The button
only shows when the snapshot says the action is possible (a task is pending
approval, a completed run is waiting, a feature has only accepted tasks, a launch
is working); the CLI still refuses whatever it would refuse on the command line,
and its refusal is shown at the button as the CLI printed it: message and code,
for example `APPROVAL_STALE` or `FEATURE_NOT_ACCEPTED`. Beyond the two steps of
a one-click button there is no automatic follow-up.

**One-click buttons.** Each runs its two CLI steps in order on the daemon, one
request, and serialises requests of the same task.
- **Go: build this part** (`POST .../go`): `task approve`, then `worker start`.
  It reads the project again first and skips the approval when the task is
  already approved and current.
- **OK: take it into the project** (`POST .../ok`): `task apply` of the run, then
  `task review --verdict accepted`. The evidence is the newest review-loop report
  of the task; when there is none the page asks for a file. It skips the apply
  when the task already holds that run. A run is not named when the project
  already applied it; then only the review is recorded.
- **Send it back with a remark** (`POST .../send-back`): the daemon writes the
  remark as an ordinary Markdown file `docs/reviews/<task>/operator-<time>-<id>.md`
  in the project (never under `.tinysdd`; it uses the same atomic, symlink-safe
  writer as the review reports), then `task review --verdict revision` with that
  file as evidence, then `worker start --base-run RUN` so the worker builds on
  top of what it built.

When the project has more than one worker (see Settings), the start actions
show a **Worker** picker next to their button or in their form: Go, Send back
and Start worker preselect the task's worker, else the project's default. The
chosen name goes to `worker start --worker NAME`.

**A failure between the two steps** is shown as exactly that, never as a plain
error: `APPROVED_NOT_STARTED` ("Approved, but the worker did not start"),
`APPLIED_NOT_ACCEPTED` ("The files are in your project, but your OK was not
recorded") and `SENT_BACK_NOT_STARTED`. The card shows the sentence, then the
CLI's own code, and its main button becomes the second step only ("Try starting
the worker again", "Try recording my OK again"). A repeat does not redo the first
step: the page offers the start alone, and the daemon, which reads the project
before it decides, would skip the done step on a repeated request as well.

| Button | Where | CLI command | Asks for |
| --- | --- | --- | --- |
| Go: build this part | Inbox card | `task approve`, then `worker start --task --worker` | name (kept in this browser); the note is filled in; worker when the project has more than one |
| OK: take it into the project | Inbox card | `task apply --id --run --by`, then `task review --verdict accepted --evidence --by` | name; optional notes file (newest report or a short generated note when blank) |
| Send it back with a remark | Inbox card | `task review --verdict revision --evidence FILE`, then `worker start --base-run --worker` | name, remark; worker when the project has more than one |
| Approve / Approve again | Task view, "approve without starting" | `task approve --id --by --reason` | name, reason |
| Start worker | Inbox card, task view | `worker start --task [--worker]` | worker when the project has more than one; otherwise the task's worker, else the CLI's default |
| Stop worker | Task view, run view | `worker stop --id LAUNCH --wait-ms 15000` | confirmation |
| Verify / Verify again | Run table, task view | `task verify --id --run` | nothing; runs the task's approved checks on the run's candidate, records a result and no verdict |
| Apply run | Task view | `task apply --id --run --by` | name |
| Review | Task view | `task review --id --verdict --evidence --by` | verdict, name; optional review notes file |
| Accept the feature | Inbox card | `feature accept --feature --by --reason` | name, reason |

**Confirmation.** In the task view, approve, apply, review, accept and stop open
a form that lists what the action binds (the brief, context and checks files and
the allowed and protected paths for an approval; the run and its files for an
apply; the applied run and the allowed files for a review; the accepted tasks for
a feature) and changes nothing until you press its confirm button. On an Inbox
card the buttons run at the click: what will be recorded is the line under the
button ("as ivo · note “Brief, checks and allowed paths read and agreed.” ·
change"), and a missing name opens its field instead of sending anything; the
notes file is optional. While a command runs the button is disabled and says
"Working…". When it went through, a notice at the top shows what was done, with
any warnings the CLI printed (for example about the worker's qualification),
until you dismiss it; the task, the Inbox and the pills follow through the event
stream.

**Who you are.** The CLI wants `--by LABEL`, a free text label; it does not check
it, and neither does the page. The page does not guess: the name field starts
empty, and after a successful action it offers the name you typed last the next
time, kept in this browser's local storage only (`tiny-sdd-ui.operator`). The
daemon passes it on as given. The reason of an approval or a feature acceptance
is likewise your text.

**Review notes are optional in the page.** `task review` has no reason flag. It
takes `--evidence PATH`, a non-empty file of the project that holds the review
notes; the CLI reads it and records its digest. The field for that path is
optional: leave it blank and the daemon uses the newest review report of the task,
or writes a short generated note under `docs/reviews/<task>/operator-*.md` and
sends that path. A path you type is sent as given; a missing or empty file the
CLI refuses (`PATH_NOT_FOUND`, `INVALID_EVIDENCE`). The three verdicts are the CLI's:
`accepted`, `revision`, `blocked`. While you type in the field the page lists
matching project files (`GET .../files`, a combobox: arrow keys and Enter, or a
click, choose one), review-loop reports of the task first. When the review loop
wrote a report for the task, the field starts with the newest one. Any other path
can still be typed; the list is a help, the CLI is the check.

**Providers and keys.** `worker start` launches a detached worker, and that
worker inherits the environment of the daemon, because the daemon starts the CLI
without changing it. The daemon takes no key from the page and stores none. Start
the daemon from a shell that has the provider keys and any other variables the
worker needs:

```sh
export PROVIDER_API_KEY=...        # whatever your worker's provider reads
node /path/to/tiny-sdd/ui/dist/bin.js start --detach
```

A daemon that was started without them (for example from a service manager) starts
workers without them; stop it, set the variables in the shell and start it again.
The page never shows environment values. When a launch ends at once, the page
shows what the launcher wrote to the launch's `result.json`: its error code and
message and, when the worker ran, its outcome. This is shown in the task view
(runs table), above the events of the run, and on the next "Start a worker" item.
The page does not say why beyond that; for the cause read the message, then the
run's events or run the shown command in a terminal.

**Daemon-side codes.** An action route answers like the others: `{ "ok": false,
"error": { "code", "message", "cli"? } }`.

| Code | HTTP | Meaning |
| --- | --- | --- |
| `UNAUTHENTICATED`, `ORIGIN_NOT_ALLOWED`, `UNSUPPORTED_MEDIA_TYPE`, `BODY_TOO_LARGE`, `HOST_NOT_ALLOWED` | 401, 403, 415, 413, 421 | The session and request guards, as for every POST. |
| `INVALID_BODY` | 400 | A field is missing, blank, too long (name 100, reason 2000, path 500 characters), has an unknown name or is not a valid id, verdict, run id or launch id. Nothing ran. |
| `PROJECT_NOT_FOUND`, `PROJECT_UNAVAILABLE` | 404, 409 | The project is not registered or cannot be read now. |
| `TINYSDD_ERROR` | 422 | The CLI refused. `error.cli` has its own `code` and `message`; the page shows them unchanged. |
| `APPROVED_NOT_STARTED`, `APPLIED_NOT_ACCEPTED`, `SENT_BACK_NOT_STARTED` | 422 | Step 1 of a one-click button went through and step 2 did not. The message says which; `error.cli` holds the CLI's refusal of step 2. |
| `NO_EVIDENCE` | 409 | **OK** was sent without a file and the task has no review report. Nothing ran. |
| `TINYSDD_TIMEOUT`, `TINYSDD_SPAWN_FAILED`, `TINYSDD_INVALID_OUTPUT` | 500 | The CLI did not answer in 30 seconds, could not be started, or printed something that is not its envelope. The command may or may not have run: read the project again before repeating it. |

## Conversations with the controlling agent

**Conversations in this step** (a button on every feature page, with the number of them) and **Conversations without a feature** (on the page
"Without a feature") list the conversations of that step, and **New conversation** opens a chat with a controlling agent. The conversation is
stored with the feature and the step it was started from (an optional link in the daemon's own index; a conversation from before has none and
belongs to "Without a feature"), and its Back link returns to that step. A conversation started from a step tells the agent which
feature and step the operator is in, where the feature's files are, and to read them before its first answer; this is added to the
agent's prompt each time its process starts. The agent itself is
the same everywhere: [Pi](https://github.com/earendil-works/pi) in RPC mode, one process per
open conversation, started in the project folder with the `tinysdd` skill and
nothing else (`--no-extensions --no-mcp --no-prompt-templates --no-skills
--skill <skill> --no-approve`, tools `read,bash,edit,write,grep,find,ls`). You
describe an idea, the agent answers, and the page shows its text as it streams,
its reasoning (collapsed) and every tool call as a compact row. A `bash` call that
runs `tinysdd` is marked, so you see what the agent registered; the tasks it
registers then appear in the tasks view like any other. While the agent works the
send button reads **Steer** (your message joins the running turn) and **Stop**
ends the turn. Text is shown as plain text, never as Markdown or HTML.

The agent is told to show its proposed split of the work and wait for your
go-ahead before it registers tasks, and never to approve, review or accept for
you. That is a prompt, not a guarantee: you approve and accept in the inbox or
on the command line, as before.

**The controlling agent is not sandboxed.** It runs as the user of the daemon, in
the project folder, with that user's permissions, and it has `bash`. It can read
and change any file that user can, run any program and use the network. Workers
are sandboxed; the controlling agent is not. Do not put the daemon on a machine or
account whose files you would not hand to a coding agent, and read the tool rows.

### Settings

Add a `controller` object to the daemon config and restart (or save it through [`PUT /api/settings`](#settings-routes), which applies it to the next conversation without a restart):

```json
{
  "controller": {
    "provider": "anthropic",
    "model": "claude-sonnet-4-5",
    "thinking": "medium",
    "envPassthrough": ["ANTHROPIC_API_KEY"]
  }
}
```

| Key | Default | Meaning |
| --- | --- | --- |
| `agent` | `"pi"` | `pi` or `claude`: which agent runs the role. See [Claude as the agent](#claude-as-the-agent). With `claude`, `provider` and `piBin` are not used. |
| `provider`, `model` | none | Pi's `--provider` and `--model`. There is no default: without both (here or in a project override) the page refuses to start a conversation with `CONTROLLER_NOT_CONFIGURED`, naming the missing key. Set them on the Settings page (or through `PUT /api/settings`); a saved value applies to the next conversation, with no restart. |
| `thinking` | Pi's own | `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. |
| `piBin` | `pi` | The Pi executable: a name found on the daemon's `PATH`, or an absolute path. |
| `skillPath` | `~/.agents/tinysdd/skills/tinysdd` | The `tinysdd` skill folder that `tinysdd setup` installs. A folder without `SKILL.md` is refused with `CONTROLLER_SKILL_MISSING`. |
| `envPassthrough` | `[]` | Names of daemon environment variables handed to the agent process. |
| `mcpServers` | `[]` | Names of MCP servers from Pi's own `mcp.json` that the controller model may use: the controlling agent, the document writer and the interviewer. Empty means `--no-mcp`. See [Web search for the writer](#web-search-for-the-writer); the Settings page edits it in the group **What the writer may look up**. |
| `idleMinutes` | 15 | An agent process with no activity is stopped after this long and started again, with the same session, on the next message. |
| `maxProcesses` | 4 | Most agent processes at once. A message that would start one more is refused with `CONVERSATION_LIMIT`; delete a conversation or wait for one to go idle. |

A project can override `agent`, `provider`, `model` and `thinking`. Edit its entry in
`projects.json` in the data directory (the daemon follows the file):

```json
{ "id": "alpha", "path": "/home/you/alpha", "name": "alpha", "addedAt": "...", "controller": { "model": "claude-opus-4-5" } }
```

**Environment.** The agent process gets exactly `PATH`, `HOME` and
`PI_CODING_AGENT_DIR` (when the daemon has it set) plus the variables named in
`envPassthrough` that exist in the daemon's environment. Nothing else is passed,
and the daemon never logs a value. Pi finds credentials it stored itself
(`pi auth`) through `HOME` and `PI_CODING_AGENT_DIR`. To give it a provider key
from the environment, name the variable and start the daemon from a shell that
has it:

```sh
export ANTHROPIC_API_KEY=...   # not stored in the config file
tiny-sdd-ui start
```

### Claude as the agent

Each of the roles that run an agent (the controller, which also writes briefs, designs and plans and runs the interview;
`reviewer`; `documentReviewer`) has a field `agent`: `"pi"` (the default, so an existing config keeps working) or `"claude"`.
It is set globally and can be overridden per project, on the Settings page (a choice **Pi** or **Claude** at the top of each
role) or in the config:

```json
{
  "controller": { "agent": "claude", "model": "opus", "envPassthrough": [] },
  "documentReviewer": { "provider": "anthropic", "model": "claude-opus-4-5" }
}
```

A mixed setup works: here Claude writes and a Pi model reviews. With `claude`, `provider` is not used (the page hides it) and
`model` is a Claude model id or alias (`opus`, `sonnet`, `claude-opus-4-5`); `thinking` is mapped to the SDK (`off` turns it
off, `minimal` is `low`, the rest are the effort levels). The rule that writer and reviewer must differ compares agent,
provider and model, so `claude`/`opus` on both sides is refused with `FEATURE_SAME_MODEL`, and the same model name on Pi and
on Claude is two different setups. It runs the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`, pinned in
`package.json`) on the host, one session per conversation; the SDK session id is kept next to the session file as
`<session file>.claude.json`, so a later start resumes the same conversation.

**Sign-in.** The daemon stores no credential and shows none. The agent uses the Claude Code login of the account that runs the
daemon (run `claude` on that machine and sign in with `/login`; the login is found through `HOME`), or an API key: put
`ANTHROPIC_API_KEY` in the daemon's environment and name it in `envPassthrough` of the role (the page's **Advanced**), because
only named variables reach the agent. A failed sign-in shows as an error in the conversation or the review that says so.
**Terms:** a subscription sign-in is for the operator's own use on their own machine. A hosted, multi-user setup must use API
keys.

**Limits, the same as with Pi.** Only the tools of the role: Pi's `read`, `bash`, `edit`, `write`, `grep`, `find`, `ls` map to
`Read`, `Bash`, `Edit`, `Write`, `Grep` and `Glob` (`ls` is `Glob` too; Claude Code has no separate listing tool). The SDK is
given the tool list as its base set, as `allowedTools`, and every other built-in tool (`Agent`, `WebFetch`, `WebSearch`,
`NotebookEdit` and the rest) as `disallowedTools`; the permission mode is `dontAsk`, so a call that would need a permission is
denied instead of waiting for a prompt that nobody can answer. A
reviewer (`read,grep,find,ls`) can neither write nor run a command. The working directory is the project; the role's prompt file
is appended to the system prompt; the controller gets the `tinysdd` skill (offered through a small temporary plugin that links
to the skill folder); the MCP servers named in `controller.mcpServers` are read from Pi's `mcp.json` and handed to the SDK
(command or URL servers; a disabled or missing one is skipped with a note in the conversation). Their `env` and `headers`
values go to the SDK only, never to a log, an event or a page. The user's and the project's Claude settings, `CLAUDE.md` and hooks
are not loaded (`settingSources: []`, `strictMcpConfig`).

**Differences from Pi.** A message sent while a turn runs (a steer) is held by the daemon's harness and sent as the next turn
when the running one ends, not injected into it. The conversation shows tool names the Pi way (`bash`, `read`, ...). The usage
of each turn (tokens, cost) is read from the SDK's result message (`lastUsage()`, and `turnUsage()` for every harness); the
product steps record it (see "The use of the product steps"). There is no sign-in check on the Settings page yet: a sign-in problem shows on the first message.

### What is stored

Per project the daemon keeps `conversations/<project id>/index.json` (id, title,
session file, created and last activity; written atomically, mode 0600) and the
Pi session files in `conversations/<project id>/sessions/` under its data
directory. The session file is the conversation: after a restart the page lists
the conversations from the index and loads the history from Pi when you open one.
Deleting a conversation stops its process and removes its index entry and its
session file. Several tabs can open the same conversation; they share one process
and one event stream, and a tab that joins late sees the running turn.

### Not verified

Everything above was verified against a fake Pi that speaks the RPC protocol
(`src/conversations/fake-pi.ts`), in unit tests and in the browser test. It was
not run against a live Pi, a live provider or a real `tinysdd` skill. What the
real Pi does that the fake cannot show, for example how it behaves at its context
limit, how long an orderly shutdown takes with a tool running, and whether
`--no-skills --skill` keeps out every other skill, needs a live run.

## Changes (diff view)

Every run, task and feature has a **Changes** page. Entry points: "Changes"
next to "Events" in the run view, "Changes of the whole task" in the task
panel, the button **Changes so far +N −M** on step 5 of a feature page (the
feature diff, only that feature's tasks), and the **Changes** view of the project. The pages are
`/p/:id/r/:run/changes`, `/p/:id/t/:task/changes` and `/p/:id/f/:feature/changes`;
the scope (`#scope=run|task`) and the file (`#file=path`, `&task=` for a
feature) are in the fragment, so a link to a file can be shared.

What each one shows, and where it comes from. The CLI has no command that
returns a patch or a list of changed files, so the daemon reads the retained
files of the run directly, under the same containment rules as task files
(real folder under the project's `.tinysdd/runs/`, no `..`, no symlink out,
read only). No `git` is run.

- **Run:** the run's `patch.diff`, parsed by the daemon's own linear-time
  parser. For a revision (`--base-run`) the patch is the change against the
  candidate of the run it builds on, and the page says which run that is. A
  run whose patch was dropped (over 32 MiB) falls back to the snapshots.
- **Task, whole task:** the first run's `workspace-before` against the last
  run's `workspace-after`, computed from the retained workspaces and checked
  against `before-snapshot.json` / `after-snapshot.json` (sha256). The chain
  is found by following `baseRun` in `result.json`. If a workspace of the
  chain is gone the page says so instead of guessing. For a revision run the
  switch "This run / Whole task" chooses between the two.
- **Feature:** the union over the feature's tasks that have an applied or
  accepted run, grouped by task. Tasks without such a run are named as
  skipped; paths changed by more than one task are named.

Each file shows added/removed counts, its status, a mark in words when it is
outside the task's allowed files (from the run's `packet.json`; with no packet
the page says the paths were not checked), and its hunks. Unified is the
default, side by side is a toggle on screens of 1100 px and wider. Unchanged
stretches are collapsed and can be shown (the daemon returns up to 100 lines at
a time from the retained file). Keys: `]` / `[` next and previous file, `n` / `p`
next and previous hunk.

Limits (in `src/diff/limits.ts`): 300 files, 4000 changed lines and 256 KiB
per file, 20000 lines per page. A file over a limit is named with its counts
and marked "too large to show"; files over the page budget are named the same
way; further files are counted as "not listed". Binary files are named only.

**Review findings in the diff.** `setDiffAnnotations(notes)` in
`web/src/diff/controller.ts` takes `{file, line, label, text}[]`; `file` and
`line` may be null. When the changes of a run or task are open and the task's
review loop has a finished round for that run, the page feeds it that round's
findings, labelled with their class (P0 to P4). A finding sits under the new-side
line it names; one whose line is not shown is listed at the top of its file with
its line number; one without a line is at the top of its file; one without a
file, or for a file this diff does not touch, is in a list above the files. The
"Review findings (N)" button in the toolbar hides and shows them (only offered
when there are some). All of it is text. A run without a review round shows
nothing, and feature pages show none.

Not verified: the page was tried in Chromium only; a `patch.diff` from a git
other than the one the CLI used (the parser follows git's unified format and
is tested against real `git diff --no-index` output); snapshot-derived diffs
show a rename as delete plus add, have no counts for files over 256 KiB, and
cannot know the length of the last unchanged stretch until it is read; no
intraline highlighting; a carriage return at the end of a CRLF line is not
shown; the whole-task diff needs the retained workspaces of every run in the
chain.
## The adversarial review loop

A stronger model reviews what the small worker model produced, and its findings
go back to the worker as a revision, until the review is clean, the round limit
is reached or something fails. It is **off by default** and opt-in per project.
The loop always ends at you.

> **Do not run it next to an outer agent that does the same job.** If an agent in
> a terminal also applies and reviews the same tasks, the two fight: both react to
> the same finished runs, both record verdicts, and the loop lets go of a task as
> soon as a review or an apply appears that it did not make. Switch the loop on
> only for projects where you do the apply and accept steps yourself (or through
> this page).

### What happens

1. A worker run of a task completes (outcome `completed`) in a project where the
   loop is enabled. Only runs that started after the loop was armed (when the daemon
   started, or the loop was switched on) are picked up.
2. The reviewer, a separate Pi process, reads the task and the run and answers
   with a report and a result block. It is read-only: `--tools read,grep,find,ls`,
   started in the project folder with `--no-extensions --no-mcp
   --no-prompt-templates --no-skills`, with the system prompt in
   `src/review/reviewer-prompt.md`. It reviews the **unapplied candidate**: the
   files of the run are in `.tinysdd/runs/<run>/workspace-after/`, and it gets the
   brief, the context and checks files the packet names, the retained `patch.diff`
   and the worker-observed check results (feedback, not proof).
3. The daemon parses the result block strictly. Anything malformed, missing,
   truncated or hostile (wrong version, unknown class, text with control
   characters, too long) is a **failed review**, never a clean one.
4. The daemon writes `docs/reviews/<task>/round-<n>.md` in the project.
5. If any finding is at or above the threshold, the daemon records a `revision`
   verdict with that report as evidence and starts the next run with
   `worker start --base-run <reviewed run>`; the CLI hands the evidence to the
   worker as feedback. Back to step 2 with the new run.
6. Endings:
   - **Clean** (nothing at or above the threshold): a "Your turn" item "Review
     finished clean after N rounds: accept?". You apply the run and record the
     verdict yourself.
   - **Round limit**: the loop stops with the open findings of the last round.
   - **Anything fails** (reviewer, report, CLI, run, a restart that cannot tell what
     happened): it stops with the reason. Nothing is retried blindly.

You can stop a running loop from the task panel (**Stop review loop**; the
reviewer process is stopped too). **Any action of yours on the task takes it
out of the loop**: an apply, a review, a close, or a worker you start yourself,
also on the command line. The loop notices and lets go with a reason. A loop does
one step at a time per project.

**Review this run** asks for one review of the newest finished run by hand. It
needs the reviewer settings but not `review.enabled`. It writes the report and
records nothing in TinySDD, and it never starts a revision.

### Classes

| Class | Meaning |
| --- | --- |
| P0 | Wrong or unsafe; must not ship. |
| P1 | A serious defect: a requirement is missing or wrong, or a realistic input fails. |
| P2 | A real problem that must be fixed before acceptance. |
| P3 | Minor: naming, structure, readability. |
| P4 | A nit. |

Findings at or above `review.threshold` (default `P2`: P0, P1 and P2) go back to
the worker; P3 and P4 are listed in the report and do not start a revision. The
page shows class pills with semantic colours (P0 and P1 red, P2 strong neutral,
P3 and P4 muted). Amber is used only where you must act.

### Settings

```json
{
  "reviewer": { "provider": "anthropic", "model": "claude-opus-4-5", "thinking": "high", "envPassthrough": ["ANTHROPIC_API_KEY"] },
  "review": { "enabled": true, "threshold": "P2", "maxRounds": 3, "autoAccept": false, "operator": "ivo" }
}
```

| Key | Default | Meaning |
| --- | --- | --- |
| `reviewer.agent` | `"pi"` | `pi` or `claude`, as for `controller` (see [Claude as the agent](#claude-as-the-agent)). With `claude` the reviewer needs `model` only. |
| `reviewer.provider`, `reviewer.model` | none | Pi's `--provider` and `--model`. There is **no default model**: without both, a review is refused with `REVIEWER_NOT_CONFIGURED`, naming the missing key. Independent of `controller`. |
| `reviewer.thinking`, `reviewer.piBin`, `reviewer.envPassthrough` | as for `controller` | Same meaning as there. The reviewer process gets only `PATH`, `HOME`, `PI_CODING_AGENT_DIR` and the variables named. |
| `reviewer.timeoutMinutes` | 30 | One review that takes longer is stopped and fails (1 to 240). Not in the original request; a hanging reviewer must not hold the loop for ever. |
| `review.enabled` | `false` | The loop runs for this project. |
| `review.threshold` | `"P2"` | `P0`, `P1`, `P2`, `P3` or `P4`. |
| `review.maxRounds` | 3 | 1 to 10 reviews per run chain. |
| `review.autoAccept` | `false` | See below. |
| `review.operator` | none | Who the loop acts for. Recorded as `--by` in the form `tiny-sdd-ui review loop, delegated by <operator>`. **Without it the loop does not start** (`REVIEW_OPERATOR_MISSING`), and the task panel says which key to set. |

`reviewer` and `review` apply to the next review without a restart when saved through [`PUT /api/settings`](#settings-routes). A project can override `reviewer.agent`, `reviewer.provider`, `reviewer.model`, `reviewer.thinking`
and every `review` key in its entry of `projects.json` (or through `PUT /api/projects/:id/settings`); the override wins over the
daemon config for that project only:

```json
{ "id": "alpha", "path": "/home/you/alpha", "name": "alpha", "addedAt": "...", "review": { "enabled": true, "operator": "ivo" }, "reviewer": { "model": "claude-sonnet-4-5" } }
```

### What the daemon writes in the project

Only `docs/reviews/<task id>/round-<n>.md`, one file per round, written atomically
(a temp file in the same folder, then a rename), folders created as needed. A
report is never replaced once the CLI recorded it as evidence (the CLI refuses a
revision whose evidence changed: `STALE_REVIEW_EVIDENCE`). The write refuses a path
that would leave the project (a symlinked folder or file under `docs/reviews`, a task id that
is not a plain folder name). The loop calls only these CLI commands: `worker start
--base-run`, `task verify` (for every clean run), `task review` (revision, and accepted only
under auto-accept) and `task apply` (only under auto-accept). Its own state (rounds, findings, the
reviewer sessions) is in `reviews/<project id>/` in the data directory, so a restart
resumes it.

### Delegated label

Everything the loop records carries `--by "tiny-sdd-ui review loop, delegated by
<operator>"`, so the audit trail tells a loop decision from yours. The loop
recognises its own records by this label.

### Auto-accept: when it applies and when it never does

After a clean review the loop always runs `task verify --id --run` for the run it
reviewed, whether or not `autoAccept` is on. The CLI runs the task's approved checks
on the run's retained candidate in its own sandbox, independently of the worker, and
records the result as CLI-produced acceptance evidence bound to the candidate and
the approved checks. The "accept?" item and the Review panel show the result
(passed, failed, or could not run, with the reason); the run table shows each
check with its bounded output and whether the result is still current.

`review.autoAccept: true` lets the loop go on from there: only when every check
passed **and** the CLI reports the verification as current, it runs `task apply`
and then records `accepted` with the last round's report as evidence and the
delegated label. Anything else stops at you with the reason and nothing applied or
accepted: a failed or timed-out check, a verification that cannot run (no check
runner on the host, no checks, stale approval), a verification that went stale
before the apply (the loop re-reads it before `task apply` and before `accepted`),
a failed, stopped or manual review, and the round limit. After a restart the loop
adopts a current verification recorded since the step began and never repeats
`task verify`, `task apply` or `task review` blindly.

### Verified against the CLI

Tried in a scratch project with the real CLI:

- `task review --verdict revision` is accepted **without** an apply first; the task
  stays `ready` and its approval stays current. The next `worker start --base-run`
  gets the evidence file as feedback. The loop therefore does not apply during the loop.
- `task review --verdict accepted` is also accepted without an apply and then binds
  the files as they are, unchanged: any accept path must apply first.
- Changing a report after it was recorded makes the next revision fail with
  `STALE_REVIEW_EVIDENCE`.

### API errors

| Code | Status | Meaning |
| --- | --- | --- |
| `REVIEWER_NOT_CONFIGURED` | 409 | `reviewer.provider` or `reviewer.model` is not set; the message names the key. |
| `REVIEW_OPERATOR_MISSING` | 409 | `review.operator` is not set. |
| `REVIEW_DISABLED` | 409 | The loop is off for the project. |
| `REVIEW_NOT_FOUND` | 404 | The task has no running loop to stop. |
| `REVIEW_BUSY` | 409 | The task is already in a loop. |
| `REVIEW_NOT_POSSIBLE` | 409 | The run is not a finished run of this task. |
| `REVIEW_OUTPUT_INVALID`, `REVIEW_RUN_FAILED`, `REVIEW_REPORT_PATH`, `REVIEW_IO` | | Shown as the reason a loop failed: the reviewer's block was unusable, the reviewer failed or timed out, the report path was refused, a file could not be written. |

### Not verified

Everything above was verified against the fake Pi (`src/conversations/fake-pi.ts`,
with reviewer scripts: findings in round 1 and clean in round 2, malformed, truncated,
hang) and the stub `tinysdd`, in unit tests and in the browser test. Not verified:

- a real strong model: how well it follows the prompt and the result format, how long
  a review takes, whether `--tools read,grep,find,ls` and `--no-skills` hold in a live Pi;
- the whole loop against the real `tinysdd` CLI (the commands were tried by hand in
  a scratch project; the loop itself never drove them);
- a restart in the middle of `task review` or `worker start`: the loop reconciles
  from the project state, tested with fakes only;
- auto-accept and `task verify` against a real CLI with a real bubblewrap runner (the browser test drives a fake CLI that plays `task verify`, `task apply` and `task review`; the CLI side is tested in the root suite);
- loops across several projects at once under real load, and a project with a
  very large diff (the brief given to the reviewer is cut at 64 KiB and the patch at 256 KiB; the bounds were
  not tuned on real runs).

## The document loop (brief, design, slices)

A feature starts as a change (`changes/<id>/`, the `tinysdd change` commands of #256) and reaches registered tasks through three documents: the
**brief**, the **design** (can be skipped) and the **slices**. For each document a **writer** model writes the files, a **different reviewer**
model reviews them, the findings go back to the writer for another round, and the loop ends at you: you read the document, comment on passages,
decide about findings below the threshold, approve the digest you saw, skip the design, and register the tasks. It generalises the
[adversarial review loop](#the-adversarial-review-loop): the same pump per project (`src/review/project-pump.ts`), the same Pi run with a
transcript (`ReviewRun`), the same finding format (P0 to P4, the final `tinysddReview` json block), threshold logic, report writing and atomic
store. What differs is the subject (a document, not a task run) and that there is a writer. The wire types are in
`src/api/feature-contract.d.ts`; the page for it is described under [The Features board and the feature page](#the-features-board-and-the-feature-page).

The loop needs a `tinysdd` that lists `new`, `list`, `status`, `approve`, `skip` and `register` under `tinysdd change --help` (#256). The
daemon runs `change --help` once and keeps the answer (a CLI that was found too old is asked again after 30 seconds, so an upgrade needs no
restart). With an older CLI every route below answers `409 TINYSDD_CHANGE_UNSUPPORTED`, and the message names the missing subcommands, the
binary and its version, and the upgrade to make (`tinysddBin` in the config or `TINYSDD_BIN`). The daemon never calls an unlisted command and
never reads `.tinysdd` itself: every stage change, approval, skip and registration is one CLI call, and the CLI's own refusal comes back as
`422 TINYSDD_ERROR` with its code in `error.cli` (for example `CHANGE_DIGEST_MISMATCH`, `CHANGE_DOC_NOT_APPROVED`).

### A full check and a confirming check

The first check of a document reads everything afresh. A check that follows a writer turn after an earlier finished check only **confirms**:
is each earlier finding fixed, and did the fix break something. The reviewer marks every finding of such a check with `about`: `earlier` (still
there), `fix` (brought in by the changes since) or `new` (anything else it came across). A `new` finding keeps its class, is listed with the
small remarks and goes to the writer when a round runs, but it never asks for a round. A finding without `about` counts as before. So a run
ends when its findings are dealt with; a fresh read that keeps finding one more point no longer keeps it going. The price: a real defect the
first check missed does not hold the approval back; it shows as a remark. A check with no writer turn before it (`"reviewOnly": true`, the
button "Check the whole text again") reads everything afresh. The reviewer also hears what the plan checker refused in earlier rounds, so it
does not ask for a change the plan cannot hold.

### Settings

| Key | Default | Meaning |
| --- | --- | --- |
| `controller.*` | as for conversations | The **writer** is the controller model (`provider`, `model`, `thinking`, `piBin`, `skillPath`, `envPassthrough`, `mcpServers`). It needs the `tinysdd` skill, like a conversation. |
| `documentReviewer.agent` | `"pi"` | `pi` or `claude`, as for `reviewer`. |
| `documentReviewer.provider`, `documentReviewer.model` | none | The **reviewer for specs and plans**. There is **no fallback** to `reviewer`: without both, a run is refused with `DOCUMENT_REVIEWER_NOT_CONFIGURED`, naming the key. |
| `documentReviewer.thinking`, `.piBin`, `.envPassthrough`, `.timeoutMinutes` | as for `reviewer` | Same meaning as there (`timeoutMinutes` 1 to 240, default 30). The process gets only `PATH`, `HOME`, `PI_CODING_AGENT_DIR` and the variables named; without `documentReviewer.envPassthrough` it gets the variables of `controller.envPassthrough`. |
| `review.maxQuestions` | 8 | The most questions an interview asks (1 to 30), global and per project, applied live: the next answer reads the new value. At the maximum the interview ends by itself and says so. See [The interview](#the-interview). |
| `review.threshold`, `review.maxRounds` | `P2`, 3 | **Reused** from the review loop: findings of class P0 to the threshold go back to the writer; a run takes at most `maxRounds` rounds. `review.enabled`, `review.operator` and `review.autoAccept` have no effect here (the document loop never records a verdict as anyone; you approve). |
| writer time limit | 30 minutes | A constant (`WRITER_TIMEOUT_MINUTES` in `src/features/settings.ts`), not a setting. One writer turn that takes longer is stopped and the round fails. |

`documentReviewer` is saved and applied live like `reviewer` (`PUT /api/settings`, `PUT /api/projects/:id/settings`, the group **Reviewer for
specs and plans** of the settings view); a saved value applies to the next run. A project can override `documentReviewer.agent`, `.provider`, `.model` and
`.thinking`. **The same model for both is refused** (`FEATURE_SAME_MODEL`): agent, `provider` and `model` of the controller and of `documentReviewer` must differ,
whatever the thinking level, and the refusal is shown in `settings.problem` of the list and the feature page before anything starts.

### Decisions

1. **Which tinysdd, old CLI.** The daemon uses the binary it was started with (`tinysddBin`, `TINYSDD_BIN`, or `PATH`), the same one the
   other routes use, and runs `tinysdd change --help` against the project. It parses the subcommand names from the help text. An older CLI lists only
   `validate` and `export`; that is `TINYSDD_CHANGE_UNSUPPORTED` (409) from every feature route, and the snapshot part `documentLoop.support`
   carries `missing` and the binary. No command that is not listed is called.
2. **Writer confinement.** The writer gets the tools `read,grep,find,ls,write,edit` (no shell, so it cannot approve, register or accept) and a
   message that allows `changes/<id>/` only. The check is the daemon's: before a writer turn it fingerprints (a SHA-256 per file) what `git ls-files
   --modified --deleted --others --exclude-standard` lists outside `changes/<id>/` and `docs/reviews/features/`, and after the turn it compares. Any
   difference stops the stage with `FEATURE_OUTSIDE_WRITE` and the list of paths (`reason.paths`); nothing is reverted, the reviewer does not run,
   nothing is approved, and the operator decides. A project that is not a git repository cannot be checked, so no writer is started
   (`FEATURE_GUARD_UNAVAILABLE`). Limits: files ignored by `.gitignore` are not seen, and a change you make yourself during a turn is listed too.
   One exception, for the plan of parts only: the feature tests. The validator refuses a plan whose `featureTests` do not exist, so the writer of
   the slices writes them, in the project's test folder. A path outside `changes/<id>/` is accepted only when `change.json` names it under
   `featureTests`, git does not track it, and it is new in this turn or was written by an earlier turn of this document. A committed file, or an
   uncommitted file of yours, still stops the stage even when the plan names it.
3. **Operator feedback is a proposal.** You select text in a file of the document and comment (`file`, `quote`, `text`). A writer process with the read-only
   tools `read,grep,find,ls` answers with an explanation and optionally one replacement (`file`, `old`, `new`) in a final `tinysddProposal` json block;
   it edits nothing. The daemon checks that `old` occurs **exactly once** in a file of that document (`FEATURE_QUOTE_NOT_FOUND`,
   `FEATURE_QUOTE_AMBIGUOUS`, `FEATURE_FILE_INVALID`) and shows it as old and new text with the **digest** of the document the writer saw. *Take it*
   is accepted only while the document still has that digest (`FEATURE_PROPOSAL_STALE` otherwise), only while no run works on it (`FEATURE_BUSY`), and **at
   most once**: the thread's proposal is marked taken before the file is written, so a second request is `FEATURE_PROPOSAL_MISSING`; a failed write
   puts it back. The daemon writes the file atomically inside `changes/<id>/`, never through a link that leaves it. A slice plan spans several files, so a
   comment names a file path and a quote. A reply asks the writer again; *resolve* ends a thread without a change.
4. **A skipped design.** `change skip` records the skip; the CLI still needs `design.md` and a parseable `feature-checks.json`. The **daemon** writes
   a stub of each (a placeholder check with the id `design-skipped-placeholder`) into `changes/<id>/`, **right after the skip** and again before a
   slices writer turn, but only when the file is missing and never replacing one. The slices writer is told about the stub; real feature tests must be a
   literal operand of a feature check, so a plan with a feature test replaces the placeholder checks (the validator says so).
5. **Stop, and a stage at the round limit.** *Stop* ends the run at once (the process is aborted, `stopped`) and a stopped run starts again with
   *start*. At `review.maxRounds` completed rounds with findings at or above the threshold left, the loop ends `limit` and **waits for you with
   the findings visible**: send a finding, ask for another round (the limit then rises to what is used plus one), or approve the document as it is. A
   failed or stopped round costs no round. A clean or limit document is never started again by *start*; use *another round*.
6. **What is stored and where.** See below. A restart in the middle of a round resumes it.

### What is stored, and what the daemon writes

Its own state is in `features/<project id>/state/<hash>.json` in the data directory (one file per feature, atomic writes; a file that cannot be read
is reported and left in place), and the Pi sessions in `features/<project id>/sessions/`. A feature file holds the loop of each document (rounds, each with
the writer turn, the validator's answer, the review and the findings, your decisions), the comment threads with every message and proposal, and the
document versions (the digests the daemon saw, numbered from 1). A **restart in the middle of a round** reads these files and resumes where the round
was: a writer turn or a review that has no answer is started again, **at most twice per turn** (then the loop fails with `REVIEW_RUN_FAILED` and
waits for you); the guard's baseline is stored with the turn, so what the first attempt wrote outside the folder is still found. A comment that was being
answered is asked again.

In the project the daemon writes only: `docs/reviews/features/<id>/<doc>-round-<n>.md` (the round reports), a taken proposal in a file of `changes/<id>/`, and the two stub
files of a skipped design. Everything else, including the writer's own files, goes through the writer's process, confined as above. It never writes
`.tinysdd/`.

### Routes

All need a session; every `POST` also needs the Host and Origin checks. Answers are `{ "ok": true, "data": ... }` or `{ "ok": false, "error": { "code", "message", "cli"? } }`.
A body takes only the fields shown (another field is `400 INVALID_BODY`). `:feature` is the change id (lowercase letters, digits, `-` and `_`,
at most 100: `400 FEATURE_INVALID_ID`), `:doc` is `brief`, `design` or `slices` (`404 FEATURE_DOC_UNKNOWN`), an unknown project is `404 PROJECT_NOT_FOUND`, an unknown
change `404 FEATURE_NOT_FOUND`. Types named here are in `src/api/feature-contract.d.ts`.

| Route | Body | Answer | Purpose |
| --- | --- | --- | --- |
| `GET /api/projects/:id/features` | | `FeaturesData`: `support`, `settings`, `features[]` (`FeatureSummary`: id, title, stage, `documents` with state and loop state, `waits` (who: operator, writer, reviewer or nobody; the step and one line), `models`, `rounds` (used and max), `findings` (above, below, below and undecided), `openQuestions`) | The Features list; one `change list` per call. |
| `POST /api/projects/:id/features` | `{ "id", "title" }` | `FeatureCreated` | `change new`. |
| `GET /api/projects/:id/features/:feature` | | `FeatureDetail`: the summary, each document's state, digest, version, files and loop, registration, acceptance | One feature. |
| `GET /api/projects/:id/features/:feature/documents/:doc` | | `DocumentView`: state, **digest**, version, approval, skip, `approvable`, `files` (path, size, sha256 and the **source text**, cut at 256 KiB, per file), `loop` (rounds with writer and review turns, findings, `live`), `below` (findings below the threshold with your decision), `threads` (with proposals as `old`/`new`), `versions`, `changedSinceReview`, `actions`, `settings`, `registration`, `openDecisions` | The Document view. `actions` says per button whether it is allowed and the code and message if not. |
| `POST .../documents/:doc/start` | `{ "instruction"?, "reviewOnly"?, "reopen"? }` | `{ "loop": DocumentLoopView }` | First run of writer and reviewer, or a fresh run after a failed or stopped one. `instruction` is what you ask for (the idea of a brief). `reviewOnly` skips the writer's first turn. `reopen` allows writing on an approved or skipped document (the approval becomes stale). |
| `POST .../documents/:doc/rounds` | `{ "note"?, "reviewOnly"?, "reopen"? }` | `{ "loop" }` | Another round. Needs open findings at or above the threshold, a finding you sent, a `note`, or `reviewOnly`. |
| `POST .../documents/:doc/stop` | `{}` | `{ "stopped": true }` | Stops the run that works. |
| `POST .../documents/:doc/approve` | `{ "by", "digest" }` | `FeatureActionData` | `change approve` for the digest you were shown; the CLI refuses a digest that no longer matches. Refused with `FEATURE_BUSY` while a run works on the document. |
| `POST /api/projects/:id/features/:feature/skip-design` | `{ "by", "reason" }` | `FeatureActionData` | `change skip` (design only), then the two stub files. |
| `POST /api/projects/:id/features/:feature/register` | `{}` | `FeatureActionData` with `registered`, `alreadyRegistered`, `warnings` | `change register`; it approves no task. |
| `POST .../documents/:doc/findings/:findingId` | `{ "decision": "send" \| "leave", "reopen"? }` | `{ "loop" }` | For one finding below the threshold in the newest reviewed round. *Send* queues it for the writer; when no run works, it starts another round at once. *Leave* records it. A finding at or above the threshold goes to the writer anyway; a sent finding cannot be left. A finding below the threshold that was not left also goes to the writer in the next round that runs, but never starts one by itself. At the round limit the page asks for one more round, which fixes what the last check left open. |
| `POST .../documents/:doc/threads` | `{ "file", "quote", "text" }` | `ThreadView` | A comment on a selection; the writer is asked in the background. |
| `POST .../threads/:thread/replies` | `{ "text" }` | `ThreadView` | Answers the writer; it is asked again. |
| `POST .../threads/:thread/proposals/:proposal/take` | `{}` | `ThreadView` | Applies the proposal, once. |
| `POST .../threads/:thread/proposals/:proposal/reject` | `{}` | `ThreadView` | Rejects it; no file changes. |
| `POST .../threads/:thread/resolve` | `{}` | `ThreadView` | Ends the thread. |
| `GET .../documents/:doc/rounds/:n/stream` | | Server-sent events | The live writer or reviewer of round `n`: `conversation` frames, `resync`, `closed` (like the review loop's round stream). |

`GET /api/projects/:id` also carries `documentLoop` (`FeatureSnapshotData`: `support`, what `waiting` for you, a small `features` index (id, title,
stage, accepted, `waits`) and the `interviews` in progress, all from the daemon's store and its last read of `change list`, no CLI call; the Inbox,
the navigation counts and the breadcrumb use it, so only the Features board and a feature page ask for the feature list). `GET .../features/:id`
(`FeatureDetail`) also carries `decisions` (who approved or skipped each document, and when) and the `interview` that made the feature, and the project's event stream names `features` among the changed parts whenever a loop, a thread or a round
changed.

### API errors

| Code | Status | Meaning |
| --- | --- | --- |
| `TINYSDD_CHANGE_UNSUPPORTED` | 409 | The CLI has no `change` commands (or not all six). |
| `DOCUMENT_REVIEWER_NOT_CONFIGURED`, `CONTROLLER_NOT_CONFIGURED`, `CONTROLLER_SKILL_MISSING` | 409 | The named setting is missing. |
| `FEATURE_SAME_MODEL` | 409 | Writer and reviewer are the same `provider/model`. |
| `TINYSDD_ERROR` | 422 | The CLI refused; its code and message are in `error.cli`. |
| `FEATURE_NOT_FOUND`, `FEATURE_DOC_UNKNOWN`, `FEATURE_THREAD_NOT_FOUND`, `FEATURE_FINDING_NOT_FOUND` | 404 | No such change, document, thread, or finding in the newest reviewed round. |
| `FEATURE_INVALID_ID`, `FEATURE_FILE_INVALID` | 400 | Not a change id; not a file of the document. |
| `FEATURE_BUSY` | 409 | A run works on the document (start, approve, take, skip, register are refused). |
| `FEATURE_WAITING` | 409 | The document is `clean` or `limit`: use *another round*, send a finding, or approve. |
| `FEATURE_NO_LOOP`, `FEATURE_NOT_RUNNING` | 409 | There is no run to continue; nothing works to stop. |
| `FEATURE_DOC_LOCKED` | 409 | The document is approved or skipped; `reopen: true` writes on it on purpose. |
| `FEATURE_NOT_POSSIBLE` | 409 | The precondition is not met (the brief is not approved, nothing to send, no file to comment on, empty text, ...); the message says which. |
| `FEATURE_PROPOSAL_MISSING`, `FEATURE_PROPOSAL_STALE` | 409 | The proposal is not the thread's open one (taken already, rejected, replaced); the document changed after the writer saw it. |
| `FEATURE_QUOTE_NOT_FOUND`, `FEATURE_QUOTE_AMBIGUOUS` | 409 | The quoted text does not occur, or occurs more than once, in the file. Shown on the thread (`failure`) when the writer answers, and as the answer to *take*. |
| `FEATURE_PROPOSAL_INVALID` | 409 | The writer's answer had no usable block (shown as the thread's `failure`). |
| `FEATURE_OUTSIDE_WRITE`, `FEATURE_GUARD_UNAVAILABLE` | | Shown as `reason` of a failed loop (and `reason.paths`): the writer wrote outside `changes/<id>/`; the project is not a git repository. |
| `REVIEW_RUN_FAILED`, `REVIEW_OUTPUT_INVALID`, `ROUND_LIMIT`, `OPERATOR_STOPPED` | | Shown as `reason` or `failure`: the process failed, timed out or was started twice without an answer; the reviewer's block was unusable; the round limit; you stopped it. |
| `FEATURE_IO` | 500 | A file of the store or of the change could not be read or written. |

### Web search for the writer

By default the writer and the interviewer read only the project folder. To let
them look things up, give them MCP servers. Everything is done on the global
Settings page, in the group **What the writer may look up** (nothing to type in a shell):

- **Add a server.** "Web search with SearXNG" asks only for the address of your
  [SearXNG](https://docs.searxng.org/). It creates the server `searxng`
  (`npx -y mcp-searxng@2.11.0`, variable `SEARXNG_URL`, description "Web search and
  page reading") and switches it on for the writer. "A command" takes a name, a
  command line, variables as `NAME=value` lines and a description. "A URL" takes a
  name, a URL, headers as `NAME=value` lines and a description. A server added here
  always gets `"exposure": "direct"`.
- **One row per server**: its name, what it runs (the command, or the URL without
  credentials or query), the names of its variables and headers (never their
  values), a switch "The writer may use it", **Check** and **Remove**. Remove asks
  for confirmation inside the page and also takes the server off the writer's list.
- **Check** runs `pi mcp list --json` with the environment of the controller's Pi
  processes (see Environment above) and a 90 second limit, and shows per server
  whether it connects, its tool names, or Pi's error text (values of `env` and
  `headers` are blanked out of it). It checks every enabled server of Pi's config,
  including project ones in Pi's own `.pi/mcp.json` only if Pi trusts them.
- A server whose exposure is not `direct` is listed with that fact and a button
  "Switch to direct". Pi's default (`codemode`) reaches the tools only through Pi's
  `codemode` tool, which the daemon does not allow.
- A name in the writer's list with no server in `mcp.json` is listed as missing;
  Remove drops it.

The daemon reads and writes Pi's `mcp.json` itself: `$PI_CODING_AGENT_DIR/mcp.json`,
else `~/.config/pi/agent/mcp.json` (the folder it also reads `models.json` from; the
check passes this folder to Pi as `PI_CODING_AGENT_DIR`). Other servers, unknown
fields and other top-level keys stay as they are; the file is written atomically
(temp file and rename), mode 0600, and created when missing. A file that is not
valid JSON is never changed (comments are not supported there); fix it by hand.
`pi mcp add` still works and the page then shows the server.

The switch edits `controller.mcpServers` in the daemon config through the settings
service, so it is saved and applies live (the next run uses it, a running process
keeps its own):

```json
{ "controller": { "provider": "…", "model": "…", "mcpServers": ["searxng"] } }
```

- A server gets the environment of its Pi process: `PATH`, `HOME`,
  `PI_CODING_AGENT_DIR` and the names in `controller.envPassthrough`. Put a URL
  in the variable; pass a key by naming its variable in `envPassthrough` (a header
  value can say `Bearer ${TOKEN}`).
- Only the tools of the named servers are allowed (`mcp__<server>__*` in Pi's
  `--tools`). With an empty list Pi starts with `--no-mcp`.
- The controlling agent, the document writer, the interviewer and the writer's
  answers in a comment thread get these tools. The reviewer and the reviewer
  for specs and plans never do: they judge the text as it is.
- The writer is told to use the tools for facts about the outside world and to
  put the source URL next to each such fact, so you and the reviewer can check
  it.

Routes (session and same-origin like the other mutating routes): `GET /api/mcp`,
`POST /api/mcp/servers`, `POST /api/mcp/servers/:name/{remove,direct,allow}` and
`POST /api/mcp/check`. They never return a value of `env` or `headers`.

### The Features board and the feature page

The page is organised around features. A feature is a `changes/<id>` of TinySDD; its six steps are 1 The idea, 2 What it does (the brief),
3 How it is built (the design), 4 The parts (the slices), 5 Building and 6 Done. Steps 1 to 4 are the **PRODUCT** phase (cyan), 5 and 6 the
**BUILD** phase (green). Amber is only for what waits for you.

**Features** (`/p/:id`, also `/p/:id/features`) is the board: a PRODUCT block with the lanes 1 to 4 and a BUILD block with the lanes 5 and 6. A
feature is a card in the lane of its step, with its title, a status line and, when you are the one waited for, an amber sentence ("waits for you to
read it", "2 parts wait for your go"). A feature being built shows "N of M parts built" with a bar. An interview that has no feature yet is a card
in lane 1; "Without a feature" (the parts, conversations and changes that belong to no feature) is a card in the building lane. A feature that only
its tasks know (parts made before the product phase, or without it) gets a card too and has no texts. Above the board is **What do you want next?**:
one sentence and "Start a feature", or "I have it written down already..." (see [The interview](#the-interview)). The lane of a card comes from the
CLI's own stage (`change list`); the buttons and sentences come from `waits` of the server, never from the page's own rules. With an older CLI the
board shows one notice that carries the server's `TINYSDD_CHANGE_UNSUPPORTED` message.

**One feature** (`/p/:id/features/:feature`, optionally `/p/:id/features/:feature/:step` with `idea`, `brief`, `design`, `slices`, `build` or
`accepted`) has a heading, a PRODUCT or BUILD badge and a status sentence of its own, then the **step bar**: the navigation of the page, with no tabs.
A step the feature has reached is a link, the others are plain and cannot be opened (the address of one becomes the current step); the page opens on
the current step. A feature without written texts (a legacy one) has only the building and done steps. What each step shows:

1. **The idea**: the sentence, the questions and the answers of the interview that made the feature (or a sentence that there was none).
2. to 4. **The document** of the step (Markdown rendered, JSON in monospace; the slices have several files, one open at a time): the **decision
   block** on top (where it stands, as ticks: written, checked by a second model, what is still open; what happens when you approve; the buttons
   "Approve: ..." and "Have it checked once more" on one row, stop, skip the design, "Create the parts"), a **still open** block with an answer
   field for each open question, the text with its remarks beside it (comments, proposals shown as old and new text with "Use this text", the small
   remarks of the check: they need no answer and are fixed in the next round, unless you choose "Leave this one as it is"), and the review rounds, the file, version and digest and the models behind one
   disclosure "History and technical details".
5. **Building**: the board of this feature's parts and, under it, the list of the parts that are not done yet (see [The list of parts and the part that is working](#the-list-of-parts-and-the-part-that-is-working)), the button **Changes so far +N −M** to the diff
   view limited to the feature (the feature diff; the numbers come from it, nothing is invented), and the conversations button.
6. **Done**: the delivered parts, what it cost, and the final changes.

Every step has the button "Conversations in this step" (see [Conversations with the controlling agent](#conversations-with-the-controlling-agent)).
The old address `/p/:id/features/:feature/:doc` is the page of the feature on that step. The top bar shows the breadcrumb project / Features /
feature / step.

- **Approval binds what you saw.** Approve sends the digest of the version on screen and the operator name from the review settings (the
  review snapshot has only `operatorSet`; the name is read from the settings, then the remembered or a typed one). If the document changed
  since the page loaded it, Approve is off, a banner offers the new version, and a refused approval (`CHANGE_DIGEST_MISMATCH`) reloads, shows the
  new version and says so; approving the new one is a second, deliberate click. Approval is offered only on the step of the document, never on a
  card, because the digest is the thing you must have read. The Inbox card of a document leads to that step.
- **Comment on a selection.** The daemon takes a quote only if it occurs exactly once in the file, so the page never sends what you saw
  (rendered text differs from its source). Markdown is cut into blocks and each block is rendered on its own; on a selection the rendered text
  of the first and last block is aligned to the source (`web/src/quote-map.ts`: a greedy subsequence match), widened to take markup it opens
  (`**`, `_`, backticks, a link), and sent only if it is unique in the file, else widened to its line, then its block. If that is still
  ambiguous (or over 4000 characters) the page says so and tells you to select more or use "Show source", which shows the file line by line
  where the quote is exact. A "comment" control on every block works without a selection, with keyboard and on a phone. Known gaps: a link
  destination that repeats earlier characters can shift a selection edge by a few characters (the quote is still real source text); lists and
  quotes with blank lines are several blocks; repeated text is "ambiguous" rather than guessed; an existing thread marks its block, not its
  phrase.
- **No report link.** There is no route that reads a review report, so a round shows the report's path in the project with a copy button.
- **Redraws.** Text in forms and the open state of rounds survive redraws; the page follows the daemon's events, so a file changed outside the
  daemon appears at the next event or when an approval is refused.

### The list of parts and the part that is working

Under the board of step 5 (and of "Without a feature", which uses the same section and behaves the same) is the list of every part that is not
done, in the order the parts run. A part keeps its place from its first go until it is done, and then it is only in the Done lane:

- a part that waits for you shows its **card**, as before (go, OK, send back, start a worker);
- a part a model works on shows the **working card**, in the same frame: a pulsing dot, the part's number and title, one sentence ("A worker is
  building this part." / "A worker is fixing what the reviewer found." / "The reviewer is reading the result (round 2)." / "The result is being
  checked." / "The worker is being stopped." / "The result is being accepted by itself."), how long it has worked ("for 4 min", from the start
  of the launch, or the loop's last change for the reviewer) and a line "Now: ..." with the newest activity (the last tool the worker used or
  what it said; for the reviewer the step count and the last step). It has no buttons;
- a part that waits for something else (an earlier part, or the reviewer that starts soon) is one light line with what it waits for, in the
  words of the board ("Waits: needs T-003 first");
- "Nothing waits for you here." shows only when the list is empty.

The working card has a closed disclosure **Watch it work**. Open, it shows the live transcript in a box of fixed height with its own scrollbar,
which follows the newest line while you are at the bottom of the box, and the link "Open the full run" (the run page for a worker, the part's page
for the reviewer). A worker is watched through its run (`/api/projects/:id/runs/:run/stream`, the stream of the Runs page, with its own
`EventSource` and its own rows in `web/src/render/working-run.ts`, not the Runs page's view), a reviewer through its round
(`web/src/render/review-live.ts`). The streams open when the working card appears, not when the disclosure opens, so the "Now" line moves while
it is closed; they close when the part stops working, when another step is shown or when the page is left. The card, its open state and its
transcript are kept across the redraw that every snapshot causes; a new run or round of the same part (a fix after a review) starts a fresh
transcript in the same card and keeps the disclosure as it was. A worker whose run folder does not exist yet has no transcript to offer. The
verifying and accepting states of the loop have no stream, so they show the sentence only. The chips of the board that are live carry the same
pulsing dot. The daemon's API did not change: the run comes from the launch of the snapshot, the round and the time from the review loop.

### The interview

"What do you want next?" turns one sentence into a brief. The controller model runs read-only in a headless Pi process (tools `read,grep,find,ls`, 10 minutes a
turn) and each turn gets the whole interview so far in one message, so no turn depends on an earlier session. The model ends its turn with a final
json block: `{ "tinysddInterview": 1, "status": "question", "question", "options" (2 to 4, distinct), "estimate"? }`, or `{ "tinysddInterview": 1,
"status": "done", "title", "id"?, "summary"?, "open"? }`. A reply that does not parse (no block, another version, one option, an unknown key) is shown
as a plain question with only the text field; the daemon never guesses a structure from prose and never asks again by itself. An empty reply, a
failed or a timed-out turn shows the error with *Try again*. "question N of about M" is shown only when the model gave an estimate.

You can answer with a suggested answer, with text, or with "You decide and write it down" (stored as a decision left to the writer). "Enough, write
the brief" ends it with what there is (also before the first answer, and after a failed turn). Changing an earlier answer drops every later question,
stops a turn that runs for the old answers (its reply is ignored) and continues from there. The same answer again is a no-op. At `review.maxQuestions`
answered questions the interview ends by itself, with no model call, and the card says so.

When it ends, the daemon creates the change with `change new` (the id the model proposed, or the slug of the title; made unique with `-2`, `-3`, ...;
the id is stored before the call so a restart finds it), then starts the brief stage with the whole interview as the writer's instruction (the idea,
`Q1:`/`A1:` lines, the decisions left to the writer, how it ended) and an order to put unsettled points under "Open questions". The brief then waits
for you like any other. "I have it written down already..." takes a title and a file of the project (the file suggestions of the review notes field), creates the
change and writes the file as `changes/<id>/proposal.md` (never replacing one); the brief is a draft you can send to review ("Send the brief to
review as it is"), rework or approve.

**Stored** by the daemon only, in `features/<project id>/interviews/<interview id>.json` (atomic; a file that cannot be read is reported and left
in place) and the turn sessions in `features/<project id>/sessions/`. An interview in progress survives a reload and a restart; a turn without an answer
is asked again at most twice, then the interview waits with *Try again*. A finished interview (`created`) stays in the data directory and is shown as step 1 of its feature; *Discard* removes one that has no feature. An
unfinished interview is a card in lane 1 of the board and the page `/p/:id/ideas/:interview`, where the question is answered.

| Route (all `POST`, session, Host and Origin checks) | Body | Answer |
| --- | --- | --- |
| `/api/projects/:id/interviews` | `{ "sentence" }` | `InterviewView` |
| `.../interviews/:interview/answer` | `{ "question", "option" (index) \| "text" \| "delegate": true }` | `InterviewView` |
| `.../interviews/:interview/enough`, `/retry`, `/discard` | `{}` | `InterviewView`, or `{ "discarded": true }` |
| `/api/projects/:id/features/from-file` | `{ "title", "file" }` | `FeatureCreated` |

`FeaturesData.interviews` lists the unfinished ones and `DocumentView.interview` the one that made a feature (types in `src/api/interview-contract.d.ts`).
New codes: `INTERVIEW_NOT_FOUND` (404) and `INTERVIEW_NOT_POSSIBLE` (409: a question that is not the open one, an answer outside the suggested ones,
an empty answer, a file that is not a brief of the project, an interview that is not in the state the action needs). The refusals of the loop
(`CONTROLLER_NOT_CONFIGURED`, `DOCUMENT_REVIEWER_NOT_CONFIGURED`, `FEATURE_SAME_MODEL`, `TINYSDD_CHANGE_UNSUPPORTED`) are shown above the "What do you want next?" form
before anything is typed (`settings.problem`) and again by the routes.

### The use of the product steps

Every model turn of a feature's product steps leaves a record of what it used: the interviewer's turns, the writer's turn and the
reviewer's turn of each check round, and the writer's answer to a comment. (Conversations that belong to no feature, and the review of
a built task, are not in this.) The same issue asks for the page to show it, so the daemon does two things after a turn ends.

**What is recorded, and when.** Right after the turn ends, whether it ended well, failed or was stopped, the daemon asks the harness what the
turn used (`ControllerHarness.turnUsage()`): input, output, cache read and cache write tokens, and a cost when the model reported one.
Pi: the sum of the `usage` of the assistant messages the turn ended, so a model call that Pi retried counts each time it reported tokens,
and the earlier turns of a resumed session never count again. Claude: the result message of the SDK. A failed or stopped turn reports what it
used until then. The turn is stored in the feature's own record (`usage` in the stored feature, under the data directory) and then written
to the project's ledger with `tinysdd usage record --feature <id>`, with `--total` (input, output and both cache counts) and no `--reasoning`
(neither Pi nor Claude report it apart from the output). An interview has no feature before it ends: its turns stay on the interview and are
recorded for the feature as soon as it is made. This is the first time the daemon runs `usage record`; it writes one ledger line per turn and
nothing else.

| Turn | Ledger phase |
| --- | --- |
| Interview, and the writer of the brief | `specify` |
| Writer of the design | `plan` |
| Writer of the slices | `slice` |
| A review of any document | `review` |
| An answer to a comment | the phase of its document (`specify`, `plan` or `slice`) |

The phases `research`, `write-tests` and `rescue` are not used: a web search of the writer is part of its turn, and the feature tests the
slices writer names are written in the same turn.

**Once, and never at the cost of a turn.** A turn has an id; it is stored once and written once. The daemon marks a ledger write before it
makes it, because the ledger cannot tell a repeated write from a new one: a restart finds a turn that waits (it is written then) or one whose
write was cut off (it is marked as possibly missing and is not written again). A ledger write that fails, because the CLI is too old to have
`usage record` or refuses the record, is noted on the turn and announced; the turn goes on. A turn the daemon was stopped in the middle of
reports what it used up to the stop; the writer that starts again on the restart is another turn.

**What the pages show.** In "History and technical details" of a document: the total of that step first, then one plain line per check
round (`Writer: 84,120 tokens in, 6,310 out, about $0.41 · Reviewer: 12,400 in, 900 out`), the interview before the brief and the answers
to comments. At the top of a feature page, one short line for the whole feature (`Model use so far: 214,300 in, 18,200 out, about $1.24`).
The Usage page counts the ledger lines like any other of the strong model; its list of features also takes the names the ledger holds, so a
feature that used models before it has a part is listed. API: `FeatureSummary.usage`, `DocumentView.usage` and `DocumentRoundView.use` in
`src/api/feature-contract.d.ts`.

**Limits.** A model that reports no usage shows as unknown ("the model reported no use"), never as zero, and nothing is written to the
ledger for that turn. "In" counts the input tokens the model reports; cache reads are named apart. The cost is the model's own estimate (Pi's
`cost.total`, the SDK's `total_cost_usd`), not a bill; a model that prices nothing shows no cost, and the core's `usage record` has no cost
field, so the cost lives only in the daemon's record: the Usage page shows tokens only. The SDK's `total_cost_usd` is the running total of
the whole session, also after a resume, so the daemon stores what each turn added to it (`ClaudeCostMeter`) and keeps the total beside the
session id. The first turn of a session that was begun before the total was kept shows no cost. The SDK's tokens are those of the turn, of
the main agent only. A turn whose process the daemon never heard back from
(it was killed, or the machine stopped) has no number. The interview, writer and reviewer of a build task (the review loop) are not recorded
by this.

### Not verified

Everything above ran against the fake Pi (scripted writer, reviewer and comment answers: `FAKE_PI_SCRIPT`) and the real `tinysdd` CLI of
this checkout, in unit and engine tests. Not verified: any real model (whether it writes a brief, a design or a slice plan that the validator
accepts, follows the `tinysddProposal` block, and keeps to `changes/<id>/`; how long a turn takes), the `tinysdd` skill in a live Pi with the writer's
tools, a very large document (files are shown up to 256 KiB, a proposal is only applied to a file up to 2 MiB), a project whose files change under
the guard from another process during a turn, and the interview with a real model: whether it ends its turn with the `tinysddInterview` block (a reply that lacks it is only shown as a plain
question), asks questions worth answering, proposes a usable title and id, and whether the brief writer honours "Decisions left to the writer" and
"Open questions" in the instruction it is given. The interview ran against the fake Pi and the real CLI only.

## Settings routes

`GET` and `PUT /api/settings` read and change the daemon config; `GET` and `PUT
/api/projects/:id/settings` read and change one project's overrides. Every
route needs a session; the `PUT`s also need the Host and Origin checks. They
exist for the settings view of the page and answer `{ "ok": true, "data": ... }`
or `{ "ok": false, "error": { "code", "message" } }`. The wire types are in
`src/api/settings-contract.d.ts`.

**`GET /api/settings`** answers `host`, `port`, `projectRoots` (the configured
list or `null`), `effectiveProjectRoots`, `controller`, `reviewer`, `documentReviewer`, `review`
(each only with the keys that are set), `defaults` (what an unset key means),
`apply` and `restartPending`. The access key, any other key of the file, and the
value of any environment variable are never in it; `envPassthrough` is names
only. `apply` maps each setting (`host`, `port`, `projectRoots`, or
`section.key`) to `"live"` or `"restart"`. `restartPending` lists the `restart`
settings whose saved value differs from the one the running daemon uses.

**`PUT /api/settings`** takes an object with any of `controller`, `reviewer`,
`documentReviewer`, `review`, `projectRoots`, `host`, `port`, and answers like `GET`. A section is
merged key by key into the saved one: `{ "review": { "threshold": "P1" } }` keeps
the other `review` keys, a key set to `null` is removed, and a section (or
`projectRoots`) set to `null` is removed whole. `host` and `port` cannot be
`null`. Every field is checked by the same loader the daemon reads its config
with (so a value the daemon would refuse at start is refused here), all fields
are checked before anything is written, and the file is replaced atomically
(a temp file in the same folder, then a rename; the file mode is kept). The
access key and every key this version does not know stay as they are, and
nothing here can read or change the access key. Errors, all `400` unless noted:
`SETTINGS_CONTROLLER_INVALID`, `SETTINGS_REVIEWER_INVALID`,
`SETTINGS_DOCUMENT_REVIEWER_INVALID`, `SETTINGS_REVIEW_INVALID`, `SETTINGS_PROJECT_ROOTS_INVALID`,
`SETTINGS_HOST_INVALID` (also for `0.0.0.0` or `::` without `allowedHosts`),
`SETTINGS_PORT_INVALID`, `SETTINGS_UNKNOWN_FIELD` (any other key, including
`accessKey` and `dataDir`), `INVALID_BODY`; `409 CONFIG_INVALID` when the file
on disk is already invalid (nothing is changed), `CONFIG_IO` when it cannot be
read or written.

| Setting | Applies |
| --- | --- |
| `controller.agent`, `provider`, `model`, `thinking`, `piBin`, `skillPath`, `envPassthrough`, `mcpServers` | live: the next conversation started uses it; a running agent process keeps its settings |
| `reviewer.*`, `review.*` | live: the next pass of the loop and the next review use it; a review already running keeps its reviewer |
| `documentReviewer.*` | live: the next run of the document loop uses it |
| `controller.idleMinutes`, `controller.maxProcesses` | restart |
| `projectRoots`, `host`, `port` | restart |

**`GET /api/projects/:id/settings`** answers `id`, `name`, `overrides`
(`controller`, `reviewer`, `documentReviewer`, `review`; each `null` when the project follows the
default), `effective` (the override merged over the live default: `controller`
and `reviewer` as `agent` (`pi` unless set), `provider`, `model`, `thinking`, with `null` for a missing
one; `review` with every key resolved, `operator` `null` when unset),
`available` and `workers` (`[{ name, provider, model }]` from the project's
TinySDD config, read only; empty while the project is unavailable).

**`PUT /api/projects/:id/settings`** takes `controller`, `reviewer` and `documentReviewer` (each
with `provider`, `model`, `thinking`) and `review` (the `review` keys), merged
and cleared exactly as above, validated by the registry's own parsers, written
into `projects.json` (keys of the file and of the entry that this program does
not know stay), and followed by the hub before the answer, so the next
conversation or review of that project uses it. A project that is not
registered gives `404 PROJECT_NOT_FOUND`. The errors are the `SETTINGS_*` codes
above for `controller`, `reviewer` and `review`.

## Worker routes

The worker lives in the project's `.tinysdd/config.json`, which only the `tinysdd`
CLI writes. The daemon never touches it: each change is `tinysdd worker set`,
`worker remove` or `worker default` (#264), run through the one CLI client, and
whatever the CLI refuses is refused. Every route needs a session, and the changing
ones also the Host and Origin checks and a JSON body of at most 64 KiB. A CLI
refusal is `422 TINYSDD_ERROR` with the CLI's own `cli: { code, message }`.

| Route | Does |
| --- | --- |
| `GET /api/projects/:id/workers` | `WorkersData`: `support` (`ok`, `message`, `missing`, and `limits` / `limitsMessage`: whether `worker set --help` lists `--timeout-ms` and `--max-tool-calls`), `defaultWorker` and `workers[]` with `name`, `type` (`pi` or `opencode`), `provider`, `model`, `opencodeConfig` (the config file path of an OpenCode worker, else null), `profile` (`id`, `status`, `state` measured or proposed; null without one), `limits` (`timeoutMs` and `maxToolCalls`, each `{ value, source }` with source `worker`, `profile` or `default`, from `config show`), `isDefault`, `source` (`config.json` or `config.local.json`) and `launches` (the starting, running or stopping launches of that worker). Reads `config show`, one `config show --worker` per worker with a profile, and the snapshot's launches. |
| `GET /api/projects/:id/profiles` | The profile catalog: local profiles from `tinysdd models` plus `profiles/*.json` from this repository on GitHub, deduplicated by id. Each entry has `id`, `status`, `state`, `route`, `location`, `source` (`local`, `bundled` or `github`), `conflict`, `contextWindow`, `parallel`, `maxTokens`, `timeoutMs`, `thinking` and `reasoning`. `remote` is `{ reachable, message }`; a GitHub failure still answers with the local list and one plain message. |
| `POST /api/projects/:id/profiles` | `{ route, id?, contextWindow?, parallel?, maxTokens?, timeoutMs?, thinking?, reasoning?, thinkingFormat?, supportsDeveloperRole?, thinkingTokenBudgetField?, thinkingBudgets? }`: runs `tinysdd profiles new` and answers `{ id, path, catalog }`. The CLI validates the profile and refuses an existing id. |
| `GET /api/projects/:id/workers/profiles?model=ID` | What `worker set` would find for that model, from `tinysdd models --route`: `candidates[]` (`id`, `status`, `state`, `pass1`) and the CLI's `warnings`. One candidate is used, several need a choice, none leaves the worker without a profile. |
| `GET /api/projects/:id/workers/opencode-models?path=ABSOLUTE` | The provider and model names of one OpenCode config file: `providers[]` (`id`, `models[]`) and `skipped`, the number of providers left out because only openai-compatible providers can run. It reads the same two shapes as the core's OpenCode runner (`provider.<id>` with `npm`, or `providers.<id>` with `package`; a model is a key of `models`) and sends names only: never a key, URL, header or other value. `unavailable` is null when the names are listed. A relative path is `400 INVALID_QUERY`. A file that is missing, is not a file, is too large, is not JSON or has no usable provider is still a `200` with empty `providers` and one plain sentence in `unavailable` that carries no detail of the file, so the page can show it without an error in the console. |
| `PUT /api/projects/:id/workers/:name` | `{ type?, opencodeConfig?, provider?, model?, profile?, timeoutMs?, maxToolCalls? }`, at least one; a `profile` that names a repository profile not yet installed is fetched from GitHub and imported with `tinysdd profiles import` before `worker set`; `timeoutMs` (milliseconds) and `maxToolCalls` are whole numbers of at least 1, or `null` to remove the worker's own value (`--timeout-ms=default`); a CLI without those flags answers `409 TINYSDD_WORKER_UNSUPPORTED` and runs nothing; `type` is `pi` or `opencode`, `opencodeConfig` an absolute path, the rest one word each: `tinysdd worker set --worker NAME ...`. Creates the worker (the CLI wants provider and model then) or changes the given fields. Answers `{ change, workers }`: `change` has `created`, `changed`, `profile` (`selectedBy`, `id`, `status`, `state` measured, proposed or absent, `previous`) and the CLI's `warnings`. |
| `POST /api/projects/:id/workers/:name/remove` | `tinysdd worker remove`. Answers `{ worker, workers }`. |
| `POST /api/projects/:id/default-worker` | `{ "worker": NAME }`: `tinysdd worker default`. Answers `{ worker, workers }`. |

The daemon checks only the shape of what it sends on (a worker name of lowercase
letters, digits, `-` and `_`; an absolute path for `opencodeConfig`; one-word values that cannot be taken for a flag:
`400 INVALID_BODY`, `400 INVALID_QUERY`). The CLI's refusals reach the page as
printed: `PROFILE_MATCH_AMBIGUOUS`, `PROFILE_ROUTE_MISMATCH` (shown at the profile
field), `WORKER_LAUNCH_RUNNING` (a launch of that worker runs: stop it with
`worker stop` or wait), `WORKER_IS_DEFAULT`, `WORKER_IN_USE` (open tasks name the
worker), `WORKER_REFERENCED` (`workerTiers` or a phase gate names it),
`WORKER_LOCAL_OVERRIDE` (`config.local.json` defines it), `WORKER_NOT_FOUND`,
`INVALID_ARGUMENT` (also for a missing OpenCode config file or one on a Pi worker; shown at that field), `INVALID_TASK_ID` (shown on the row or at the name). A CLI that predates `worker set --type` refuses the new flags with its own message; the page shows it as printed.

**An older CLI.** The routes ask `tinysdd worker --help` once and keep the answer
(a refusal is asked again after 30 seconds, so an upgrade is noticed without a
restart), the way the feature routes ask `change --help`. When it lacks `set`,
`remove` or `default`, `GET .../workers` still answers with the workers (read from
`config show`) and `support.ok` false with one sentence that names the binary and
says what to upgrade, and the three changing routes answer
`409 TINYSDD_WORKER_UNSUPPORTED` without running any command. The page then shows
the rows read only.

**What a change means for tasks.** An approval binds the name of the worker a task
asks for, not the worker's provider, model or profile, so a change leaves every
approval current. A change takes effect at the next worker start, and the page
says so in its confirmation; a launch that is already running is why the CLI
refuses. See the quickstart for runs and qualifications that already exist.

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
- **What it can change.** To read, it runs only read commands of the CLI
  (`status`, `next`, `config show`, `config validate`, `phase status`,
  `usage report`, `feature report`, `worker status`, `worker events`, `models`).
  On a small test project the read commands changed no file. The state-changing
  routes are two groups. The five under `/api/setup/` make a folder, run `git
  init`, run `tinysdd init` and add an entry to the registry; they only touch
  folders inside `projectRoots`, which by default is your whole home directory:
  narrow it if the page should not be able to create folders anywhere in it. The
  seven action routes under `/api/projects/:id/` (see [Actions from the
  page](#actions-from-the-page)) run `task approve`, `worker start`, `worker
  stop`, `task verify`, `task apply`, `task review` and `feature accept` of the CLI, each only
  on a request from a logged-in operator and never as a follow-up of another
  action. One more command is not a request: after each model turn of a product
  step the daemon itself runs `usage record` (#273, one ledger line per turn; see
  [The use of the product steps](#the-use-of-the-product-steps)). Whoever holds the access key can therefore approve, start a worker
  that makes model calls with the daemon's environment, and accept work in every
  registered project. The daemon never writes `.tinysdd/` itself; the CLI does,
  and it can refuse. The one file it writes in a project is a review report,
  `docs/reviews/<task>/round-<n>.md`, and only when the [review
  loop](#the-adversarial-review-loop) or **Review this run** runs. With the loop
  enabled it also runs `worker start --base-run` and `task review` (revision) by
  itself, labelled as delegated by the configured operator.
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
  application/json` (415) and at most 64 KiB (413); the `/api/setup/` and action
  routes are all POSTs, so each needs a session and these checks. Responses carry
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
the static files of the page. Only the POST and DELETE routes change anything: the
`/api/setup/` routes (folders and git repositories under `projectRoots`,
`tinysdd init`, and the registry), the action routes (the table below) and the
conversation routes (the conversation files and the controlling agent). A failure of the CLI carries its own `cli: { code, message }` in
`error`. An action answers `{ action, taskId, launchId, warnings }`, not what the
CLI printed. Bodies take only the fields shown; another field is `INVALID_BODY`.
After an action the daemon reads the project again, so the event stream reports
the change at once.

| Route | Key | Purpose |
| --- | --- | --- |
| `GET /health` | no | Version, pid, CLI path and version. |
| `POST /api/login` `{ "key" }`, `POST /api/logout`, `GET /api/session` | no | Session cookie. |
| `GET /api/projects` | yes | Projects with availability and reason, task counts per status, `refreshedAt`. |
| `GET /api/projects/:id` | yes | Snapshot: tasks, next action, launches, workers, usage, acceptance per feature, the review loop's settings and state (`review`), `refreshedAt`, `lastError`, `eventId`. |
| `GET /api/projects/:id/tasks/:taskId` | yes | The task plus the text of its brief, context manifest and checks manifest (256 KiB each, with a `truncated` flag). |
| `GET /api/projects/:id/files?q=<text>&task=<taskId>` | yes | Suggestions for the review notes field: at most 20 project-relative paths whose path contains `q` (case-insensitive). Order: the task's review-loop reports (`docs/reviews/<task>/round-<n>.md`, newest round first), other files under `docs/reviews/`, then the rest. Also `latestReport` (the newest report of the task, whatever `q`) and `truncated`. Lists regular files only, never follows a symlink, skips `.git`, `node_modules` and `.tinysdd/runs`; the walk is bounded (20,000 entries, 12 levels; 5,000 entries under `docs/reviews`). A `q` with a `..` segment, a NUL or over 200 characters is `INVALID_QUERY`. |
| `GET /api/projects/:id/events` | yes | Server-sent events: `snapshot` with the names of the changed parts, a heartbeat comment every 20 seconds, replay from `Last-Event-ID` (or `?lastEventId=`), one `resync` event when that id is older than the 256-event buffer. |
| `GET /api/projects/:id/runs/:runId` | yes | What the run folder retains: task, runner, provider, model, worker, limits, outcome, duration. |
| `GET /api/projects/:id/runs/:runId/events?after=N&limit=N` | yes | A page of normalized events (`limit` from 1 to 2000). |
| `POST /api/setup/inspect` `{ "path" }` | yes | What the folder is (`outside_roots`, `missing`, `not_a_directory`, `no_git`, `not_initialised`, `config_invalid`, `ready`, `registered`). Changes nothing. A registered project that is not fine keeps its real state and carries its `projectId`. |
| `POST /api/setup/options` `{ "path" }` | yes | The profiles of `tinysdd models` that name a model route, and the CLI's warnings. The folder must exist. |
| `POST /api/setup/create` `{ "path", "createDirectory"?, "gitInit"? }` | yes | Makes the folder and/or runs `git init`, only for what is `true`; at least one must be. Returns the new state. |
| `POST /api/setup/init` `{ "path" \| "projectId", "worker"?: { "name", "provider", "model", "profile"? } }` | yes | Runs `tinysdd init`. Refuses a folder that already has a config. `projectId` is for repairing a registered project. |
| `POST /api/setup/register` `{ "path", "name"? }` | yes | Registers the project (the same checks as `project add`) and returns its id. |
| `POST /api/projects/:id/tasks/:taskId/approve` `{ "by", "reason" }` | yes | `task approve`. |
| `POST /api/projects/:id/tasks/:taskId/start` `{ "worker"?, "baseRun"? }` | yes | `worker start`; answers with the new `launchId` and the CLI's warnings. |
| `POST /api/projects/:id/tasks/:taskId/go` `{ "by", "reason" }` | yes | `task approve` (skipped when already approved and current), then `worker start`. `data.steps` lists what ran. |
| `POST /api/projects/:id/tasks/:taskId/ok` `{ "by", "runId"?, "evidence"? }` | yes | `task apply` (skipped when the task already holds the run), then `task review --verdict accepted` with `evidence`, else the newest review report. |
| `POST /api/projects/:id/tasks/:taskId/send-back` `{ "by", "runId", "remark" }` | yes | Writes the remark under `docs/reviews/<task>/`, then `task review --verdict revision`, then `worker start --base-run`. |
| `POST /api/projects/:id/tasks/:taskId/verify` `{ "runId" }` | yes | `task verify`; a failed check still answers 200 (the result is in the snapshot), a refusal passes the CLI code through. |
| `POST /api/projects/:id/tasks/:taskId/apply` `{ "runId", "by" }` | yes | `task apply`. |
| `POST /api/projects/:id/tasks/:taskId/review` `{ "verdict", "evidence", "by" }` | yes | `task review`; `verdict` is `accepted`, `revision` or `blocked`, `evidence` a project path. |
| `POST /api/projects/:id/launches/:launchId/stop` | yes | `worker stop`, waiting up to 15 seconds for the result. |
| `POST /api/projects/:id/features/:feature/accept` `{ "by", "reason" }` | yes | `feature accept`. |
| `GET /api/projects/:id/runs/:runId/stream` | yes | Server-sent events of a run: `run-event`, `problem`, `complete` and `gone`; heartbeat every 15 seconds; resumes from `Last-Event-ID`. |
| `GET /api/projects/:id/tasks/:taskId/review-loop` | yes | The task's review loop: settings (and what keeps it from starting), the loop with its rounds in full (state, reviewer, counts, findings) and the text of each round's report (256 KiB each). |
| `POST /api/projects/:id/tasks/:taskId/review-loop/stop` `{}` | yes | Stops the task's running loop and its reviewer; `REVIEW_NOT_FOUND` when none runs. |
| `POST /api/projects/:id/tasks/:taskId/review-loop/start` `{ "runId" }` | yes | **Review this run**: one review by hand of a finished run; records nothing in TinySDD. |
| `GET /api/projects/:id/tasks/:taskId/review-loop/rounds/:n/stream` | yes | Server-sent events of a running round's reviewer: `conversation` frames, `resync`, and `closed` when the round is not running or has ended. |
| `GET /api/projects/:id/conversations`, `POST` (`{ "title"?, "feature"?, "step"? }`) | yes | The project's conversations (each with `feature` and `step`, null for one without a link); start one, optionally linked to a feature and one of its steps (`idea`, `brief`, `design`, `slices`, `build`, `accepted`; the two go together, else `INVALID_BODY`). `POST` refuses with `CONTROLLER_NOT_CONFIGURED` or `CONTROLLER_SKILL_MISSING` before anything is created. |
| `GET /api/projects/:id/conversations/:cid`, `DELETE` | yes | The conversation with its items, `working` and the stream position `seq`; delete it (stops the process, removes the index entry and the session file). |
| `POST /api/projects/:id/conversations/:cid/messages` `{ "text" }`, `POST .../abort` | yes | Send a message (a prompt, or a steer while a turn runs; at most 16,000 characters); stop the turn. |
| `GET /api/projects/:id/runs/:run/diff?scope=run\|task`, `.../runs/:run/lines?path&from&count`, `.../tasks/:task/diff?scope`, `.../features/:feature/diff` | yes | The diffs described under Changes; session, Host and Origin guarded. |
| `GET /api/projects/:id/conversations/:cid/stream?after=N` | yes | Server-sent events `conversation` (a numbered frame), `resync` (read the conversation again) and `closed`; replays what follows `after` or `Last-Event-ID`, or the running turn without either. |
| `GET/POST /api/projects/:id/features...` | yes | The document loop: the Features list, one feature, the Document view, runs, rounds, findings, comment threads, approve, skip design, register. See [The document loop](#the-document-loop-brief-design-slices). |
| `GET /api/settings`, `PUT /api/settings` | yes | The daemon settings and how each applies; change `controller`, `reviewer`, `review`, `projectRoots`, `host`, `port`. See [Settings routes](#settings-routes). |
| `GET /api/projects/:id/settings`, `PUT` | yes | One project's overrides of `controller`, `reviewer` and `review`, the effective values and the workers (name, provider, model; the Workers card uses the worker routes below). |
| `GET /api/projects/:id/workers`, `GET /api/projects/:id/profiles`, `POST /api/projects/:id/profiles`, `GET .../workers/profiles?model=ID`, `GET .../workers/opencode-models?path=ABSOLUTE`, `PUT .../workers/:name`, `POST .../workers/:name/remove`, `POST .../default-worker` | yes | The project's workers, the local and GitHub profile catalog, and what changes them, through `tinysdd profiles new|import`, `worker set`, `remove` and `default`. See [Worker routes](#worker-routes). |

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

`test:browser` needs a Chromium for Playwright: `npx playwright install chromium`. It runs two test files at a time (`--test-concurrency=2`):
the suite starts a daemon, a Chromium and, for the document loop, the real CLI and a fake Pi per test, and on four cores a higher
concurrency made the older timing-sensitive tests fail now and then for load alone.

Where things are:

- `src/`: the daemon. Tests sit next to the code as `*.test.ts` and run with
  `node:test` after the build.
- `web/`: the page: `index.html`, `styles.css` and `src/`, compiled by
  `web/tsconfig.json` into `dist/web/`. Logic without a DOM (what is "your
  turn", sorting, status pills, usage with unknown values) is in pure modules
  with tests next to them.
- `src/api/contract.d.ts` (and `settings-contract.d.ts`): the wire types shared by daemon and page, imported
  with `import type` only.
- `e2e/`: the browser test.

CI runs `npm run gate` on Node 22.19.0 and 24 (`.github/workflows/ci.yml`).
The conventions for changing `ui/` are in [AGENTS.md](../AGENTS.md).

## Known limits

Only what was not verified is listed here.

- The page was tried only in Chromium.
- The add and repair flow ran against the real `tinysdd init` (with the profiles
  bundled in the checkout) and a recorded, hand-made `tinysdd models` answer. It
  was not tried against an installed profile registry, a live Pi worker, or a
  project root on another file system. The provider id is a suggestion taken from
  the model route; the CLI does not report it, and the page cannot check it.
- The actions ran against the stub CLI (recorded and hand-made answers) in unit
  tests and in the browser test, and the argument shapes were checked against the
  real CLI's help and error output. No action was run against a live worker or
  with real model calls, so what a launch started from the page does with the
  daemon's environment is described from the code, not observed.
- Nothing was run against a live Pi or OpenCode worker. The run view and the
  `worker events` parsers were tested with recorded and fake run output.
- A launch that is still running records no run id. The daemon matches it to
  the first run folder of the same task that began after the launch was
  requested (and before that task's next launch). It is a heuristic: if the
  match is wrong or the run folder is not there yet, "follow" is missing or
  points at the wrong run.
- Linux only. macOS and Windows were not tried.
- A reverse proxy with TLS, and access from another machine, were not tried
  against a real proxy or VPN.
- Local runs used Node 26; Node 22.19.0 and 24 are covered by CI only.

## Not yet

These are planned for later steps and do not exist yet: scheduling
several tasks at once with slots per worker, settings pages, writing the review
notes file from the page, closing or superseding a task, documents with inline
feedback, brief and plan as separate approved artefacts, other agents than Pi, a
sandbox for the controlling agent, and the product stage (interview and brief).
