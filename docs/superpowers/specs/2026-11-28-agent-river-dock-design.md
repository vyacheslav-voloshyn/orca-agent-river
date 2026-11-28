# Agent River v1.1: Flow dock

The Flow tab leaves empty space under the tree when a run has few agents. A dock pinned to the
bottom of the Flow tab uses it. The author picked variant A: one dock whose content follows the
selection.

## What it shows

**An agent is selected** (the focused row, the same state as "Focus this branch"):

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
  worker reads only that agent's transcript tail with a byte cap (64 KiB, the same `tailText` that
  Read output uses) and returns `{ steps: [{ at, kind: 'tool' | 'text' | 'error', text }] }`. It
  never parses other transcripts for this. The panel still never polls.
- Feed: computed by the worker into the snapshot's run view (`activity`, at most 10 entries), so
  the panel only renders it.
- Parsing transcript lines into steps and building the feed are pure functions in `src/domain/`,
  with tests.
