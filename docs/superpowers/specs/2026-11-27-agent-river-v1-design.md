# Agent River v1: design

Date: 2026-11-27. Status: approved by the author on 2026-11-27.

Inputs: `docs/brief.md`, `PRODUCT.md`, `docs/design/direction.md`, `docs/research/*.md`, the canvas
https://claude.ai/artifact/6wdtoMZUjj6PUsidEncf3X (boards "v3 · Flow" and "v4 · A · Runs: dropdown in title").

## Intent

One developer runs several Claude Code coordinator sessions in Orca. Each coordinator dispatches Orca
workers into their own worktrees, workers dispatch workers, and every session spawns subagents. Today
nothing shows in one place who sent what to whom, who is actually working, who is stuck, who waits for
the user, and where the tokens go. The plugin answers that in Orca's right sidebar, live, at a glance.

## Decisions taken in the brainstorm

1. **Own plugin, not built on Subagent Graph.** `chandraliuswanto/orca-subagent-graph` 0.4.2 reads only
   the `orca orchestration` CLI, so it has no tokens, no current step, no "quiet", no in-session
   subagents. Most of its code serves paired servers and slow CLI polling (about 150 ms per call). We
   borrow: building the tree from `creator_dispatch_id` with follow-ups folded into one node, running
   `.ts` directly on Node 24 with `node --test`, and its CLI-path discovery. We offer its Linux
   screen-reader bug (its issue 1) a fix upstream as a separate small PR, after v1.
2. **Scope: Flow and Timeline tabs plus all quick actions.** Ledger is dropped from v1: per-agent and
   per-run tokens already sit in Flow, and cross-run history would need an index, the most expensive
   part of the data layer. A one-line model split (`Opus 402k · Sonnet 520k · Haiku 110k`) goes into the
   header instead.
3. **Several live runs, one shown at a time: variant A.** The run title is a dropdown listing live runs.
   By default it shows the run whose coordinator lives in the workspace active in Orca. When another run
   has something waiting for the user, a saffron button under the title names it and opens the list.
4. **"Needs you" means blocked on the user only:** an open permission prompt or question, a pending
   decision gate, or a coordinator that finished its turn while nothing else can move the run (exact
   rule in the status table). A worker waiting for its coordinator's answer is **Blocked** (lilac),
   not "Needs you".
5. **Claude Code only, this machine only.** No Codex, no paired servers.

## Goals

- Every agent's status readable in one glance, in a word and an Orca icon, never colour alone.
- Live: status, current step and token counters update without a refresh, within about 2 s.
- Covers the real shape: coordinator, workers, nested workers, subagents inside each session.
- Quick actions reach an agent's chat or worktree in one click.
- Cheap: an always-on panel must not make Orca slower with many sessions or large transcripts.

## Non-goals (v1)

- Ledger, cross-run history, per-day spend.
- Codex, Pi and other agents; paired Orca servers.
- Billing-accurate cost. Cost is an estimate from list prices, labelled "est.".
- Orchestration steering beyond the listed quick actions.

## Anti-goals

- A dashboard that looks impressive but cannot tell which worker is stuck.
- Polling that re-reads whole transcripts or spawns a CLI process per tick.
- Writing to any Orca database, or reading Orca's settings database.

## Approaches considered

The author handed the "how" to the designer; these are the designer's calls.

**Data source**

| | Approach | Trade-off |
|---|---|---|
| A | `orca` CLI only (as Subagent Graph) plus transcripts found by worktree path | Supported surface, but a Node start-up per call, polling, and a guessed transcript join |
| B | **Read-only SQLite reads of `orchestration.db` and `agent-session-domain.db`, incremental transcript tails, Orca host events for live state; the CLI only for actions** | Fast and exact; both databases are internal and may change between Orca versions |
| C | Claude Code hooks or OpenTelemetry into a collector | Needs setup outside Orca, token metrics carry no `agent_id` |

