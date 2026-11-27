# Product

<!-- impeccable:product-schema 1 -->

## Platform

web (an Orca ADE plugin panel: an html panel (Preact + htm, inline SVG) plus a Node trusted worker, rendered in Orca's right sidebar, about 320-420 px wide, dark desktop app on Linux/Hyprland)

## Users and job

One developer who runs coding agents in parallel: a coordinator Claude Code session splits work into small tasks, dispatches Orca workers into separate git worktrees, workers may dispatch their own workers, and every session can spawn subagents (often Haiku for search). The panel lets them see that work as it happens: who sent which task to whom, what each agent is doing now, how long each task has run, how many tokens each part burns, and which worker is blocked waiting for them.

## Usage

Both ambient and focused: usually docked as a compact strip glanced at while working in a terminal, expanded to inspect a run. First-second priority is the flow of work (dispatches and what is moving now); waiting-for-you and token spend come next.

## Data the product really has

Orca orchestration.db (runs, tasks with parent ids, dispatches creator -> assignee, status, timestamps, messages, decision gates); Claude Code transcripts (session jsonl, subagents/agent-*.jsonl with meta toolUseId linking to the parent tool call, per-message usage: input, output, cache read, cache creation, model); Orca events agent.status.changed (working, blocked, waiting, done) and agent.tool.before/after hooks. Cost is an estimate from list prices, never billed truth.

## Constraints

- Lives beside Orca's own UI; may have its own character but must stay calm next to it and readable at sidebar width.
- Motion must stay cheap (many live nodes, always-on panel) and respect reduced motion.
- Demonstration data in mockups is synthetic.
