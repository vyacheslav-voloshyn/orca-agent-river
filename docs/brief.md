# Brief

## What we want

An Orca plugin that shows, in Orca's right sidebar, how one orchestrating agent session is working right now:

- the tree of work: the coordinator session, the Orca workers it dispatched (each in its own git worktree), workers that dispatched their own workers, and the subagents inside each session;
- for every agent: its status, what it is doing at this moment, how long it has been running, how many tokens it has used and how fast;
- which agent needs an answer from the user, which one has gone quiet, which one failed;
- quick actions per agent: open its chat, open its worktree, read output, reply, stop, retry, review the diff;
- over time: a timeline of the run and a ledger of where tokens went (per task, per model, per day).

## Why

The user works with one coordinator session that splits work into small tasks and spawns many workers and subagents in parallel. Today there is no single place that shows who sent what to whom, which worker is actually working and which one is stuck or waiting. Token spend per worker and per subagent is invisible.

## Who and how

One developer on Linux (Omarchy, Hyprland) using Orca with Claude Code. The panel is used both ways: docked and glanced at while working in a terminal, and opened to inspect a run. The first thing it must answer is the flow of work: what is moving and who is waiting.

## Goals

- Status of every agent readable in one glance, in words and icons, not only colour.
- Live: status, current step and token counters update without a refresh.
- Works for the real orchestration the user runs: coordinator, workers, nested workers, subagents.
- Quick actions reach the agent's chat or worktree in one click.

## Non-goals for the first version

- Codex and other agents (Claude Code only).
- Billing-accurate cost. Cost is an estimate from list prices and is labelled as such.
- Editing or steering orchestration beyond reply, stop and retry.

## Anti-goals

- A dashboard that looks impressive but cannot tell which worker is stuck.
- Polling that makes Orca slower with many sessions or large transcripts.
- Reading or writing Orca's settings database.

## Design

The chosen mockup is `docs/design/mockups/Flow.dc.html` (board "v3 · Flow, status first", with Flow, Timeline and Ledger tabs). v1 drops the Ledger tab and takes its header from `RunsDropdown.dc.html` (board "v4 · A · Runs: dropdown in title"; `RunsChips` and `RunsStacked` are the rejected variants). Decisions are in `docs/superpowers/specs/2026-11-27-agent-river-v1-design.md`. The other mockups are earlier rounds kept for reference: `Main`, `Timeline`, `Stats` (v1, plain tree), `River`, `Strip`, `Ledger` (v2, first token-river round). The design direction ("token river") is in `docs/design/direction.md`; product context for design work is in `PRODUCT.md`.

Live canvas with all rounds: https://claude.ai/artifact/6wdtoMZUjj6PUsidEncf3X

The mockups are Design Component pages (`.dc.html`) from that canvas. They load `./support.js` from the canvas runtime and do not run as standalone HTML. Treat them as a visual and behavioural spec.

Key design rules from the rounds of feedback:

- Colour means status only: working glacier `#63B6CC`, needs you saffron `#F2C14E`, quiet ochre `#E39257`, blocked lilac `#B49AE0`, done sage `#8FB98A`, failed vermilion `#E5534B`. Model is shown as text.
- Status icons are the ones Orca uses (`src/renderer/src/components/agent/status/AgentStateDot.tsx`, lucide 0.577).
- Every row: icon, name, status word right-aligned; current step; meta line (kind, model, tokens, rate, time).
- "Quiet N min": working but no transcript output for N minutes. This answers "which worker is not actually working".
- Strand width is tokens, a moving current inside a strand means the agent is producing tokens now.
- Geist and Geist Mono; tabular numbers; all motion respects reduced motion.

## What we already know

### Plugin platform (Orca 1.4.277)