**Picked B.** The schema risk is contained by one thin reader per database that checks the columns it
uses at start-up and reports a precise error in the panel when they are missing ("Orca 1.4.x changed
`dispatch_contexts`; tree unavailable"). Orca has an open request for a plugin API for orchestration
data; when it lands, the reader is the only module to swap.

**Panel rendering**

| | Approach | Trade-off |
|---|---|---|
| A | Vanilla DOM | No dependency, but the river needs stable elements across updates (CSS `d` transitions), so we would hand-write a differ |
| B | **Preact + htm, vendored as one ES module file, no build step** | About 5 KB; keyed diffing keeps SVG paths alive so transitions run; matches the mockup's template + `renderVals` shape |
| C | React + Vite build | Familiar, but a build step and a bundle for one panel |

**Picked B.**

## Domain model

Pure TypeScript in `plugin/src/domain/`, no Node or Orca imports, unit-tested.

- **Run**: id, objective, coordinator (an Agent), created at, elapsed, totals (tokens by model, rate),
  `waitingCount` (agents in Needs you). The run summary each live run sends for the dropdown and the
  status bar also carries `workingCount` (agents in Working).
- **Agent**: id, kind (`coordinator | worker | subagent`), name, parent id, model, status, current
  step (one line), started at, ended at, queued for (dispatched minus created), own usage, live rate,
  last output at, and for workers: dispatch id, task title, worktree path, Orca session id.
- **Usage**: per model: input, output, cache read, cache creation. "Tokens" shown = input + output +
  cache creation (cache reads are listed separately in the detail line, they are cheap and would
  dwarf everything else). Cost = list price table per model, a small constant table in code.
- **Status** and how it is derived (first match wins):

| Status | Rule |
|---|---|
| Failed | dispatch `failed` or `circuit_broken`; for a subagent, its tool result is an error |
| Done | dispatch `completed`; subagent meta `finished: true`; a coordinator whose run has at least one task, every task terminal and no active dispatch (a run with no tasks is never Done) |
| Needs you | Orca state `blocked` (chat: permission prompt open) or `waiting` (chat: AskUserQuestion open); a pending decision gate on the agent's task; the coordinator is idle (Orca `done`) while none of its workers is live and the run has unfinished tasks |
| Blocked | an open question thread asked by this worker (`question_threads` not answered or closed); a worker whose own chat is idle while its child workers are live; the coordinator idle while its workers are live (step: "Waiting for 3 workers") |
| Quiet N min | otherwise working, but nothing appended for N min to the session's transcript **or to any of its live subagents' transcripts** (N = 3, a plugin setting). A session whose own transcript is still while a subagent writes is Working, step "Waiting for subagent <name>" (designer's call; the v3 mockup shows `api-export` Quiet next to a working subagent, which this rule overrides) |
| Working | otherwise |

**Which runs are live** (designer's call): a run is live while its coordinator session is known and
open in Orca and it has a non-terminal task or an active dispatch, or had transcript activity in the
last 60 min. A run whose coordinator id is null or stale is live from activity alone. A chat
coordinates only its current run, as Orca's `run-current` decides (`runsBoundToCoordinator`,
`run-lookup.ts`): the newest non-legacy run by rowid that names it at a current generation. Binding a
chat to a new run (`run-create`, `run-use`) leaves the older run naming it at a current generation;
the plugin treats that older run as having no coordinator session, so the chat's activity and tokens
count only for its current run.
The dropdown lists live runs, Needs-you runs first. When the active workspace has no live run, the
panel shows the live run that most recently needed the user, else the most recently active one; with
no live run at all it shows an empty state ("No live runs. Start a coordinator and its workers appear
here."). Plain Claude sessions without an orchestration run were out of scope for v1; since 1.1.2 a
plain chat that runs subagents is an ad-hoc run (see "Ad-hoc runs from a chat's subagents").

A coordinator without a session to read (a terminal coordinator, or a null or stale id) has no idle
signal. It shows Done by the rule above; Needs you only for a pending gate no worker node holds;
Blocked while it has live workers; otherwise Quiet, counted from the newest output in the run, with
step "No transcript".

Orca's states for chat sessions (source: `structured-agent-session-agent-status.ts:21-33` in
stablyai/orca at 9625a5b0236): `blocked` = permission prompt open, `waiting` = AskUserQuestion open,
`working` = running, `done` = idle, turn finished. Terminal Claude maps differently (permission →
`waiting`) but every worker in this setup is a chat. For the lead's own state use `mainAgent.state`:
the top-level state folds live subagents in (`agent-lead-status-fold.ts:24-41`).

- **Current step**: from the transcript tail: the latest tool call rendered as a short sentence
  ("Reading src/export/csv.ts", "Running pnpm test --filter export"), else the first line of the latest
  assistant text. For Needs you: the prompt or question itself.
- **Tree**: coordinator from `runs.coordinator_orca_session_id` when it is the chat's current run
  (see "Which runs are live"); workers from `dispatch_contexts`
  (parent = `creator_dispatch_id`, follow-ups folded into the dispatch they continue, a retry
  (`retry_of_dispatch_id`, `worker-start --retry-of`) folded into the attempt it replaces so a task
  shows one row with the latest attempt's status, rows whose creator
  is their own assignee ignored, as the schema comments say: such a row only maps its id to the node
  holding that session); a pending gate on a task no worker node holds is shown on the coordinator;
  subagents from
  `<transcript>/subagents/agent-*.meta.json`, nested by `toolUseId` and `spawnDepth`.

## Joining Orca sessions to Claude transcripts

Orca's session id is not Claude's session id. `agent-session-domain.db` →
`agent_session_records.record_json` → `providerHandleChain[].handle.sessionId` gives the Claude session
ids of one Orca session (a list: `/clear` starts a new transcript), and `location.workspaceId` gives the
worktree path, so the transcript is `~/.claude/projects/<encoded path>/<claudeSessionId>.jsonl`.
Verified on one worker on 2026-11-27. A worker node is one session: its root dispatch plus the
follow-ups folded into it. In the author's data (83 dispatches, 72 sessions) a session is shared only
by follow-ups, never by unrelated dispatches, so a node's usage is its whole transcript and no
per-dispatch time windows are needed. If the builder meets a session shared by two non-follow-up
dispatches, the later one becomes the node and the earlier one is shown done (designer's call).
A retry runs in a new chat: the node takes the latest attempt's chat for its step, model, state and
subagents, and adds the earlier attempts' transcript usage to its tokens, cache reads and cost; an
earlier attempt's subagents are neither shown nor counted. Until a retry is launched its dispatch has
no chat yet, so the row keeps the failed attempt's chat for its step and state. Orca lets a retry name only
its task's latest settled attempt (`task-start-claim.ts`), so a retry chain is linear.

A supported join also exists, for live sessions only: `agents.list` and `agent.status.changed` carry
Claude's `sessionId`, and the event's `paneKey` (`structured-agent-session-<orcaSessionId>:…`) carries
Orca's id. It does not cover sessions that finished before the plugin started, so the database stays
the single join path (one code path); the event pair is the replacement route if Orca changes
`agent-session-domain.db`.

## Architecture

```
plugin/                   the plugin package, what Orca installs
  orca-plugin.json        trusted-worker, main src/worker.ts, one html panel, one status bar item
  src/worker.ts           wiring only: start sources, publish snapshots, route actions
  src/sources/orchestration.ts  read-only node:sqlite reader for orchestration.db (+ schema check)
  src/sources/sessions.ts      read-only reader for agent-session-domain.db (Orca id -> Claude ids, path)
  src/sources/transcripts.ts   incremental JSONL tail per file (byte offset, partial-line buffer)
  src/sources/orca.ts          host API: agents.list + agent.status.changed
  src/domain/*.ts              Run/Agent model, status rules, usage, pricing, step text (pure)
  src/actions.ts               quick actions -> CLI calls / host calls
  src/cli.ts                   find and run the orca CLI (borrowed, screen-reader safe)
  panel/index.html, panel/app.js, panel/river.js (pure geometry), panel/vendor/preact-htm.js, panel/fonts/
```

**Update loop.**
- Databases: open read-only once; every 2 s check `PRAGMA data_version` and re-query only when it
  changed. No CLI calls for reading.
- Transcripts: `fs.watch` on the files of live agents, with a 2 s `stat` fallback; on growth read only
  the new bytes. Finished agents are read once and not watched.
- Orca state: `agent.status.changed` events, plus `agents.list` at start.
- The worker keeps the model in memory and posts one compact snapshot of the shown run (and a summary
  line per other live run) at most once per second, and only when it changed. Well under the 256 KiB
  and 200 posts per 10 s limits.
- The panel ticks clocks and the river's current locally every second; it never polls the worker.
- No hidden mode: Orca gives a plugin no signal when its panel is hidden (spike i), so the worker
  treats the panel as always visible, and each panel load asks for a fresh snapshot.

**Status bar item:** counts over every live run from each run summary's `waitingCount` and
`workingCount`: "2 need you · 5 working" ("1 needs you" for one), "1 live run" (or "3 live runs") when
nobody works or waits, "river ?" with tone `danger` when a reader reports an error; hidden when nothing
is live. Updated with `statusBar.update`; tone `warning` while something needs the user. The click runs
`orca plugin open <key> --panel river`, with the key learned from `plugin list` (spike j).

## Quick actions

| Action | Route |
|---|---|
| Open chat | No host method or CLI command focuses a chat (only `terminal.focus`, which needs a terminal). v1 shows the chat's workspace with `workspace.open`; the chat is a tab there. A precise "focus chat by Orca session id" is a feature request to Orca, filed after v1 |
| Open worktree | `workspace.open` for the worker's workspace |
| Read output | `orca orchestration worker-read --dispatch <id>`, shown in the panel; for a subagent, its transcript tail. Rendered as text, at most 64 KiB, within about 18 s; past that a worker's transcript tail is shown |
| Stop | `orca orchestration worker-stop --dispatch <id>`; confirm in the panel first; workers only |
| Retry | a message to the run's coordinator (`orca orchestration send --to run:<id>`): "Retry task <title> (dispatch <id>)"; the coordinator owns re-dispatching |
| Merge | a message to the run's coordinator: "Merge <worker> into the run branch"; the plugin never runs git writes |
| Review diff | `orca file open-changed --worktree <selector> --mode diff` (desktop only). A folder workspace (`folder:<uuid>`) is not a Git worktree and has no diff |
| Reply, coordinator idle | an inline text field; sends `orca orchestration send --to orca_session_id:<coordinator>`; it arrives as orchestration mail and wakes the chat |
| Reply, permission prompt | "Open chat" only in v1. "Deny…" with a reason (`orca orchestration deny --dispatch <id> --prompt <approvalId> --reason …`) is off until a live permission prompt confirms the approval id (spike k). No Allow: `orchestration approve` is hidden and refused unless the user turns on "Let coordinators approve worker permission prompts" |
| Reply, AskUserQuestion | "Open chat" only; the question is answered in the chat |
| Resolve, decision gate | the gate's question and options inline; `orca orchestration gate-resolve` with the picked option and `--from` = the run's coordinator handle (spike g); a chat coordinator has none, and Orca refuses one named by `orca_session_id:`, so then Open chat. The request names the gate the user saw, and a gate that changed since the panel drew it is refused (designer's call: gates are treated as the user's decisions; seen live in Task 20: refused on a chat-coordinated run, resolved on a terminal-coordinated one) |

The sender of `orchestration send` from the plugin worker: the CLI takes `--from`, falls back to
`ORCA_TERMINAL_HANDLE`, and fails with `no_active_sender_terminal` outside a terminal. Spike e settled
it: any `--from` label is accepted for a plain message. Retry, Merge and Reply send with
`--from run:<id>`, the run's own mailbox, and a subject starting `Agent River:`. Orca prints a
`[Reply: orca orchestration reply --id <msg>]` hint under every current mail except its own
`orca:items` sender, which callers may not use (`message-formatting.ts`,
`message-orca-provenance.ts`). A reply to a bare label such as `plugin:agent-river` fails with
`terminal_not_found` (`resolveBareOrchestrationRecipient`, `recipient-routing.ts`); a reply to a
`run:` sender goes to that run's mailbox with no liveness check (`resolveReplyRecipient`), which is
the coordinator's own chat; the reply comes back there as new mail with its own reply hint. So the
body ends `Sent by the user from the Agent River panel. Answer in this chat, not with orchestration
reply.` Were sending unsupported, they would fall back to "Open chat" with the
text copied to the clipboard.

## Visual design

The canvas is the spec: board "v3 · Flow, status first" for Flow and Timeline, board
"A · Runs: dropdown in title" for the header. Changes from v3: no Ledger tab; model split line; run
dropdown and "other run needs you" button. Rules from the brief stand (colour means status only,
Orca's status icons, Geist and Geist Mono shipped in the plugin, motion cheap and off under reduced
motion, collapse finished bands past about 12).

## Errors

- Schema check fails: the panel shows which table or column is missing and the Orca version; the
  status bar item shows "river ?". No crash loop.
- CLI not found: actions that need it are disabled with a tooltip naming the setting.
- A transcript that cannot be found: the agent shows "no transcript" in its meta line; tree and status
  still work.
- Every action reports success or the CLI's error text in a toast inside the panel.

## Testing

Tests where they earn their place: the status rules, the tree builder, follow-up folding, the quiet
rule with subagent activity, the incremental JSONL reader (partial lines, truncation, rotation), the
step-text formatter and the river geometry. Fixtures: small hand-written JSONL files and a SQLite file
built inside the test with only the columns we read. Run with `node --test`. No tests for wiring.
Visual check of the panel with `orca plugin shot`.

## First step: spike

The plan starts with a throwaway spike, before any real code, to confirm what no one has run yet:
an html panel with inline SVG and CSS animation renders in Orca; the worker can open both databases
read-only while Orca writes them; `agent.status.changed` reaches a plugin for chat sessions (the
source says yes); the plugin worker can find and run the CLI; `orchestration send` from the worker is
accepted and who it says sent it; `file open-changed --worktree` opens another worktree's diff;
`gate-resolve` works from the worker.

Branch point after the spike (designer's call): if live status events do not reach the plugin for
chats, poll `agents.list` every 2 s instead (same data, cheap). If the databases cannot be read while
Orca writes them, stop and come back to the design before building further: that is the core of
approach B, and falling back to CLI polling would change the update loop and the cost budget.

## Spike findings (2026-11-27)

Orca 1.4.277 on Linux, spike plugin `local.agent-river-spike` (dev folder, trusted-worker), deleted
after the run. Every action check ran inside the plugin worker (`orca plugin dev request <dir> cli`),
not from an agent shell. Throwaway run: `run_5703766fb776` ("Agent River spike (throwaway)"),
coordinated by an Orca terminal (`term_7f940282-…`), left in the database with its two probe
dispatches (`ctx_b933a0ae07df` completed, `ctx_1c8e082d8369` stopped, shown as `failed`). Checks h, j and k needed the
author, who was not available; their unconfirmed parts are listed below. Task 20 could not confirm
h, j or k either: Orca runs under Wayland, where `orca computer` sends no synthetic clicks, and no CLI
closes or reopens a chat tab or changes a chat's permission mode. They wait for the author.

- **a. Panel: pass.** `<script type="module">` with a relative ES import, `@font-face` from a local
  woff2 (`document.fonts.check` true under a family name the system does not have), the mockup's
  `draw` and `flow` keyframes on SVG paths, and a CSS `d: path(...)` transition (computed `d`
  mid-way between the two paths 400 ms in). `orca plugin shot <key> --panel spike --out <png>`
  shows the strand. Decision: Task 14 to 16 as planned (ES modules, CSS `d` transitions).
- **b. Databases read-only while Orca writes: pass.** `new DatabaseSync(path, { readOnly: true })`
  on both files, `PRAGMA data_version` plus a count every 2 s: 0 errors, no `SQLITE_BUSY`,
  `data_version` changed on most polls (in one 80 s worker lifetime: 32 changes in 40 polls of
  `agent-session-domain.db`, 3 of `orchestration.db`) and `dispatch_contexts` grew 84 → 86 while
  workers were dispatched. Decision: approach B stands.
- **c. `agent.status.changed` for chats: pass.** Payload
  `{ workspaceId: "<repoId>::<path>", workspaceListId: "identity:wt2:local:<uuid>", paneKey:
  "structured-agent-session-<orcaSessionId>:<tabId>", state, receivedAt, mainAgent: { state,
  outcome?, stateStartedAt }, sessionId, worktreeId }`. `sessionId` is Claude's session id (the
  transcript file name), `paneKey` carries Orca's session id; `worktreeId` is undocumented. The spike saw
  only `working` and `done` (see k); Task 20 saw `waiting` for a worker with an open AskUserQuestion. Decision: Task 10 listens; no `agents.list` polling.
- **d. CLI from the worker: pass.** Worker is Node `v24.22.1`, `execPath` `/opt/stably-orca/orca-ide`
  with `ELECTRON_RUN_AS_NODE`; its environment holds only `DBUS_SESSION_BUS_ADDRESS`,
  `ELECTRON_RUN_AS_NODE`, `GIT_TERMINAL_PROMPT`, `HOME`, `LANG`, `PATH`, `XDG_RUNTIME_DIR` (no
  `ORCA_*`, no `XDG_CONFIG_HOME`, no `USER`). Existing candidates: `~/.config/orca/linux-orca-cli-shim/orca`
  (a bash `exec` of the next one) and `/opt/stably-orca/resources/bin/orca-ide`; no `orca-ide` on
  `PATH`. `orchestration run-list --json` parsed in 124 ms. Decision: Task 11 list unchanged.
- **e. `orchestration send` from the worker: pass with `--from`.** Without `--from` every form fails
  with `no_active_sender_terminal`. With `--from` any label is accepted for a plain message:
  `--to run:<id> --from plugin:agent-river` stores `from_handle = "plugin:agent-river"` in the run;
  `--to orca_session_id:<chat> --from plugin:agent-river` is delivered at once and wakes the chat
  (stored with `run_id = "run_unbound"`). A message to `run:<id>` whose coordinator is a terminal is
  queued, not pushed. A message to the coordinator's own handle was re-addressed to `run:<id>` by
  Orca's routing trigger. A chat coordinator is woken by both forms: sent from a shell with no
  `ORCA_*` variables, `--to run:<id> --from plugin:agent-river` and `--to orca_session_id:<coordinator>
  --from plugin:agent-river` each arrived at once in the coordinator chat as mail from
  `plugin:agent-river`. Decision: `SEND_MODE = { supported: true, replyTo: 'orca_session_id' }`;
  Retry and Merge send `--to run:<id>`. Later, a coordinator answering that mail with the
  `reply --id` its banner offers got `terminal_not_found` (no mailbox behind `plugin:agent-river`),
  so every send now uses `--from run:<id>` (see Quick actions). Checked live on 2026-11-28 from a
  shell with no `ORCA_*` variables: `send --to=run:<id> --from=run:<id>` was accepted and arrived in
  the coordinator chat; its `reply --id` succeeded and came back into the same chat as new mail with
  its own reply hint, hence the closing sentence asking for the answer in the chat.
- **f. `file open-changed` for another worktree: pass.** With the `~/chats` folder focused,
  `file open-changed --worktree id:<repoId>::<path> --mode diff --focus --json` answered
  `{ worktree, mode, opened: [{ path, mode: "diff", staged, opened: true, kind }], skipped,
  totalChanged }` in 204 ms and switched Orca to that worktree with the diff tab open. The
  selector takes the `<repoId>::<path>` form that events carry. Decision: Review diff as planned.
- **g. `gate-resolve` from the worker: pass with the coordinator's handle.** No `--from`:
  `no_active_sender_terminal`. `--from plugin:agent-river`: `stable_pane_required`. `--from
  orca_session_id:<a chat in another run>`: `run_required`. `--from <the run's coordinator_handle>`:
  resolved. The sender must be bound to the gate's run. Task 20 tried a chat-coordinated run live:
  `--from orca_session_id:<coordinator>` is refused with `session_caller_chat_not_declarable` (a
  chat is identified only by the session id its own environment sends). Decision: Resolve passes
  `--from` = the run's `coordinator_handle`; without one (a chat coordinator, or none), Resolve
  degrades to Open chat. Task 20 resolved a gate from the panel's worker on a run coordinated by
  an Orca terminal (`Resolved: Skip`, the gate row `resolved` with that resolution). Gate `gate_f598245e48db` is left pending.
- **h. "Coordinator open in Orca" signal: partial.** `agent_session_tabs` (`tab_id`, `session_id`,
  `position`) holds one row per open chat tab, `session_id` = Orca session id. When the first probe
  worker finished and Orca closed its chat, its row disappeared within one 2 s poll; a new chat
  added its row. Reopening a closed chat by hand was not observed: the author was not available.
  Decision: keep the condition (Orca session id has a row); the activity condition covers a run
  meanwhile. Task 20 saw the open coordinator chat's row and the rows of finished workers gone; a
  reopened coordinator chat bringing its row back is still unconfirmed.
- **i. Panel visibility signal: fail.** Switching the right sidebar to Explorer or closing it
  (`commands.run` `sidebar.explorer.toggle`, `sidebar.right.toggle`) destroys the panel frame:
  no `visibilitychange`, `pagehide` or `blur` reaches the logs, and a `plugin.request` held open by
  the panel is not aborted. Showing the panel loads a new frame (new `pageshow`). Decision: the
  worker treats the panel as always visible; each panel load asks for a fresh snapshot.
- **j. Status bar click and the plugin key: partial.** The worker API has no key field
  (`Object.keys(orca)`: `api, commands, events, hooks, host, panels, storage, settings, secrets,
  grantedCapabilities, log`; same in `.orca/types/orca-worker`). The key comes from `plugin list
  --json`: the entry whose `pluginKey` ends in `.<id>` (`local.<id>` for a dev folder). `plugin open
  <key> --panel spike --json` run from the worker answered `{ pluginKey, kind: "panel", panelId,
  title }` in 191 ms and showed the panel, also after the sidebar was switched away or closed. The
  click on the status bar item itself was not confirmed by the author. Decision: the status bar
  command runs `plugin open <key> --panel river` with the key from `plugin list`. The click itself
  is still unconfirmed (Task 20 had no way to click on Wayland).
- **k. Approval id for Deny: not run.** Orca launches Claude workers in bypass mode (a probe worker
  ran `touch` outside the repo with no prompt), neither `worker-start` nor `agent launch` takes a
  permission mode, and the author was not available to switch a worker chat to Default. The database
  holds no `msg_stop_%` message at all, so the payload shape is unverified. By g, `deny` will need
  `--from` = the run's coordinator handle. Decision: Deny degrades to Open chat (branch point) until
  a live prompt confirms `approval.approvalId`, `approval.state`, `approval.worker.dispatchId` and
  the `deny` call. In Task 20 bypass-mode workers got no prompt from a Write into `.claude/`, from a
  project `ask` rule on `Bash(date)`, or from a PreToolUse hook answering `permissionDecision:
  "ask"` (the hook ran; the transcript records `permissionMode: bypassPermissions`). The
  database still holds no `msg_stop_` message.
- **l. `agents.list` covers chats: pass.** `workspace.list` (37 rows, ids `identity:wt2:local:<uuid>`),
  then `agents.list({ workspaceId })` per row returns chats as `{ terminalId: null, title: null,
  agent: "claude", state, stateStartedAt, sessionId, task: { title } | null }`. `sessionId` is
  Claude's id; there is no Orca session id or `paneKey`, so a seed row joins through
  `providerHandleChain`. Decision: Task 10 seeds from `agents.list` as planned.
- **m. Transcript folder encoding: pass.** `path.replace(/[^A-Za-z0-9]/g, '-')` matches
  `~/.claude/projects` for paths with dots (`/home/amsi/src/github.com/...` →
  `-home-amsi-src-github-com-...`) and for `/.claude/worktrees/` (`--claude-worktrees-`). The
  longest folder seen is 111 characters, so the long-path rule was not exercised. Decision:
  `encodeProjectDir` as planned.

## Left to the builder

File-level layout inside the modules above, the exact JSONL parsing details, the snapshot format, the
price table values, and copy for errors and toasts.

Decided by the plan (`docs/superpowers/plans/2026-11-27-agent-river-v1.md`, "Choices where the
design was open"), as v1 builds them:

- The Testing section lists "usage attribution by time window"; the Joining section says no
  per-dispatch windows are needed. No time windows; the shared-session rule (later dispatch is the
  node, earlier is Done) is tested instead.
- "Collapse finished bands past about 12" is the mockup's `Collapse done` toggle, on by default, not
  an automatic collapse at a count.
- Needs-you card buttons follow the action table, not the mockup's Reply and Open chat pair:
  permission prompt and question: Open chat; gate: its options; idle coordinator: inline reply. The
  plan's Deny on the permission card is off in v1 (spike k).
- Row word for Quiet is `Quiet 7m` as in the mockup (sidebar width); the coordinator's kind label is
  `coordinator` as in the design, not the mockup's `session`.
- Names: worker = task title (`task_title`, else `display_name`), else dispatch id; subagent =
  `meta.description`, else `meta.agentType`; coordinator = `Coordinator`; run title = objective.
- "Coordinator open in Orca" = a row in `agent_session_tabs` (spike check h).
- Deny's approval id is planned to come from open `msg_stop_` approval messages, as Orca's own crew
  query reads them; unverified, since no such message exists yet (spike check k).
- Status bar click runs `orca plugin open <key> --panel river` (spike check j); `sidebar.right.toggle`
  only toggles the sidebar.
- Live rate = shown tokens of the last 120 s, per minute. Runs older than 48 h with nothing active are
  not read.
- CLI discovery and actions (Task 11) come before worker wiring (Task 12), because the worker
  imports them.
- Spike checks h to m are additions to the design's list, needed by the choices above.
- Nested workers, failures and decision gates do not exist in the author's current data; they are
  covered by fixtures, and only Task 20 checks nesting live.

Decided during the build:

- Liveness: (coordinator session known, open in Orca, and the run has open work) or transcript
  activity in the last 60 min. A run whose coordinator id is null or stale is live from activity
  alone.
- A coordinator without a session shows Done, Blocked (waiting for its workers), or Quiet counted
  from the run's newest output with step "No transcript"; it shows Needs you only for a gate no
  worker holds.
- A pending gate on a task no worker node holds is shown on the coordinator.
- A pending gate on the task of a worker whose dispatch ended (stopped, failed or completed) shows
  Needs you on that worker's row, ahead of Failed and Done. Orca refuses `gate-create` while the
  task's worker is active (`task_not_startable`, seen live on 2026-11-28), so a gate on a worker's
  task always arrives after its dispatch ended; ranked below Failed and Done it was shown nowhere.
- A run with no tasks is never Done.
- A self-dispatch row (creator equal to assignee) is never a nesting parent; it only maps its
  dispatch id to the node holding that session.
- An action request carries `gateId`; a gate that changed since the panel drew it is refused.
- Pricing: one row per model family at its newest model's list price, Fable its own family; the cost
  is null when any family in the usage has no price, and is always labelled `est.`.
- Read output renders `worker-read` messages and transcript tails as text, at most 64 KiB, within
  about 18 s (10 s of paging plus the last CLI call's 8 s timeout).

## Ad-hoc runs from worktree lineage (2026-11-28)

Status: approved by the coordinator on 2026-11-28 (the CLI read, session-level dedup with the
coordinator's worktree kept, chats only, no Send) and built: `plugin/src/domain/adhoc.ts` (members, dedup,
lineage tree), `buildSessionTree` in `plugin/src/domain/tree.ts`, `plugin/src/sources/lineage.ts` (the CLI
listing), the session kind in `plugin/src/domain/status.ts` and `plugin/src/domain/runs.ts`.

Agents started with `orca agent launch` or `worktree create --agent`, without orchestration, have no
run row, and `agent_session_records` has no parent or launcher field. The only link between them is
worktree lineage (`--parent-worktree`, the "N children" in Orca's sidebar). An ad-hoc run is a
pseudo-run built from that lineage.

**Source.** The host API does not carry the parent: `workspace.list` rows are `id, kind, name,
project, projectId, path, branch, hostId, status` (`plugin-host-api-workspace-methods.ts:65-91` in
stablyai/orca at 9625a5b0236), and `workspace.changed` carries only the focused workspace id. Orca
stores lineage in its profile store (`worktreeLineageById`, `profile-save-domains.ts:13`, saved to
`orca-data.json` / `profile-state.db`), which the plugin does not read. The supported route is the
CLI: `orca worktree list --json --limit=10000` (the default limit is 200; runtime method `worktree.list`,
`worktree-catalog-methods.ts:59-74`) returns each worktree with `parentWorktreeId`,
`childWorktreeIds` and `lineage` (`runtime-worktree-contracts.ts:214-222`), projected from the
stored lineage by `projectResolvedWorktreeLineage` (`resolved-worktree-lineage.ts:105-153`).
`lineage` carries `origin`, `orchestrationRunId`, `taskId` and `createdByTerminalHandle`
(`lineage-types.ts:38-50`); `createdByTerminalHandle` is set only when the creating terminal was
resolved (`runtime-worktree-lineage-resolution.ts:251-253`). Checked live on 2026-11-28: 38 rows in
146 ms, also with an empty environment (`env -i`); row `id` equals `location.workspaceId` of
`agent_session_records` for every live chat; `brainstorm-v1 -> agent-river-v1 -> ar11-*` reads back
as recorded, the `ar11-*` rows with `origin: orchestration` and `orchestrationRunId`.

This is the only CLI call used for reading data; the plugin still reads no other file under
`~/.config/orca`. It runs at start, every 30 s, and when a chat
appears whose `workspaceId` the last good listing was not asked about (at most once per 5 s); 150 ms
each. A worktree that listing lacked (deleted, its tab still open) waits for the 30 s pace, so it
does not keep the CLI running every 5 s (`lineageWait` in `plugin/src/sources/lineage.ts`). On an error the
last listing stays, the worker logs it and keeps the 30 s pace until a listing succeeds; a `truncated` listing is used as it is.
Without a CLI there are no ad-hoc runs and nothing else changes. Folder parents (`workspaceLineage`)
and parents in another Orca store (`crossStoreParent`) are left out.

**Members.** A member is a Claude chat session (`agent_session_records`) whose chat is open (a row
in `agent_session_tabs`), which has at least one Claude session id (a chat of another provider, or
one not recorded yet, has no transcript or state and would keep its parent Blocked), and which no
live run uses as its coordinator or as a dispatch assignee.
Chats only in this version: a terminal agent has no session record, so the plugin has no Orca
session id, no open-tab signal and no worktree for it from its databases; terminal agents are left
out.

**Dedup against orchestration runs.** A worktree is cut out of the lineage when its `lineage` names
a live run's `orchestrationRunId`, or when it holds the assignee session of a dispatch in a live run (a
self-dispatch row, creator equal to assignee, cuts nothing). When the focused worktree is both a
run coordinator's and an ad-hoc run's top, the orchestration run is shown. A cut
worktree's sessions are never members, and lineage edges through it are not followed: its
children start their own trees. The coordinator's worktree is not cut; the coordinator session is
excluded as a session, so another chat in the same worktree can still be a member. Every session
therefore sits in at most one run or pseudo-run. Tested: a run coordinator's worktree that also
holds an unrelated chat.

**Tree.** Walk up `parentWorktreeId` from each member's worktree through worktrees that are not cut;
the highest worktree on that path holding a member is the top. One pseudo-run per top that has at
least one member below it. Root: in the top worktree, the session named by a child's
`createdByTerminalHandle` (`orca_session_id:<id>`) when there is one, else the open session with the
oldest `createdAt` in its session record. Other sessions in the top worktree cannot be linked and are left out. Every
member in a descendant worktree is a branch under the root session of the nearest ancestor
worktree holding a member (chosen the same way); a worktree without members in between is skipped.
Subagents nest under their session as in runs.

**Liveness.** A pseudo-run is live while its root and at least one branch are members (chat open),
and some member is `working`, `blocked` or `waiting` in Orca or wrote its transcript in the last
60 min. So idle chats left open do not keep it in the dropdown. Transcripts are read only for
the members of a live pseudo-run, so before they are read a recent write is told by the transcript
file's modification time (`transcriptSessions` in `plugin/src/domain/runs.ts`, which also names every
run's chats).

**Status.** The run rules, with the session in the worker's place: Needs you for Orca `blocked` or
`waiting`; Blocked ("Waiting for N sessions") when idle while a descendant is live; Done when idle
with nothing live below; Quiet and Working from the transcript as now. No tasks, gates or
questions.

**Ids and view.** Run id `adhoc:<top worktree id>`, stable while the top worktree exists. Agent ids
`o:<orcaSessionId>` with kind `session`; subagents keep `s:<agentId>`. Name: the worktree's
`displayName`, else the chat's `conversationName`. Run title: the top worktree's name, else the
root chat's title. Session start: the record's `createdAt`. The ad-hoc run is built on a stand-in
run row whose coordinator is the root session, so focusing the top worktree shows it. `RunView` and `RunSummary` carry
`adhoc: true`; the dropdown shows an `ad-hoc` mark after the title. Totals, model split, Timeline
and the status bar count pseudo-runs like runs.

**Actions.** Open chat (`workspace.open` with the session's workspace) and Read output (transcript
tail). The snapshot's run view carries them as `allowedActions` (`ADHOC_ACTIONS` in
`plugin/src/domain/adhoc.ts`, null for an orchestration run); the panel offers only these two, and the
worker refuses the rest for an ad-hoc run: no Send or Reply, no Open worktree, Stop, Retry, Merge, Review diff, Resolve
or Deny.

Only live runs count (decided by the coordinator on 2026-11-28): a run that is not live is not
shown, so its coordinator and workers may be ad-hoc members or roots and its worktrees are not cut.
Tested: a session that coordinated an ended run roots an ad-hoc run.

**Live check, 2026-11-28.** `adhocRuns`, run outside the plugin over the live CLI listing (39
worktrees) and both databases (13 runs read, 97 sessions), first counted every read run and found
no ad-hoc run on the author's chain: the other chat in agent-river-v1, `e161828c`, coordinated the
ended run `run_47f05dedb05a`. Run again with only `run_ce879f4d1906` live, it finds one ad-hoc run:
root `30dc69e9` (brainstorm-v1), branch `e161828c` (agent-river-v1); `e449f9b5` and the `ar11-*`
worktrees stay in the live run. Whether it shows depends on the activity rule. Not checked in the
loaded plugin.

## Ad-hoc runs from a chat's subagents (2026-11-28, 1.1.2)

Status: decided by the author (variant A) and built: `subagentRuns`, `subagentHolds` and
`runSessions` in `plugin/src/domain/adhoc.ts`, `liveRuns` in `plugin/src/domain/runs.ts`,
`SubagentLister` in `plugin/src/sources/transcripts.ts`.

A plain Claude chat that runs subagents (Agent or Task tool), with no orchestration run and no child
worktrees, was in no run. Such a chat is now an ad-hoc run of one session.

**Members and tree.** An open Claude chat (a row in `agent_session_tabs`, at least one Claude session
id) that some subagent holds. Root: the chat, named and titled by its `conversationName`; branches:
its subagents, nested by `buildSessionTree` as in the other runs. Any workspace counts, a folder
workspace too, and no CLI or lineage is needed. Run id `adhoc:session:<orcaSessionId>`, since many
chats share one folder workspace. `RunView.adhoc` is true, so the dropdown marks it `ad-hoc`;
actions are `ADHOC_ACTIONS` (Open chat, Read output).

**Liveness.** A subagent holds its chat while it runs and for `subagentRunMinutes` (setting,
default 10) after it finished; its end is its transcript's mtime. Some metas never say `finished`:
on 2026-11-28, 28 of the 246 under the author's `~/.claude/projects`, their transcripts ending
mid-turn, as after an interrupted or killed session. So an unfinished meta holds only while its
transcript was written in the last 60 minutes (`ACTIVITY_WINDOW_MS`). The run is live exactly while some subagent holds the chat;
the chat's own writes do not extend it. Status follows the session rules: an idle chat with a
running subagent is Working ("Waiting for subagent <name>") or Quiet; idle in the tail it is Done.

**Dedup.** A session that a live orchestration run uses as coordinator or assignee
(`runSessions`), or that is a member of any lineage ad-hoc run (live or not), is not made a subagent
run. A lineage member's held subagents make its lineage run live instead (`isAdhocLive`), so a
lineage root with subagents stays one run and a chat does not switch between run ids when its
transcripts start being read.

**Cost.** `SubagentMeta.lastWriteAt` is the subagent transcript's mtime. Every 2 s the worker
lists `subagents/` for every open Claude chat through `SubagentLister`: one stat of the folder when
its mtime is unchanged, plus a stat of each finished subagent's `.meta.json`; otherwise a `readdir`,
the `.meta.json` of every subagent that is running or whose meta moved, and a stat of its `.jsonl`.
A finished meta is read again when it moves because Claude Code rewrites it in place, without
`finished`, when the subagent is resumed (SendMessage); checked live on 2026-11-28. No transcript is
parsed until the chat is a live run (`transcriptSessions`). A session holding a running subagent
is active, so its main and subagent transcripts are watched while the chat itself idles (background
subagents).

**Live check, 2026-11-28.** Worktree plugin dev-loaded, `river.snapshot` over `plugin dev request`:
the iDoklad chat (`ad3d81e9-fb78-43be-b39d-dd8c06425e4f`, workspace `969a28d7-…::/home/amsi/chats`, no lineage children)
showed as `adhoc:session:ad3d81e9-…` titled by its chat, with two running and three finished
subagents. The building chat, a member of the brainstorm-v1 lineage run, got no run of its own;
its running subagent nested under it in the lineage run.
