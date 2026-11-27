# Prior art (November 2026)

Star counts and maturity were read from page summaries, not verified.

## Session and subagent tree viewers

- agent-tree (SeanoChang), https://github.com/SeanoChang/agent-tree. Claude Code side-pane mod: tree of session, runs and agents with tokens and time per agent, a timeline with critical path, history of 150 runs. Source: hook events.
- agentree-statusline (nhooey), https://github.com/nhooey/agentree-statusline. Tree above the prompt; per-subagent tokens in/out, estimated cost, cache hit rate.
- Claude-agent-viewer / agentview (damir-tahirovic), https://github.com/damir-tahirovic/Claude-agent-viewer. Live TUI, tree and graph modes, reads `~/.claude/projects` read-only.
- subagents-visualization (Zonathrope), https://github.com/Zonathrope/subagents-visualization. Tauri app, live React Flow graph of sessions, jobs and nested subagents, warns when agents edit the same file.
- claude-code-hooks-multi-agent-observability (disler), https://github.com/disler/claude-code-hooks-multi-agent-observability. Hook events to a Bun server and Vue dashboard with swim lanes; no tokens.
- ccusage, https://github.com/ryoppippi/ccusage. Usage by day, session, project and model; no per-subagent split.
- Phoenix coding-agent tracing, https://arize.com/docs/phoenix/integrations/coding-agents/claude-code. Subagent spans nested under turns with token cost; needs a backend.
- Claude Code OpenTelemetry, https://code.claude.com/docs/en/monitoring-usage. Events carry `agent_id` and `parent_agent_id`; token metrics do not carry `agent_id`.

Gap: none of them joins Orca workers across worktrees, nested workers and in-session subagents into one tree with token totals.

## Supervision ideas from parallel-agent tools

- Conductor (https://www.conductor.build/workflows): one card per agent with in-app diff review and merge.
- Crystal / Nimbalyst: review queue of agent diffs, a commit per iteration.
- Vibe Kanban: each card is a worktree and its status.
- Claude Code agent teams (https://code.claude.com/docs/en/agent-teams): lead plus teammates that message each other.
- Hooks worth using: `Notification` (`permission_prompt`, `idle_prompt`, `agent_needs_input`), `SubagentStop`, `TeammateIdle`, `WorktreeCreate` (https://code.claude.com/docs/en/hooks).