- `orca plugin create <dir> --template worker-panel` scaffolds a right-sidebar panel plus a `trusted-worker` main. Other templates: `panel` and `editor` (sandboxed frame), `components`, `hook`.
- A `trusted-worker` runs as a separate Node.js 24 process with the user's access. A throwaway spike confirmed it can import `node:fs`, `node:sqlite` and `node:child_process`, and read `~/.config/orca/orchestration.db` and `~/.claude/projects`.
- `"ui": "components"` panels are built only from Orca's declarative components (Stack, Row, Text, Badge, Button, Tree, Table, Progress, Spinner, Tabs and similar). No custom SVG or CSS animation there.
- `"ui": "html"` (the default) is an isolated webview: inline SVG, CSS keyframes and `requestAnimationFrame` work, network is denied, so fonts (Geist, OFL) must ship inside the plugin. One plugin can pair an html panel with a `trusted-worker` main; the frame talks to the worker through `orca.plugin.request` / `orca.plugin.on`, the worker answers with `orca.panels.handle` / `orca.panels.post`. Example: `examples/plugins/hello-orca` in the Orca repo. Details in `docs/research/orca-plugins.md`.
- There is no host method to stop an agent; reply goes through `terminal.sendText` (`terminal:send`), stop and retry through the `orca` CLI.
- Host API relevant to us: `agent.listSessions` (needs the `history:read` capability; returns sessionId, agent, title, workspaceId, branch, messageCount, totalTokens, running), event `agent.status.changed` (working, blocked, waiting, done, with sessionId), `workspace.created/removed/changed`, hooks `agent.tool.before/after` and `agent.prompt.before` (has `inputKind: "orchestration"`), `terminal.focus`, workspace show.
- Dev loop: `orca plugin dev load|watch|reload|request|emit|unload`, `orca plugin test`, `orca plugin check`, `orca plugin shot` (PNG of a panel as Orca draws it). Loading code needs `--approve <fingerprint>`.
- Run the Orca CLI by full path (`$ORCA_CLI_COMMAND`). A bare `orca` on Linux outside Orca's terminals starts the GNOME screen reader.

### Data sources

- `~/.config/orca/orchestration.db` (SQLite, internal and undocumented, may change between Orca versions): `runs` (objective, coordinator_orca_session_id), `tasks` (parent_id, run_id, status, deps, task_title), `dispatch_contexts` (creator_orca_session_id, assignee_orca_session_id, depth, status, dispatched_at), `worker_dispatches`, `messages`, `decision_gates`.
- Claude Code transcripts: `~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl`; subagents in `<sessionId>/subagents/agent-<id>.jsonl` with `agent-<id>.meta.json` (`agentType`, `description`, `toolUseId`, `spawnDepth`). `toolUseId` matches the `tool_use` id in the parent transcript. Tokens: `message.usage` (`input_tokens`, `output_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`) and `message.model` on assistant lines.
- Claude Code OpenTelemetry events carry `agent_id` and `parent_agent_id`; metrics do not. Not used yet.
- The author's local `claude-tree` script (Python, about 360 lines, not published) already renders a live tree of one session (main model, advisor calls, subagents) from transcripts, re-parsing only on mtime change. Its parsing logic is the starting point for the worker.

### Prior art (from research, November 2026)

The closest existing work is the community Orca plugin `chandraliuswanto/orca-subagent-graph`: an html panel plus a trusted worker that polls the `orca` CLI and posts graph updates. Study it first and decide whether to build on it, contribute to it, or differ from it on purpose. Outside Orca, several young tools draw a session tree with per-agent tokens (agent-tree, agentree-statusline, agentview, subagents-visualization); none covers Orca workers across worktrees in one view. ccusage does not split by subagent. Phoenix and Langfuse need a backend. See `docs/research/prior-art.md`.

## Open questions and risks

Answered by the spike and v1; details in "Spike findings (2026-11-27)" of
`docs/superpowers/specs/2026-11-27-agent-river-v1-design.md`.

1. Nothing has been rendered in a live Orca yet. Answered by spike check a: an html panel with inline SVG, CSS animation and a local font renders, and `orca plugin shot` captures it.
2. Does Orca's session id match Claude's session id? No; the join goes through `agent-session-domain.db` (design, "Joining Orca sessions to Claude transcripts"; spike checks c and l show the host events carry Claude's id).
3. The orchestration.db schema is internal. v1 has one read-only reader per database that checks the columns it uses at start and reports a missing one in the panel (design, "Errors"); spike check b confirmed both databases read cleanly while Orca writes them.
4. Transcripts can be large. v1 reads them incrementally from the last byte offset and watches only live agents (design, "Update loop").
5. Reply, stop and retry go through `orca orchestration` commands. Spike checks e and g settle the sender (`--from`); Deny stays off until a live permission prompt confirms it (check k); Stop has no spike check of its own and is confirmed live in Task 20.
