# Agent River v1.1: Flow dock

The Flow tab leaves empty space under the tree when a run has few agents. A dock pinned to the
bottom of the Flow tab uses it. The author picked variant A: one dock whose content follows the
selection.

## What it shows

**An agent is selected** (the focused row, the same state as "Focus this branch"; the top row too):

- A header line: name, status word, model, tokens.
- The agent's last 5 to 8 steps from its Claude transcript, newest last, each with a relative time
  (`12s`, `4m`, `1h`):
  - a tool call with a short argument: `Bash pnpm test --filter export`, `Edit src/export/csv.ts`,
    `Read README.md`, `Agent api-export`; the argument is cut to one line;
  - an assistant text snippet, first line, cut to one line;
  - a tool error, the first line of the tool result, marked as an error.
- The actions that node already has in its row, as the same buttons.

An agent without a transcript shows the header and `no transcript`.

**Nothing is selected:** a run activity feed with the last 10 events of the shown run, newest
first, each with a relative time:

| Event | From |
|---|---|
| dispatched `<worker>` | a dispatch's `dispatched_at` (else `created_at`) |
| `<worker>` done | a completed dispatch's `completed_at` |
| `<worker>` failed | a failed or circuit-broken dispatch's `completed_at` |
| `<agent>` needs you | the agent's `waitingSince` |
| gate opened / resolved | the gate's created and resolved times, when the table has them |
| `<agent>` went quiet | `lastOutputAt + quietMinutes` for an agent shown Quiet |

The feed is derived in the domain from the rows the worker already reads; it adds no source.

## Layout

The dock takes the space the tree leaves free, pinned to the bottom of the Flow tab. When the tree
needs the space (the dock would get less than its minimum height of about five lines), the dock
collapses to its one-line header, and a toggle on that header expands it again over the tree's
lower part. Expanding is the user's choice and holds until the selection changes or the panel
reloads. Colours, borders, radius and fonts come from the panel's theme tokens.

## Data

- Steps: the panel sends `river.agentSteps` (`{ runId, agentId }`) when the selection changes, and
  again when a new snapshot shows that agent's `lastOutputAt` changed, at most once every 2 s. The
  worker reads only that agent's transcript tail with a byte cap (growing from 64 KiB to
  256 KiB, and 1 MiB when that holds no step, see "As built"; the same `tailText` that Read output uses) and returns `{ steps: [{ at, kind: 'tool' | 'text' | 'error', text }] }`. It
  never parses other transcripts for this. The panel still never polls.
- Feed: computed by the worker into the snapshot's run view (`activity`, at most 10 entries), so
  the panel only renders it.
- Parsing transcript lines into steps and building the feed are pure functions in `plugin/src/domain/`,
  with tests.

## As built

- Every row can be selected, the top row (the coordinator, or an ad-hoc run's first chat) too:
  clicking a row selects it, clicking it again clears the selection. The top row's branch is the
  whole run, so selecting it dims nothing.
- Steps: up to 8, newest last. A tool step is the tool's name and its argument (`callStep` in
  `plugin/src/domain/steps.ts`, sharing the argument rules with the row's step text); an MCP tool shows as
  `<server> <tool>`. An error step is the result's first line, without Claude Code's
  `<tool_use_error>` tags, marked `error`. The panel asks at once on a selection change and throttles
  only the asks a new `lastOutputAt` triggers (one immediately, then at most one per 2 s, trailing).
  An agent without a transcript is not asked for. Tool results and thinking fill most of a
  transcript's bytes, so a 64 KiB tail held only 3 or 4 steps for most of the 40 newest local
  transcripts. The worker therefore reads the tail in windows of 64, 128 and 256 KiB
  (`stepsFromTail` in `plugin/src/domain/transcript.ts`) and stops at the first that holds 8 steps; 256 KiB
  is the last window, and gave 8 steps for 26 of those 40. Past it the dock shows fewer. When the
  256 KiB window holds no step at all, typically because the newest line (a large tool result) is
  longer than the window and so no whole line fits, the tail is read once more up to 1 MiB, the
  hard cap. A transcript with no step within 1 MiB shows `No recent steps.`
- Gate times are read only when `decision_gates` has `created_at` and `resolved_at`; without them the
  table still reads and the feed has no gate events. A timed-out gate adds only its opening.
- "went quiet" is `lastOutputAt + quietMinutes` of the agent's own transcript; an agent kept Quiet
  by a subagent's later output, or a coordinator with no transcript, gets no such event.
- A feed line names its agent; clicking it selects that agent. A dispatch that no row folds (a self-dispatch) gives no event.
- The minimum room is about 150 px: the header, four list lines and the action row. The action row
  stays below the scrolling list, and the step list opens scrolled to its newest end.
- An open Read output block counts as part of the tree's height, so opening one on a low row can
  fold the dock. Opening one from an unfolded dock folds it, since the block shows under its row.
- Unfolded over the tree, the dock is at most 70 % of the Flow tab high and scrolls inside.
