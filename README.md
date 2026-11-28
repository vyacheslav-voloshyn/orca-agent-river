# orca-agent-river

![Agent River in Orca's right sidebar: statuses changing, an agent selected with its last steps in the dock, and a switch between two runs](docs/media/demo.gif)

An Orca plugin for the right sidebar that shows every live Claude Code orchestration run as a live tree of coordinator, workers and subagents, plus ad-hoc runs of chats linked by worktree lineage and of plain chats running Claude subagents: status, current step, tokens and quick actions per agent.

Status: v1.1 (manifest version 1.1.2). Orca 1.4.277 or later, Linux. Claude Code only, this machine only. The design is `docs/superpowers/specs/2026-11-27-agent-river-v1-design.md`; its "Spike findings" section records where v1 differs from the first plan.

## What it shows

- **Header:** the run's objective as a dropdown of live runs (runs that need you first; ad-hoc runs marked `ad-hoc`), totals with an estimated cost (`est.`) and a one-line split by model. When another run needs you, a button under the title names it.
- **Flow tab:** one row per agent (coordinator, workers, nested workers, subagents) with an Orca status icon, a status word (`Working`, `Needs you`, `Quiet 7m`, `Blocked`, `Done`, `Failed`), the current step and a meta line (kind, model, tokens, rate, time). A river of bands beside the rows: band width is tokens, a moving current means the agent is producing tokens now. `Collapse done` folds finished rows and is on by default.
- **Flow dock:** pinned under the tree in the space it leaves. With an agent selected (the focused row; clicking a row selects it, clicking it again clears the selection) it shows that agent's name, status, model and tokens, its last 8 steps with relative times (tool calls as `Bash pnpm test`, `Edit src/a.ts`, assistant text, tool errors marked `error`) from the end of its own transcript (read in windows of 64, 128, then 256 KiB until it holds 8 steps, and up to 1 MiB when it holds none), and the row's quick actions. With nothing selected it shows the run's last 10 events, newest first: dispatched, done, failed, needs you, gate opened and resolved (when `decision_gates` has `created_at` and `resolved_at`), went quiet; clicking one selects that agent. When the tree leaves it less than about 150 px (header, four lines, actions), the dock folds to its header line; its toggle unfolds it over the tree's lower part until the selection changes.
- **Timeline tab:** each agent's run time on a shared time axis.
- **Theme:** the panel takes its surfaces, borders, text, radius and fonts from Orca's theme variables and follows a dark/light switch in place. Status colours (`Needs you` saffron, `Working` cyan and the rest) are the plugin's own, with darker variants in light mode. All colours are `--ar-*` tokens in `plugin/panel/style.css`.
- **Status bar:** counts over every live run, for example `2 need you · 5 working`; `1 live run` when nobody works or waits; `river ?` when a database cannot be read or lacks a column the plugin uses. Hidden when nothing is live. Clicking it opens the panel.

A run is live while its coordinator chat is open in Orca and the run has open work, or while any of its transcripts was written in the last 60 minutes. A chat that moved on to a newer run (`run-create`, `run-use`) coordinates only that one, as Orca's `run-current` decides; the older run keeps no coordinator chat. A pending decision gate shows `Needs you` on its task's worker row, even when that worker stopped, failed or finished (Orca opens a gate only once the task's worker is no longer active); a gate on a task no worker holds is shown on the coordinator. A rerun worker (`worker-start --retry-of`) shares one row with the attempts it replaced, showing the latest attempt's status, step and chat, and the tokens, cache reads and cost of all of them (an earlier attempt's subagents are not shown). Tokens shown are input + output + cache creation; cache reads are listed separately. Cost uses the list prices in `plugin/src/domain/usage.ts` (the newest model of each family) and is always an estimate; it is left out when a model family has no price.

### Ad-hoc runs

Agents started with `orca agent launch` or `worktree create --agent`, without orchestration, have no run in Orca. The only link between them is worktree lineage (`--parent-worktree`, the "N children" in Orca's sidebar), so the plugin builds an ad-hoc run from it:

- A member is an open Claude chat with a recorded Claude session id that no live orchestration run uses as its coordinator or as a worker. A worktree whose lineage names a live orchestration run, or that holds a live run's worker, is left out together with the lineage edges through it, so no agent shows in two runs. A run that is not live is not shown, so its chats and worktrees are free to join an ad-hoc run. A coordinator's own worktree stays; only the coordinator chat is left out.
- The topmost worktree holding a member is the root, if a member sits in a worktree below it. The root agent is the chat that the child worktree's lineage names as its creator, else the oldest chat in that worktree. Every member in a descendant worktree nests under the nearest ancestor worktree's chat; subagents nest under their chat as usual. The run is titled by the root worktree's name, else the root chat's title.
- Rows have kind `session`. Status follows the run rules: `Needs you` for an open permission prompt or question, `Blocked` while idle with a live chat below, `Done` when idle with nothing live below, otherwise `Quiet` or `Working` from the transcript.
- The run is live while a member is busy in Orca or wrote its transcript in the last 60 minutes.
- The run is also live while a member holds a subagent (see below), and a member's subagents nest under it there.
- Left out: other agents started in the root worktree itself (lineage cannot tell them apart from the root's own chats), terminal agents (they have no session record in `agent-session-domain.db`, so the plugin has no Orca session id, worktree or open-tab signal for them), folder-workspace parents and parents in another Orca store.

A plain Claude chat that runs subagents (the Agent or Task tool), with no orchestration run and no child worktrees, is an ad-hoc run of its own:

- The chat is the root, titled by the chat's title, and its subagents are the branches, nested as in runs. Any open Claude chat counts, in a Git worktree or a folder workspace; no CLI is needed.
- The run lasts while a subagent runs and for `subagentRunMinutes` (10) after the last one finished, timed from its transcript's last write. A subagent whose meta never says `finished` (its transcript stops mid-turn, as after an interrupted or killed session) counts as running only while its transcript was written in the last 60 minutes.
- A chat that a live orchestration run uses as coordinator or worker, or that is a member of a lineage ad-hoc run, is not made a run of its own; its subagents show in that run.
- Actions: Open chat and Read output, as for the lineage runs.

## Install

On Linux a bare `orca` starts the GNOME screen reader, so run the Orca CLI by its full path, for example `~/.config/orca/linux-orca-cli-shim/orca`.

```sh
orca plugin install <path of the plugin/ folder>
```

The plugin package is the `plugin/` folder; the repository root holds the docs, the preview and the test script. Development loop, with `<dir>` the absolute path of `plugin/`:

```sh
orca plugin dev watch <dir>
```

Loading code from a folder asks for `--approve <fingerprint>`. The plugin key is `local.agent-river` for a development folder; `orca plugin list --json` shows it.

## Settings

| Key | Default | Meaning |
|---|---|---|
| `quietMinutes` | 3 | A working agent with no transcript output for this many minutes (its own or a live subagent's) shows `Quiet`. |
| `subagentRunMinutes` | 10 | How long a plain chat stays an ad-hoc run after its last subagent finished. |
| `cliPath` | empty | Absolute path of the Orca CLI. Empty means the known install locations, then `orca-ide` on `PATH`. `/usr/bin/orca` and other screen-reader paths are refused. |

## What it reads

- `~/.config/orca/orchestration.db`: `runs`, `tasks`, `dispatch_contexts`, `decision_gates`, `question_threads`, `messages`. Opened read-only; re-queried only when `PRAGMA data_version` changes. Runs not updated in the last 48 hours and with no open task or active dispatch are not read.
- `~/.config/orca/agent-session-domain.db`: maps an Orca session to its Claude session ids and its worktree, and tells which chats have an open tab. Read for run sessions and every open chat; transcripts are read only for chats in a run or a live ad-hoc run; before that, an ad-hoc chat's recent write is told by its transcript file's modification time. Opened read-only.
- Claude Code transcripts under `~/.claude/projects/<encoded worktree path>/`, including `subagents/agent-*.jsonl` and their `.meta.json`. Read incrementally from the last byte offset; only live agents are watched. For every open Claude chat the plugin lists `subagents/` every 2 s without reading a transcript: one stat of the folder while nothing changes, the `.meta.json` of a running subagent and the mtime of its `.jsonl`, and a stat of each finished subagent's `.meta.json`, which is read again only when it changes (Claude Code rewrites it when a finished subagent is resumed).
- Orca host: `agent.status.changed` and `workspace.changed` events, seeded at start by `workspace.list` and `agents.list` per workspace.
- Worktree lineage for ad-hoc runs: `orca worktree list --json` (parent worktree, and the orchestration run and creating chat a lineage names). The host API does not carry it. Listed at start, every 30 s, and within 5 s when an open chat sits in a worktree the last good listing was not asked about; a worktree it lacked (deleted, tab still open) and a failed listing keep the 30 s pace. Without a CLI there are no ad-hoc runs.

It never writes to any Orca database and never reads Orca's settings database or any other file under `~/.config/orca`. Each database reader checks the columns it uses at start and reports a missing one in the panel instead of guessing. The CLI is used for actions, for opening the panel and for reading worktree lineage, nothing else.

Panel requests (`plugin.request`), with the worker's answer:

| Request | Input | Answer |
|---|---|---|
| `river.snapshot` | none | the snapshot: the shown run (agents and `activity`), the live runs, errors |
| `river.pickRun` | `{ runId }` | the snapshot with that run shown |
| `river.action` | `{ action, runId, agentId, ... }` | `{ ok, message, output? }` or `{ ok: false, error }` |
| `river.agentSteps` | `{ runId, agentId }` | `{ steps: [{ at, kind: 'tool' \| 'text' \| 'error', text }] }`, read from that agent's transcript only |

The panel asks for steps when the selection changes and again when a snapshot shows the selected agent's `lastOutputAt` moved, at most once every 2 s.

The worker treats the panel as always visible: Orca gives a plugin no signal when the sidebar hides the panel, and each panel load asks for a fresh snapshot. It checks its sources every 2 s and posts a snapshot at most once a second, only when something changed.

## Quick actions

All CLI calls pass flags as `--name=value` and add `--json`.

| Action | Offered on | Route |
|---|---|---|
| Open chat | every agent | host `workspace.open` with the agent's workspace (a subagent uses its parent's); the chat is a tab there |
| Open worktree | coordinator and workers | host `workspace.open` |
| Read output | live or failed agents, every subagent | workers: `orchestration worker-read --dispatch=<id>`, paged; subagents and coordinators: the transcript tail. Shown as text, at most 64 KiB, within about 18 s; past that the transcript tail is used |
| Stop | live workers, after a confirm in the panel | `orchestration worker-stop --dispatch=<id>` |
| Retry | failed workers | `orchestration send --to=run:<id> --from=run:<id>` with `Retry task <title> (dispatch <id>)`; the coordinator re-dispatches |
| Merge | done workers | the same send with `Merge <worker> into the run branch`; the plugin runs no git writes |
| Review diff | done workers | `file open-changed --worktree=id:<repoId>::<path> --mode=diff --focus`. A folder workspace (`folder:<uuid>`) is not a Git worktree and has no diff |
| Reply | an idle coordinator that needs you | `orchestration send --to=orca_session_id:<coordinator> --from=run:<id>`, else `--to=run:<id>` |
| Resolve | a pending decision gate | `orchestration gate-resolve --id=<gate> --resolution=<option> --from=<sender>`, with the sender the run's terminal coordinator handle; Orca refuses a sender not bound to the gate's run and a chat coordinator named by its session id. A gate that changed since the panel drew it is refused. A chat-coordinated run, or one with no coordinator known, gets Open chat on the card |
| Permission prompt, question | an agent that needs you | Open chat; the answer is given in the chat. Deny is off in v1 until a live permission prompt confirms its approval id |

An ad-hoc run's chats get Open chat and Read output (the transcript tail) only; the worker refuses any other action on them.

Retry, Merge and Reply send as the run's own mailbox (`--from=run:<id>`) with a subject starting `Agent River:` and a body ending `Sent by the user from the Agent River panel. Answer in this chat, not with orchestration reply.` Orca offers a `reply` under every such mail; a reply to a `run:` sender lands in that run's mailbox, which is the coordinator's own chat, and comes back with a new reply hint, so the body asks for the answer in the chat, where the user reads it. Every action reports success or the CLI's error text in a toast. Without a CLI, the actions that need it are disabled and name the `cliPath` setting.

When a database cannot be read or lacks a column, the panel shows a banner instead of the tree (`Orca <version> changed <table>; tree unavailable.` with the missing columns, or `Cannot read <db>: <message>`), and the worker tries to open the database again every 30 s. The plugin worker cannot see Orca's version, so the banner usually reads `This Orca version changed <table>`. An agent whose transcript is not found shows `no transcript`; its place in the tree and its status still work.

## Tests

```sh
npm test
```

Runs `node --test` over `plugin/src/**/*.test.ts` and `plugin/panel/**/*.test.js`. Node 24 runs the TypeScript directly by type stripping; there is no build step and no runtime dependency. `dev/preview.html` renders the panel with a fake `window.orca` and the snapshots in `dev/fixtures/` (`?fixture=flow-asks`). `?width=` sets the panel width; `?theme=dark|light|none`, or the buttons beside the panel, set Orca's dark or light theme variables or none, which shows the plugin's fallback palette. Serve the repository root over HTTP, for example `python3 -m http.server`, because the fixtures are fetched.

## Repository

- `plugin/`: the plugin package, the only folder Orca installs. It holds `orca-plugin.json`, the code, the listing images and a copy of `LICENSE`.
- `plugin/src/domain/`: pure model (status rules, tree, usage and prices, step text, run assembly), no Node or Orca imports.
- `plugin/src/sources/`: the two database readers, the transcript tail and watcher, Orca host events.
- `plugin/src/worker.ts`, `plugin/src/actions.ts`, `plugin/src/cli.ts`: wiring, quick actions, CLI discovery.
- `plugin/panel/`: html panel (Preact + htm, vendored), river geometry, fonts.
- `plugin/assets/`: the catalog listing images named in `plugin/orca-plugin.json` (icon, cover, six screenshots in dark and light), composed from live panel captures of a staged demo run. `docs/media/demo.gif`: the demo above.
- `docs/brief.md`: what we want and why. `docs/design/`: the mockups (`mockups/Flow.dc.html`, header from `mockups/RunsDropdown.dc.html`). `docs/research/`: research notes. `PRODUCT.md`: product context for design work.

## Third-party code

- Preact and htm, vendored in `plugin/panel/vendor/`: MIT (`plugin/panel/vendor/LICENSE-preact`, `plugin/panel/vendor/LICENSE-htm`).
- Geist and Geist Mono, in `plugin/panel/fonts/`: SIL Open Font License (`plugin/panel/fonts/OFL.txt`).
- Ideas from `chandraliuswanto/orca-subagent-graph` (MIT): building the tree from `creator_dispatch_id` with follow-ups folded, CLI path discovery, running `.ts` on Node 24 with `node --test`.

License: MIT.
