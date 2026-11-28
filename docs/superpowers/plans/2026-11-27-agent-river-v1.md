# Agent River v1 Implementation Plan

Status: approved by the author on 2026-11-27.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An Orca plugin that shows, in the right sidebar, every live Claude Code orchestration run as a live tree of coordinator, workers and subagents, with status, current step, tokens and quick actions per agent.

**Architecture:** A `trusted-worker` (Node 24, TypeScript run by type stripping) reads `orchestration.db` and `agent-session-domain.db` read-only, tails Claude transcripts incrementally and listens to Orca agent events. A pure domain layer turns those rows into one snapshot, which the worker posts to an html panel (Preact + htm, vendored) at most once per second. The `orca` CLI is used only for actions.

**Tech Stack:** Node 24 (`node:sqlite`, `node:fs`, `node:child_process`, `node --test`), TypeScript with erasable syntax only, Preact + htm standalone ES module, inline SVG with CSS animation, Geist and Geist Mono woff2.

**Spec:** `docs/superpowers/specs/2026-11-27-agent-river-v1-design.md` (source of truth). Visual and behavioural spec: `docs/design/mockups/Flow.dc.html` and `docs/design/mockups/RunsDropdown.dc.html` (Flow plus the run dropdown header, minus Ledger). Background: `docs/brief.md`, `docs/research/orca-plugins.md`, `PRODUCT.md`.

**Reference code (MIT, borrowed from):** `chandraliuswanto/orca-subagent-graph` 0.4.2: `src/cli.ts` (CLI discovery and `run`), `src/model.ts` (`buildRuns`, `toMs`, follow-up folding), `src/worker.ts` (publish loop, status bar updates). Read with `gh api repos/chandraliuswanto/orca-subagent-graph/contents/<path> -H 'Accept: application/vnd.github.raw'`. Orca plugin API: `/home/amsi/src/github.com/stablyai/orca/docs/reference/plugin-host-api.md`, `plugin-authoring.md`, `plugin-manifest.md`, `plugin-isolated-frames.md`.

**Branch:** implementation runs on `vyacheslav-voloshyn/agent-river-v1`, cut from the branch that holds the approved design and this plan. The repo uses plain branch names; no ticket prefix.

## Global Constraints

- Orca 1.4.277 on Linux. Plugin worker runs Node 24; tests run with the system `node` (`node --test`), no build step, no `npm install`, no runtime dependencies.
- TypeScript is run directly by Node type stripping: erasable syntax only (no `enum`, `namespace`, parameter properties), relative imports carry the `.ts` extension, type-only imports use `import type`.
- Panel code is plain ES modules (`.js`), since the frame cannot strip types.
- Never write to any Orca database. Open only `~/.config/orca/orchestration.db` and `~/.config/orca/agent-session-domain.db`, read-only. Never read Orca's settings database or any other file under `~/.config/orca`.
- No CLI calls for reading data. The CLI is used for actions and for opening the panel only.
- Never run a bare `orca`; on Linux it is the GNOME screen reader. CLI discovery never returns `/usr/bin/orca` or a PATH lookup of `orca`.
- In commands below, `orca` stands for `/home/amsi/.config/orca/linux-orca-cli-shim/orca`, `<dir>` for the absolute path of the implementation worktree (the plugin root) and `<key>` for the plugin key `orca plugin list --json` shows for the dev-loaded folder. Commands that take a folder get `<dir>`. Use absolute paths, no `cd`.
- Status colours, used for status only: working `#63B6CC`, needs you `#F2C14E`, quiet `#E39257`, blocked `#B49AE0`, done `#8FB98A`, failed `#E5534B`. Ground `#0F1216`, rail `#151A20`.
- Status words: `Working`, `Needs you`, `Quiet`, `Blocked`, `Done`, `Failed`. Status icons are Orca's (lucide 0.577 paths as in the mockup). Never colour alone.
- Tokens shown = input + output + cache creation. Cache reads are listed separately. Cost is an estimate, always labelled `est.`.
- Quiet threshold N = plugin setting `quietMinutes`, default 3.
- Worker posts one snapshot at most once per second, only when it changed; each post under 256 KiB.
- All motion off under `prefers-reduced-motion: reduce`. Geist and Geist Mono ship inside the plugin; the frame has no network.
- Commits: Conventional Commits, subject at most 72 characters, imperative mood, body only to explain why (at most 3 lines). No `Co-Authored-By` trailer, no "Generated with" footer.
- Prose and UI copy are plain: no em-dash asides, no hype.

## Review Focus

1. **One assistant message split over several JSONL lines.** Claude Code writes each content block of one API message as its own line, repeating `message.id` and `usage`. Summing per line double counts. Expected: usage counted once per `message.id`, last line wins. Test in Task 3.
2. **A `/clear`'d chat.** One Orca session maps to several Claude session ids (`providerHandleChain`). Expected: usage summed over all transcripts, step and last output from the newest. Test in Task 6.
3. **Large runs.** Millions of tokens and 20 or more workers. Expected: the river bundle stays inside the panel gutter and every band is at least 1 px wide. Test in Task 15.
4. **Run without a coordinator session id.** 2 of the author's 11 runs have `coordinator_orca_session_id` null, and the column only counts while its generation matches. Expected: a coordinator node with "no transcript", tree and worker statuses intact, liveness decided without the "open in Orca" condition. Tests in Task 6 and Task 7.
5. **Transcript not there yet.** A worker is dispatched before Claude writes its first line, or the file is in an unexpected project folder. Expected: "no transcript" in the meta line, then picked up without a restart. Tests in Task 8 (fallback search) and Task 9 (missing, then created).

## File Structure

```
package.json                     "type": "module", test script (Task 2)
.gitignore                       .orca/ (Task 2)
dev/preview.html, dev/fixtures/*.json                 panel preview with a fake window.orca (Task 14)
plugin/                          the plugin package, what Orca installs
  orca-plugin.json               manifest (Task 12)
  src/worker.ts                  wiring only (Task 12, 13, 18)
  src/cli.ts                     find and run the orca CLI (Task 11)
  src/actions.ts                 quick actions to CLI or host calls (Task 11)
  src/sources/orchestration.ts   orchestration.db reader + schema check (Task 7)
  src/sources/sessions.ts        agent-session-domain.db reader, transcript paths (Task 8)
  src/sources/transcripts.ts     JsonlTail, watcher, subagent discovery, tail text (Task 9)
  src/sources/orca.ts            agents.list over workspaces + agent.status.changed (Task 10)
  src/domain/types.ts            rows, snapshot and bridge contract (Task 2)
  src/domain/time.ts             toMs (Task 2)
  src/domain/usage.ts            model family, usage sums, price table, cost (Task 2)
  src/domain/steps.ts            tool call or text to one-line step (Task 2)
  src/domain/transcript.ts       parseLine, applyEntry, rate (Task 3)
  src/domain/status.ts           deriveStatus (Task 4)
  src/domain/tree.ts             buildTree: dispatch folding, nesting, subagents (Task 5)
  src/domain/runs.ts             liveness, run views, snapshot, status bar text (Task 6, 13)
  panel/index.html, panel/app.js, panel/style.css     shell, header, tabs, bridge (Task 14)
  panel/format.js, panel/icons.js                     number/clock format, lucide paths (Task 14)
  panel/river.js                                      pure geometry for Flow and Timeline (Task 15)
  panel/flow.js, panel/flow.css                       Flow tab (Task 16)
  panel/timeline.js, panel/timeline.css               Timeline tab (Task 17)
  panel/vendor/preact-htm.js, panel/vendor/LICENSE-*  vendored Preact + htm (Task 14)
  panel/fonts/*.woff2, panel/fonts/OFL.txt            Geist, Geist Mono (Task 14)
```

Tests sit next to the module they test: `plugin/src/**/*.test.ts`, `plugin/panel/river.test.js`. The task steps below name the plugin's files relative to `plugin/`.

## Parallelism

| Wave | Tasks | Mode |
|---|---|---|
| 0 | 1 Spike | serial, first, author present |
| 1 | 2 Contract and pure helpers | serial; every later task depends on its types |
| 2 | 3, 4, 5, 7, 8, 9, 10, 11, 14, 15 | parallel; each owns its files, none edits `package.json` or `src/domain/types.ts` |
| 3 | 6 (needs 3, 4, 5); 16 and 17 (need 14, 15) | 6, 16, 17 parallel with each other |
| 4 | 12 (needs 6 to 11 and 14; the manifest names `panel/index.html`) | serial |
| 5 | 13 (needs 12) | serial |
| 6 | 18 (needs 12, 13, 16, 17), then 19, then 20 | serial |

Parallel workers each take their own worktree from the integration branch after Task 2 and merge back in task-number order. A change to `src/domain/types.ts` after Task 2 is a contract change: stop and bring it to the integration branch first.

## Choices where the design was open

These are this plan's decisions. Task 19 copies them into the design's "Left to the builder".

- The design's Testing section lists "usage attribution by time window"; its Joining section says no per-dispatch windows are needed. No time windows; the shared-session rule (later dispatch is the node, earlier is Done) is tested instead.
- "Collapse finished bands past about 12" is the mockup's `Collapse done` toggle, on by default, not an automatic collapse at a count.
- Needs-you card buttons follow the design's action table (permission: Open chat and Deny; question: Open chat; gate: its options; idle coordinator: inline reply), not the mockup's Reply and Open chat pair.
- Row word for Quiet is `Quiet 7m` as in the mockup (sidebar width); the coordinator's kind label is `coordinator` as in the design, not the mockup's `session`.
- Names: worker = task title (`task_title`, else `display_name`), else dispatch id; subagent = `meta.description`, else `meta.agentType`; coordinator = `Coordinator`; run title = objective.
- A run whose coordinator session id is null or stale (generation mismatch) is live from activity alone.
- "Coordinator open in Orca" = a row in `agent_session_tabs` (spike check h).
- Deny's approval id comes from open `msg_stop_` approval messages, as Orca's own crew query reads them (spike check k).
- Status bar click runs `orca plugin open <key> --panel river` (spike check j); `sidebar.right.toggle` only toggles the sidebar.
- Live rate = shown tokens of the last 120 s, per minute. Runs older than 48 h with nothing active are not read.
- A row whose creator is its own assignee is never a nesting parent and folds into the node holding that session.
- CLI discovery and actions (Task 11) come before worker wiring (Task 12), because the worker imports them.
- Spike checks h to m are additions to the design's list, needed by the choices above.
- Nested workers, failures and decision gates do not exist in the author's current data; they are covered by fixtures, and only Task 20 checks nesting live.

---

### Task 1: Throwaway spike

Confirms what no one has run yet, before any real code. Lives in `/home/amsi/scratch/agent-river-spike/`, outside the repo, and is deleted at the end. Only the findings survive, in the design doc. Steps marked **[author]** need the author at the keyboard.

**Files:**
- Create (throwaway): `/home/amsi/scratch/agent-river-spike/{orca-plugin.json,main.ts,panel.html,panel.js,Geist-Variable.woff2}`
- Modify: `docs/superpowers/specs/2026-11-27-agent-river-v1-design.md` (new section "Spike findings")

**Interfaces:**
- Produces: the findings that fix `SEND_MODE` (Task 11), the Orca-state source mode (Task 10), the "open in Orca" signal (Task 8), the panel visibility signal (Task 12, 14) and the status bar click route (Task 12).

- [ ] **Step 1: Write the spike plugin**

Manifest: `execution: "trusted-worker"`, `main: "main.ts"`, one panel `{ id: "spike", entry: "panel.html" }`, one command `spike.open` (no `action`), one status bar item pointing at it, `events: [agent.status.changed, workspace.changed]`, capabilities `agent:read`, `workspace:read`, `workspace:write`, `settings:own` (the same access v1 will ask for). Worker logs everything it learns with `orca.log`. Panel: `<script type="module" src="panel.js">`, which imports a local ES module, draws one SVG strand with the mockup's `.band` (`draw` keyframes) and `.current` (`flow` keyframes) classes, changes the strand's CSS `d` after 2 s to test the `d` transition, and sets `font-family: Geist` from an `@font-face` pointing at the local woff2.

- [ ] **Step 2: Load it** **[author]**

Run: `/home/amsi/.config/orca/linux-orca-cli-shim/orca plugin dev load /home/amsi/scratch/agent-river-spike --json`, then the printed re-run with `--approve <fingerprint>`.
Expected: `loaded`, status running.

- [ ] **Step 3: Run the checks the design lists, and record each result**

| # | Check | How | Pass means |
|---|---|---|---|
| a | html panel renders SVG, CSS animation, module script and local font | `orca plugin shot <key> --panel spike --out /home/amsi/scratch/agent-river-spike/shot.png`, read the PNG; `orca plugin dev inspect <key>` and watch the strand | strand drawn in Geist-labelled panel; `d` transition visible in DevTools |
| b | both databases open read-only while Orca writes | worker opens each with `new DatabaseSync(path, { readOnly: true })`, every 2 s logs `PRAGMA data_version` and `SELECT count(*) FROM dispatch_contexts`; meanwhile start a worker in another chat | queries succeed; `data_version` changes after Orca writes; no `SQLITE_BUSY` |
| c | `agent.status.changed` reaches the worker for chat sessions | log every payload while a chat works, asks permission and finishes | events arrive with `sessionId`, `paneKey`, `mainAgent.state`; note if `sessionId` is Claude's id |
| d | worker finds and runs the CLI | log `process.version`, `process.execPath`, `Object.keys(process.env)`; try the Task 11 candidate list; run `<cli> orchestration run-list --json` | a candidate exists; JSON parsed |
| e | `orchestration send` from the worker | send to the throwaway run with `--to run:<id>` and with `--to orca_session_id:<id>`, each with and without `--from <coordinator handle>` | which forms are accepted, and the sender the coordinator sees |
| f | `file open-changed` opens another worktree's diff | `<cli> file open-changed --worktree id:<workspaceId> --mode diff --focus --json` for a worktree that is not focused | diff tabs open in that worktree |
| g | `gate-resolve` from the worker | **[author]** in a throwaway coordinator chat: `run-create`, `task-create`, `gate-create --task <id> --question "Spike?" --options '["yes","no"]'`; then the worker runs `gate-resolve --id <gate> --resolution yes`, with and without `--from` | gate resolved; note the sender rule |

Additions to the design's list, needed by choices in this plan:

| # | Check | How | Pass means |
|---|---|---|---|
| h | "coordinator open in Orca" signal | watch `agent_session_tabs` rows while the author closes and reopens the coordinator chat tab **[author]** | the row disappears and returns |
| i | panel visibility signal | panel logs `visibilitychange` and `pagehide` while the author switches the right sidebar to another panel and closes it **[author]** | at least one fires on hide and show |
| j | status bar click opens the panel, and how the worker learns its own key | command handler runs `<cli> plugin open <key> --panel spike --json`; look for a key field on the worker API in `.orca/types` (written by `orca plugin types <spike dir>`), else match `orca plugin list --json` by plugin id | panel shows in the right sidebar; a runtime source for the key is recorded |
| k | approval id for Deny | **[author]** a throwaway worker runs a command that needs permission; read `SELECT id, payload FROM messages WHERE id LIKE 'msg\_stop\_%' ESCAPE '\' ORDER BY sequence DESC LIMIT 3` | payload has `approval.approvalId`, `approval.state = "open"`, `approval.worker.dispatchId`, `approval.summary.title`; then `deny --dispatch <id> --prompt <approvalId> --reason "spike"` from the worker works |
| l | `agents.list` covers chats | `workspace.list`, then `agents.list({ workspaceId })` for each | chat sessions listed with `sessionId` |
| m | transcript path encoding | for a worktree path with a dot, compare `path.replace(/[^A-Za-z0-9]/g, '-')` with the folder under `~/.claude/projects` | names match |

- [ ] **Step 4: Branch point**

If (c) fails: Task 10 polls `agents.list` every 2 s over all workspaces instead of listening (same data). If (b) fails: stop. Do not start Task 2. Bring the result back to the design: approach B depends on it, and CLI polling would change the update loop and the cost budget. If (e) fails for every form: `SEND_MODE.supported` is false and Retry, Merge and Reply use the copy-and-open-chat fallback (Task 11, 16). If (g) or (k) fail: Resolve or Deny degrade to Open chat with the same fallback. If (h) fails: liveness drops the "open in Orca" condition and keeps the activity condition (record this in the design). If (i) fails: the worker treats the panel as always visible. If (a) fails for module scripts: Task 14 loads `preact-htm.js` and the panel files as classic scripts exposing one global (as the reference panel does); if SVG animation or the `d` transition fails, Task 15 and 16 drop the transition and keep static strands. If (d) finds no candidate: record the real path and fix the Task 11 list. If (f) fails: Review diff becomes Open worktree. If (l) fails: Task 10 seeds states from events only and agents show Working until their first event. If (m) differs: `encodeProjectDir` follows the observed rule and Task 8's test changes with it.

- [ ] **Step 5: Write the findings into the design doc and delete the spike**

Add a section "Spike findings (2026-11-27)" to the design with one line per check (a to m): result, exact command or payload shape, and the decision taken at the branch point. Then `orca plugin dev unload /home/amsi/scratch/agent-river-spike` and `rm -rf /home/amsi/scratch/agent-river-spike`. Leave the throwaway run in the database and note its id in the findings; whether to clean it up is the author's call.

- [ ] **Step 6: Commit**

```bash
git add docs/superpowers/specs/2026-11-27-agent-river-v1-design.md
git commit -m "docs: record v1 spike findings"
```

---

### Task 2: Contract and pure helpers

**Files:**
- Create: `package.json`, `.gitignore`, `src/domain/types.ts`, `src/domain/time.ts`, `src/domain/usage.ts`, `src/domain/steps.ts`
- Test: `src/domain/time.test.ts`, `src/domain/usage.test.ts`, `src/domain/steps.test.ts`

**Interfaces:**
- Produces: every type below (the contract all later tasks share), `toMs`, `modelFamily`, `addUsage`, `shownTokens`, `costUsd`, `PRICES`, `stepText`, `textStep`.

`package.json`: `{ "name": "orca-agent-river", "private": true, "type": "module", "license": "MIT", "scripts": { "test": "node --test 'src/**/*.test.ts' 'panel/**/*.test.js'" } }`. `.gitignore`: `.orca/`.

`src/domain/types.ts` (exact contract):

```ts
export type AgentKind = 'coordinator' | 'worker' | 'subagent'
export type StatusKey = 'needs' | 'working' | 'quiet' | 'blocked' | 'done' | 'failed'
export type DispatchStatus = 'pending' | 'dispatched' | 'completed' | 'failed' | 'circuit_broken'
export type TaskStatus = 'pending' | 'ready' | 'dispatched' | 'completed' | 'failed' | 'blocked'
export type OrcaState = { state: 'working' | 'blocked' | 'waiting' | 'done'; since: number }

// Rows as the sources hand them to the domain. Times are epoch ms.
export type RunRow = { id: string; objective: string; coordinatorOrcaSessionId: string | null; createdAt: number; updatedAt: number }
export type TaskRow = { id: string; runId: string; parentId: string | null; title: string | null; status: TaskStatus; createdAt: number; completedAt: number | null }
export type DispatchRow = {
  id: string; runId: string; taskId: string
  assigneeOrcaSessionId: string | null; creatorOrcaSessionId: string | null
  creatorDispatchId: string | null; followUpOfDispatchId: string | null
  status: DispatchStatus; createdAt: number; dispatchedAt: number | null; completedAt: number | null
}
export type GateRow = { id: string; runId: string; taskId: string; question: string; options: string[]; status: 'pending' | 'resolved' | 'timeout' }
export type QuestionRow = { messageId: string; runId: string; dispatchId: string; status: 'pending' | 'answered' | 'closed' }
export type ApprovalRow = { approvalId: string; dispatchId: string; title: string; detail: string | null }
export type SessionInfo = { orcaSessionId: string; claudeSessionIds: string[]; workspaceId: string | null; path: string | null; open: boolean }
export type SubagentMeta = { agentId: string; agentType: string; description: string; toolUseId: string; spawnDepth: number; finished: boolean }

export type ModelUsage = { input: number; output: number; cacheRead: number; cacheCreation: number }
export type Usage = Record<string, ModelUsage> // key: model family ('Opus', 'Sonnet', 'Haiku' or the raw id)

export type TranscriptSummary = {
  cwd: string | null
  usage: Usage
  byMessage: Record<string, { family: string; usage: ModelUsage; at: number }> // dedupe by message.id
  model: string | null            // family of the latest assistant message
  firstAt: number | null
  lastOutputAt: number | null     // timestamp of the latest line of any type
  step: string | null
  ask: { toolUseId: string; text: string } | null  // open AskUserQuestion
  erroredToolUseIds: string[]
  spawnedToolUseIds: string[]     // Agent or Task tool calls
}

export type World = {
  runs: RunRow[]; tasks: TaskRow[]; dispatches: DispatchRow[]
  gates: GateRow[]; questions: QuestionRow[]; approvals: ApprovalRow[]
  sessions: Map<string, SessionInfo>                 // by Orca session id
  transcripts: Map<string, TranscriptSummary>        // by Claude session id, or `sub:<agentId>`
  subagents: Map<string, SubagentMeta[]>             // by parent Claude session id
  orcaStates: Map<string, OrcaState>                 // by Claude session id
  focusedWorkspaceId: string | null
  pickedRunId: string | null
}

// Snapshot posted to the panel.
export type Ask =
  | { kind: 'permission'; text: string; approvalId: string | null }
  | { kind: 'question'; text: string }
  | { kind: 'gate'; gateId: string; text: string; options: string[] }
  | { kind: 'idle'; text: string }
export type AgentView = {
  id: string                       // `c:<runId>` | `d:<rootDispatchId>` | `s:<agentId>`
  kind: AgentKind; name: string; parentId: string | null; depth: number
  model: string | null; status: StatusKey; quietMin: number | null; step: string; ask: Ask | null
  startedAt: number | null; endedAt: number | null; queuedMs: number | null; waitingSince: number | null
  tokens: number; cacheRead: number; cacheHitPct: number | null; costUsd: number | null; rateKPerMin: number
  transcript: boolean
  dispatchId: string | null        // latest dispatch of the folded node; actions target it
  workspaceId: string | null; orcaSessionId: string | null
}
export type RunView = {
  id: string; objective: string; createdAt: number; waitingCount: number
  tokens: number; costUsd: number | null; rateKPerMin: number
  byModel: { model: string; tokens: number }[]
  agents: AgentView[]              // depth-first pre-order, siblings by startedAt
}
export type RunSummary = { id: string; objective: string; waitingCount: number; tokens: number }
export type SnapshotError =
  | { kind: 'schema'; db: string; missing: string[]; orcaVersion: string | null }
  | { kind: 'unreadable'; db: string; message: string }
export type Snapshot = {
  at: number; run: RunView | null; runs: RunSummary[]
  error: SnapshotError | null; cliFound: boolean; sendSupported: boolean
}

// Panel <-> worker bridge.
// plugin.request names: 'river.snapshot' (null) -> Snapshot; 'river.pickRun' ({ runId }) -> Snapshot;
// 'river.visible' ({ visible: boolean }) -> { ok: true }; 'river.action' (ActionRequest) -> ActionResult.
// panels.post name: 'river.changed', payload Snapshot.
export type ActionName = 'openChat' | 'openWorktree' | 'readOutput' | 'stop' | 'retry' | 'merge' | 'reviewDiff' | 'reply' | 'deny' | 'resolveGate'
export type ActionRequest = { action: ActionName; runId: string; agentId: string; text?: string; option?: string }
export type ActionResult = { ok: true; message: string; output?: string } | { ok: false; error: string }
```

- [ ] **Step 1: Write the failing tests**

```ts
// Each line below is one assertion; `a === b` stands for assert.equal(a, b).
// time.test.ts
assert.equal(toMs('2026-11-27 10:00:00'), Date.UTC(2026, 10, 27, 10))      // Orca stores UTC without zone
assert.equal(toMs('2026-11-27T10:00:00.000Z'), Date.UTC(2026, 10, 27, 10))
assert.equal(toMs(null), null)
// usage.test.ts
assert.equal(modelFamily('claude-opus-4-5-20251101'), 'Opus')
assert.equal(modelFamily('claude-sonnet-4-5'), 'Sonnet')
assert.equal(modelFamily('claude-haiku-4-5'), 'Haiku')
assert.equal(modelFamily('<synthetic>'), null)
assert.equal(modelFamily('gpt-x'), 'gpt-x')
assert.equal(shownTokens({ input: 10, output: 20, cacheRead: 1000, cacheCreation: 5 }), 35)
assert.deepEqual(addUsage({ Opus: u(1, 2, 3, 4) }, 'Opus', u(1, 1, 1, 1)), { Opus: u(2, 3, 4, 5) })
assert.equal(costUsd({ 'gpt-x': u(1, 1, 1, 1) }), null)                      // unknown family: no estimate
// steps.test.ts (cwd '/repo')
stepText({ name: 'Read', input: { file_path: '/repo/src/export/csv.ts' } }, '/repo') === 'Reading src/export/csv.ts'
stepText({ name: 'Bash', input: { command: 'pnpm test --filter export\necho done' } }, '/repo') === 'Running pnpm test --filter export'
stepText({ name: 'Edit', input: { file_path: '/repo/a.ts' } }, '/repo') === 'Editing a.ts'
stepText({ name: 'Write', input: { file_path: '/repo/a.ts' } }, '/repo') === 'Writing a.ts'
stepText({ name: 'Grep', input: { pattern: 'OrderSerializer' } }, '/repo') === 'Searching for OrderSerializer'
stepText({ name: 'Glob', input: { pattern: '**/*.sql' } }, '/repo') === 'Finding **/*.sql'
stepText({ name: 'Agent', input: { description: 'Find call sites' } }, '/repo') === 'Running subagent Find call sites'
stepText({ name: 'WebFetch', input: { url: 'https://example.com/x' } }, '/repo') === 'Fetching example.com'
stepText({ name: 'AskUserQuestion', input: { questions: [{ question: 'Use xlsx?' }] } }, '/repo') === 'Use xlsx?'
stepText({ name: 'mcp__github__get_pr', input: {} }, '/repo') === 'Calling github get_pr'
stepText({ name: 'Frobnicate', input: {} }, '/repo') === 'Using Frobnicate'
stepText({ name: 'Bash', input: { command: 'x'.repeat(200) } }, '/repo').length === 80   // ends with '…'
textStep('\n\nFirst line\nsecond') === 'First line'
```

- [ ] **Step 2: Run them to verify they fail**

Run: `node --test 'src/domain/*.test.ts'`
Expected: FAIL, modules not found.

- [ ] **Step 3: Implement**

- `toMs(s: string | null): number | null` in `time.ts`, borrowed from the reference `model.ts` (`s.includes('T') ? s : s.replace(' ', 'T') + 'Z'`).
- `modelFamily(model: string): string | null`, `addUsage(u: Usage, family: string, m: ModelUsage): Usage` (returns a new object), `shownTokens(m: ModelUsage): number`, `totalShown(u: Usage): number`, `costUsd(u: Usage): number | null` in `usage.ts`. `PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheCreation: number }>` in USD per million tokens, per family, copied from Anthropic's published price page at build time; put the page URL and the date read in a comment above it. Do not fill values from memory.
- `stepText(call: { name: string; input: unknown }, cwd: string | null): string` and `textStep(text: string): string` in `steps.ts`. Paths are made relative to `cwd` when inside it. Every result is one line, at most 80 characters, cut with `…`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test` (or `node --test 'src/**/*.test.ts' 'panel/**/*.test.js'`)
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add package.json .gitignore src/domain
git commit -m "feat(domain): add shared types, usage, pricing and step text"
```

---

### Task 3: Transcript summary (pure)

**Files:**
- Create: `src/domain/transcript.ts`
- Test: `src/domain/transcript.test.ts`

**Interfaces:**
- Consumes: `TranscriptSummary`, `modelFamily`, `addUsage`, `stepText`, `textStep` (Task 2).
- Produces: `emptySummary(): TranscriptSummary`, `parseLine(line: string): Entry | null`, `applyEntry(s: TranscriptSummary, e: Entry): TranscriptSummary`, `rateKPerMin(s: TranscriptSummary, now: number): number`. `Entry` is the parsed JSON line (exported type; fields used: `type`, `timestamp`, `cwd`, `message.id`, `message.model`, `message.usage`, `message.content`).

- [ ] **Step 1: Write the failing tests**

```ts
test('usage of one message split over lines counts once, last line wins')   // two lines, same message.id, output 10 then 25 -> Sonnet.output === 25
test('usage sums across messages and splits by family')                      // Opus + Haiku lines -> two keys
test('synthetic model lines add no usage')
test('lastOutputAt follows the newest line of any type, firstAt the oldest')
test('step is the latest tool call, else the first line of the latest text') // tool_use Read then text 'Done.' -> 'Done.'; text then tool_use -> 'Reading ...'
test('AskUserQuestion sets ask and its tool_result clears it')
test('tool_result with is_error is recorded by tool_use id')
test('Agent and Task tool calls are recorded as spawned')
test('malformed JSON line parses to null and changes nothing')
test('rateKPerMin counts shown tokens of messages in the last 120 s')       // 6000 tokens at now-30s, 9000 at now-300s -> 3.0
```

- [ ] **Step 2: Run them to verify they fail**

Run: `node --test src/domain/transcript.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** in `src/domain/transcript.ts`. `applyEntry` returns a new summary; `byMessage` holds each message's last usage so `usage` is recomputed for that message on a repeat id (subtract old, add new). `cwd` comes from the first line that has one.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test src/domain/transcript.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/domain/transcript.ts src/domain/transcript.test.ts
git commit -m "feat(domain): summarize transcripts with per-message usage dedupe"
```

---

### Task 4: Status rules

**Files:**
- Create: `src/domain/status.ts`
- Test: `src/domain/status.test.ts`

**Interfaces:**
- Consumes: `AgentKind`, `DispatchStatus`, `OrcaState`, `GateRow`, `ApprovalRow`, `Ask`, `StatusKey` (Task 2).
- Produces:

```ts
export type StatusInput = {
  kind: AgentKind
  dispatchStatus: DispatchStatus | null
  superseded: boolean                   // earlier of two dispatches sharing one session (Task 5)
  subagentFinished: boolean | null; subagentErrored: boolean
  orca: OrcaState | null                // mainAgent state for the session
  approval: ApprovalRow | null; gate: GateRow | null; openQuestion: boolean
  ask: string | null                    // open AskUserQuestion text from the transcript
  liveChildWorkers: string[]            // worker: its live child workers; coordinator: every live worker in the run
  runDone: boolean                      // coordinator: every task terminal and no active dispatch
  runHasOpenTasks: boolean
  startedAt: number | null; lastOutputAt: number | null
  liveSubagents: { name: string; lastOutputAt: number | null }[]
  step: string | null; now: number; quietMin: number
}
export function deriveStatus(i: StatusInput): { status: StatusKey; step: string; ask: Ask | null; quietMin: number | null }
```

Rules, first match wins (from the design's status table): Failed, Done, Needs you, Blocked, Quiet, Working. A task is terminal when `completed` or `failed`. A worker is live while its dispatch is `pending` or `dispatched`. Quiet age is measured from the newest of `lastOutputAt` and every live subagent's `lastOutputAt`, falling back to `startedAt`; Quiet when that age is at least `quietMin` minutes.

Step copy, fixed: Blocked by one child `Waiting for its worker <name>`, by several `Waiting for <n> workers`; Blocked by an open question `Waiting for its coordinator's answer`; Quiet `No output since <step>` (or `No output yet` without a step); own transcript still while a subagent writes `Waiting for subagent <name>`; permission ask text `approval.title` plus `: <detail>` when present, else `Asks for permission`; idle coordinator ask text is its latest step.

- [ ] **Step 1: Write the failing tests**

```ts
test('failed or circuit_broken dispatch is Failed, even with a permission prompt open')
test('errored subagent is Failed')
test('completed dispatch, finished subagent and superseded node are Done')
test('coordinator of a finished run is Done although Orca says done')
test('Orca blocked with an approval is Needs you with the permission ask and approval id')
test('Orca waiting with an AskUserQuestion is Needs you with the question')
test('pending gate is Needs you with its options while Orca says working')
test('idle coordinator with no live worker and open tasks is Needs you (idle ask)')
test('worker with an open question thread is Blocked, not Needs you')
test('idle worker with live child seed-data is Blocked: "Waiting for its worker seed-data"')
test('idle coordinator with 3 live workers is Blocked: "Waiting for 3 workers"')
test('no output for 7 min is Quiet 7 with "No output since Running pnpm test"')
test('2:59 without output is Working; 3:00 is Quiet 3')
test('own transcript still 7 min while subagent reviewer wrote 30 s ago is Working: "Waiting for subagent reviewer"')
test('own still 7 min and live subagent still 5 min is Quiet 5')
test('a finished subagent\'s recent output does not keep its parent Working')
test('no transcript yet: quiet clock runs from startedAt')
```

- [ ] **Step 2: Run them to verify they fail**

Run: `node --test src/domain/status.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `deriveStatus`** in `src/domain/status.ts`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test src/domain/status.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/domain/status.ts src/domain/status.test.ts
git commit -m "feat(domain): derive agent status from the design's rules"
```

---

### Task 5: Tree building

**Files:**
- Create: `src/domain/tree.ts`
- Test: `src/domain/tree.test.ts`

**Interfaces:**
- Consumes: `RunRow`, `DispatchRow`, `SubagentMeta` (Task 2).
- Produces:

```ts
export type TreeNode = {
  id: string; kind: AgentKind; parentId: string | null; depth: number
  dispatches: DispatchRow[]           // root first, follow-ups after, oldest to newest; [] for coordinator and subagents
  orcaSessionId: string | null
  subagent: { meta: SubagentMeta; claudeSessionId: string } | null
  superseded: boolean
}
export function buildTree(
  run: RunRow,
  dispatches: DispatchRow[],                                            // this run's rows
  subagentsOf: (orcaSessionId: string) => { meta: SubagentMeta; claudeSessionId: string; spawned: string[] }[]
): TreeNode[]                                                           // depth-first pre-order
```

Rules: coordinator node `c:<runId>` from `run.coordinatorOrcaSessionId`. Each follow-up chain (`followUpOfDispatchId`) folds into its root dispatch: one node `d:<rootId>`. Parent is the node of `creatorDispatchId` (resolved to its root), else the coordinator. A row whose `creatorOrcaSessionId` equals its `assigneeOrcaSessionId` never becomes a parent link (schema comment: bookkeeping, not delegation); it folds into the node already holding that session, or is skipped if none exists. If two non-follow-up dispatches share one assignee session, the later is the live node and the earlier is `superseded: true` (the design's call). Subagents hang under the node of their session; a subagent whose `meta.toolUseId` is in another subagent's `spawned` list nests under that subagent. Siblings sort by start time (first dispatch `createdAt`, subagents by `spawnDepth` then file order). Depth: coordinator 0, then +1 per level. Guard every parent walk at 64 steps (borrowed).

- [ ] **Step 1: Write the failing tests**

```ts
test('workers without a creator hang under the coordinator at depth 1')
test('creator_dispatch_id nests a worker under its creator at depth 2')
test('follow-ups A <- B <- C fold into one node d:A holding three dispatches')
test('a creator that is itself a follow-up resolves to the root node')
test('a row whose creator is its own assignee is not a nesting parent')
test('two unrelated dispatches on one session: the later is the node, the earlier is superseded')
test('subagents hang under their session node; one spawned by another subagent nests under it')
test('order is depth-first, siblings by start time')
```

- [ ] **Step 2: Run them to verify they fail**

Run: `node --test src/domain/tree.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `buildTree`** in `src/domain/tree.ts`, reusing the reference `buildRuns` folding approach (sort oldest first, `rootOf` walk).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test src/domain/tree.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/domain/tree.ts src/domain/tree.test.ts
git commit -m "feat(domain): build the agent tree with follow-ups folded"
```

---

### Task 6: Run assembly and snapshot

**Files:**
- Create: `src/domain/runs.ts`
- Test: `src/domain/runs.test.ts`

**Interfaces:**
- Consumes: `World`, `Snapshot`, `RunView`, `AgentView` (Task 2); `rateKPerMin` (Task 3); `deriveStatus`, `StatusInput` (Task 4); `buildTree`, `TreeNode` (Task 5); `totalShown`, `costUsd` (Task 2).
- Produces: `buildSnapshot(world: World, now: number, opts: { quietMin: number; cliFound: boolean; sendSupported: boolean; error: SnapshotError | null }): Snapshot`, `isLive(world: World, run: RunRow, now: number): boolean`.

Rules:
- Live run (design): coordinator session open (`SessionInfo.open`), and a non-terminal task or an active dispatch, or transcript activity in the last 60 min across the run's sessions. When the coordinator id is null, skip the "open" condition.
- Shown run: `pickedRunId` if live; else the live run whose coordinator session's `workspaceId` equals `focusedWorkspaceId`; else the live run with the newest `waitingSince`; else the most recently active; else `run: null`.
- `runs`: every live run, Needs-you runs first, then by last activity.
- An agent's transcripts are all Claude ids of its Orca session: usage summed, `step`, `ask`, `model`, `lastOutputAt` from the transcript with the newest `lastOutputAt`. A subagent's summary is `world.transcripts.get('sub:' + agentId)`.
- Names: coordinator `Coordinator`; worker = task `title`, else the dispatch id; subagent = `meta.description`, else `meta.agentType`.
- Times: worker `startedAt` = first dispatch `dispatchedAt` (else `createdAt`), `queuedMs` = `dispatchedAt - createdAt`, `endedAt` = last dispatch `completedAt`; coordinator `startedAt` = run `createdAt`; subagent from its transcript `firstAt` and, when finished, `lastOutputAt`. `waitingSince` = `OrcaState.since` for Needs you.
- `cacheHitPct` = cacheRead / (input + cacheRead + cacheCreation) over all families, rounded; null with no usage.
- Run totals: tokens and cost summed over agents; rate summed over Working agents; `byModel` ordered Opus, Sonnet, Haiku, then others by tokens; `waitingCount` = agents in Needs you.

- [ ] **Step 1: Write the failing tests**

```ts
test('live: open coordinator with an active dispatch')
test('not live: open coordinator, every task terminal, last activity 2 h ago')
test('live: open coordinator, every task terminal, transcript activity 30 min ago')
test('not live: coordinator chat closed although a dispatch is active')
test('coordinator id null: live from activity alone; node shows transcript false, workers intact')
test('shown run: picked run wins over the focused workspace')
test('shown run: focused workspace\'s run, else newest waitingSince, else most recent activity')
test('runs list puts Needs-you runs first')
test('a /clear\'d session sums usage over both transcripts and takes the step from the newer')
test('totals: byModel ordered Opus, Sonnet, Haiku; rate sums only Working agents')
test('snapshot of the mockup run has 9 agents in the mockup order')   // fixture mirrors RunsDropdown.dc.html script
```

- [ ] **Step 2: Run them to verify they fail**

Run: `node --test src/domain/runs.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** `buildSnapshot` and `isLive` in `src/domain/runs.ts`: for each run, `buildTree`, then build a `StatusInput` per node bottom-up (children first, so `liveChildWorkers` and `liveSubagents` are known), call `deriveStatus`, map to `AgentView`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test src/domain/runs.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/domain/runs.ts src/domain/runs.test.ts
git commit -m "feat(domain): assemble live runs into the panel snapshot"
```

---

### Task 7: orchestration.db reader

**Files:**
- Create: `src/sources/orchestration.ts`
- Test: `src/sources/orchestration.test.ts`

**Interfaces:**
- Consumes: row types from Task 2, `toMs`.
- Produces:

```ts
export const REQUIRED: Record<string, string[]>   // table -> columns this reader uses
export function openOrchestration(path: string): { ok: true; reader: OrchestrationReader } | { ok: false; error: SnapshotError }
export type OrchestrationReader = {
  changed(): boolean                               // PRAGMA data_version differs from the last call
  read(now: number): Pick<World, 'runs' | 'tasks' | 'dispatches' | 'gates' | 'questions' | 'approvals'>
  close(): void
}
```

`REQUIRED`: `runs` (id, objective, coordinator_orca_session_id, coordinator_orca_session_id_generation, consumer_generation, created_at, updated_at); `tasks` (id, run_id, parent_id, task_title, display_name, status, created_at, completed_at); `dispatch_contexts` (id, run_id, task_id, assignee_orca_session_id, creator_orca_session_id, creator_dispatch_id, follow_up_of_dispatch_id, status, created_at, dispatched_at, completed_at); `decision_gates` (id, run_id, task_id, question, options, status); `question_threads` (message_id, run_id, dispatch_id, status); `messages` (id, payload, sequence).

Open with `new DatabaseSync(path, { readOnly: true })`; schema check with `PRAGMA table_info(<table>)` against `REQUIRED`; a missing column yields `{ kind: 'schema', db: 'orchestration.db', missing: ['table.column', ...], orcaVersion: null }` (the worker fills the version). `read` loads runs updated in the last 48 h or holding an active dispatch or non-terminal task, and only those runs' tasks, dispatches, gates and question threads. `coordinatorOrcaSessionId` is null unless `coordinator_orca_session_id_generation = consumer_generation`. Task title = `COALESCE(task_title, display_name)`. Gate `options` parsed from JSON, `[]` when malformed. Approvals: the newest `messages` row per `approval.approvalId` among `id LIKE 'msg\_stop\_%' ESCAPE '\'` with a JSON `approval` object, kept only when `approval.state = 'open'` and its dispatch is `pending` or `dispatched` (pattern from Orca `src/main/runtime/orchestration/crew/crew-query.ts:177` at 9625a5b0236). If spike check (k) changed the shape, follow the spike finding.

- [ ] **Step 1: Write the failing tests** (fixture DB built in the test with only the `REQUIRED` columns, in a temp dir)

```ts
test('schema check passes on the required columns')
test('schema check names a dropped column: dispatch_contexts.follow_up_of_dispatch_id')
test('missing file returns an unreadable error, no throw')
test('rows map to domain rows with UTC timestamps')
test('coordinator id is null when its generation differs from consumer_generation')
test('only open approvals of active dispatches, newest per approval id')
test('malformed gate options read as []')
test('changed() is false until another connection writes, then true once')
```

- [ ] **Step 2: Run them to verify they fail**

Run: `node --test src/sources/orchestration.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** `src/sources/orchestration.ts` as specified. Prepared statements are created once.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test src/sources/orchestration.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/sources/orchestration.ts src/sources/orchestration.test.ts
git commit -m "feat(sources): read orchestration.db read-only with a schema check"
```

---

### Task 8: agent-session-domain.db reader

**Files:**
- Create: `src/sources/sessions.ts`
- Test: `src/sources/sessions.test.ts`

**Interfaces:**
- Consumes: `SessionInfo`, `SnapshotError` (Task 2).
- Produces:

```ts
export function openSessions(path: string): { ok: true; reader: SessionsReader } | { ok: false; error: SnapshotError }
export type SessionsReader = { changed(): boolean; read(orcaSessionIds: string[]): Map<string, SessionInfo>; close(): void }
export function encodeProjectDir(absPath: string): string
export function findTranscript(projectsDir: string, cwd: string | null, claudeSessionId: string): string | null
```

Required columns: `agent_session_records` (session_id, record_json), `agent_session_tabs` (session_id). From `record_json`: `providerHandleChain[]` entries with `handle.provider === 'claude'` give `handle.sessionId` in chain order; `location.workspaceId` is `<repoId>::<absPath>`, so `path` is the part after `::`. `open` = a row in `agent_session_tabs` for the session (per spike check h; if it failed, `open` is always true). `encodeProjectDir` replaces every non-alphanumeric character with `-`. `findTranscript` tries `<projectsDir>/<encodeProjectDir(cwd)>/<id>.jsonl`, else scans `<projectsDir>/*/<id>.jsonl` once and caches the hit.

- [ ] **Step 1: Write the failing tests**

```ts
assert.equal(encodeProjectDir('/home/amsi/.orca/bots/x_y'), '-home-amsi--orca-bots-x-y')
test('record with two claude handles yields both ids in chain order; other providers ignored')
test('workspaceId repo::/abs/path yields path /abs/path')
test('open follows agent_session_tabs')
test('schema check names a missing column')
test('findTranscript falls back to a scan when the encoded folder has no such file')
```

- [ ] **Step 2: Run them to verify they fail**

Run: `node --test src/sources/sessions.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** `src/sources/sessions.ts`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test src/sources/sessions.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/sources/sessions.ts src/sources/sessions.test.ts
git commit -m "feat(sources): map Orca sessions to Claude transcripts"
```

---

### Task 9: Incremental JSONL tail and transcript watcher

**Files:**
- Create: `src/sources/transcripts.ts`
- Test: `src/sources/transcripts.test.ts`

**Interfaces:**
- Consumes: `SubagentMeta` (Task 2).
- Produces:

```ts
export class JsonlTail {
  constructor(path: string)
  read(): { lines: string[]; reset: boolean; missing: boolean; bytesRead: number }
}
export function listSubagents(transcriptPath: string): { meta: SubagentMeta; path: string }[]  // <dir>/<id>/subagents/agent-*.meta.json
export function tailText(path: string, maxBytes: number): string                               // last complete lines, for Read output
export class TranscriptWatcher {
  constructor(opts: { onChange: (path: string) => void; statMs: number })
  set(paths: string[]): void          // live files: fs.watch each, plus a stat check every statMs as fallback
  pause(): void; resume(): void       // panel hidden: no watches, stat only
  mtime(path: string): number | null
  close(): void
}
```

`JsonlTail` keeps a byte offset, the file's `ino`, and a `Buffer` of the unfinished last line. It reads only bytes from the offset to the current size (`fs.openSync` + `readSync`), splits on `\n` at the byte level, and decodes complete lines only, so a multi-byte character split across appends survives. Size below the offset (truncation) or a new `ino` (rotation) resets to 0 and returns `reset: true`, so the caller rebuilds the summary from scratch.

- [ ] **Step 1: Write the failing tests** (temp files)

```ts
test('first read returns complete lines; the next read returns only appended lines and bytesRead equals the appended size')
test('a line without newline is held until its newline arrives')
test('a UTF-8 character split across two appends decodes intact')
test('truncation resets and rereads from the start')
test('rotation (new file renamed over the path) resets')
test('missing file reports missing; after it is created, its lines are read')
test('listSubagents reads meta files next to the transcript')
```

- [ ] **Step 2: Run them to verify they fail**

Run: `node --test src/sources/transcripts.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** `src/sources/transcripts.ts`. The watcher has no tests (wiring).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test src/sources/transcripts.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/sources/transcripts.ts src/sources/transcripts.test.ts
git commit -m "feat(sources): tail transcripts incrementally"
```

---

### Task 10: Orca host source

**Files:**
- Create: `src/sources/orca.ts`

**Interfaces:**
- Consumes: `OrcaState` (Task 2); the worker API type from `orca/worker` (`import type`).
- Produces: `startOrcaSource(orca: OrcaWorkerApi, onChange: () => void): { states: Map<string, OrcaState>; focusedWorkspaceId(): string | null; dispose(): void }`, keyed by Claude session id.

At start: `workspace.list`, then `agents.list({ workspaceId })` per workspace (one call each covers one workspace only), seeding `states` from `state` and `stateStartedAt`. Then `agent.status.changed`: take `mainAgent.state` (the lead's own state, design) else `state`, `since` = `mainAgent.stateStartedAt` else `receivedAt`, keyed by `sessionId`. Events without `sessionId` are ignored. `workspace.changed` sets the focused workspace. If spike check (c) failed, replace the event subscription with the start-up listing repeated every 2 s. No tests (wiring); verified in Task 12.

- [ ] **Step 1: Implement** `src/sources/orca.ts` as specified.
- [ ] **Step 2: Commit**

```bash
git add src/sources/orca.ts
git commit -m "feat(sources): follow Orca agent states and focused workspace"
```

---

### Task 11: CLI discovery and actions

**Files:**
- Create: `src/cli.ts`, `src/actions.ts`
- Test: `src/cli.test.ts`

**Interfaces:**
- Consumes: `ActionRequest`, `ActionResult`, `AgentView`, `RunView` (Task 2). `tailText` (Task 9) is passed in through `deps`, so this task does not wait for Task 9.
- Produces:

```ts
// cli.ts
export function cliCandidates(env: Record<string, string | undefined>, home: string): string[]
export function findCli(override: string, exists?: (p: string) => boolean): string | null
export function runCli(cli: string, args: string[], timeoutMs?: number): Promise<any>   // appends --json, resolves result, rejects with the CLI's error text
// actions.ts
export const SEND_MODE: { supported: boolean; from: string | null; replyTo: 'run' | 'orca_session_id' }  // from spike (e)
export function createActions(deps: {
  cli: () => string | null
  host: (method: string, params?: object) => Promise<any>
  find: (runId: string, agentId: string) => { run: RunView; agent: AgentView; transcriptPath: string | null } | null
  tailText: (path: string, maxBytes: number) => string
}): (req: ActionRequest) => Promise<ActionResult>
```

Linux candidates, in order: `env.ORCA_CLI_COMMAND` when it is an absolute path, `$XDG_CONFIG_HOME|~/.config/orca/linux-orca-cli-shim/orca`, `/opt/stably-orca/resources/bin/orca-ide`, `~/.config/orca/cli/bin/orca`, then `orca-ide` on PATH. Never `/usr/bin/orca`, never `orca` on PATH. macOS paths borrowed from the reference. Adjust the list to what spike check (d) recorded. `runCli` borrows the reference `run` without the Windows `.cmd` branch.

Action routes (design table): `openChat` and `openWorktree` call host `workspace.open({ workspaceId })` (a subagent uses its parent session's workspace); `readOutput` runs `orchestration worker-read --dispatch <id>` for workers and `tailText(path, 64 KiB)` for subagents and the coordinator, returned in `output`; `stop` runs `orchestration worker-stop --dispatch <id>`, workers only; `retry` sends `Retry task <title> (dispatch <id>)` and `merge` sends `Merge <name> into the run branch`, both with `orchestration send --to run:<runId> --subject <text> --body <text>`; `reply` sends the user's text to the coordinator, addressed `--to run:<runId>` or `--to orca_session_id:<coordinator>` per `SEND_MODE.replyTo`; `deny` runs `orchestration deny --dispatch <id> --prompt <approvalId> --reason <text>`; `resolveGate` runs `orchestration gate-resolve --id <gateId> --resolution <option>`; `reviewDiff` runs `file open-changed --worktree id:<workspaceId> --mode diff --focus` (the user asked to see it). `--from <SEND_MODE.from>` is added to send, deny and gate-resolve when `from` is set. When `SEND_MODE.supported` is false, `retry`, `merge`, `reply`, `deny` and `resolveGate` return `{ ok: false, error: 'not_supported' }`; the panel never calls them in that mode (Task 16). Every other failure returns the CLI's error text.

- [ ] **Step 1: Write the failing tests**

```ts
test('never returns /usr/bin/orca even when it is the only file that exists')
test('the shim wins over orca-ide when both exist')
test('a configured override wins when it exists')
test('returns null when nothing exists')
```

- [ ] **Step 2: Run them to verify they fail**

Run: `node --test src/cli.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** `src/cli.ts` and `src/actions.ts` (actions have no tests: wiring).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test src/cli.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/cli.ts src/cli.test.ts src/actions.ts
git commit -m "feat: find the orca CLI safely and route quick actions"
```

---

### Task 12: Worker wiring, manifest and snapshot publishing

**Files:**
- Create: `orca-plugin.json`, `src/worker.ts`

**Interfaces:**
- Consumes: everything from Tasks 3 and 6 to 11.
- Produces: the running plugin. Request handlers `river.snapshot`, `river.pickRun`, `river.visible`, `river.action`; post `river.changed`.

Manifest: `manifestVersion 2`, `id "agent-river"`, `name "Agent River"`, `version "0.1.0"`, `license "MIT"`, `engines.orca ">=1.4.277"`, `execution "trusted-worker"`, `pluginApi 1`, `main "src/worker.ts"`; `contributes.panels [{ id: "river", title: "Agent River", icon: "activity", entry: "panel/index.html" }]`; `commands [{ id: "agentRiver.open", title: "Agent River: Show panel" }]` (if spike (j) failed: `action: "sidebar.right.toggle"` instead); `statusBarItems [{ id: "river", text: "", icon: "activity", tone: "neutral", tooltip: "Agent River", command: "agentRiver.open" }]`; `events [{ on: "agent.status.changed" }, { on: "workspace.changed" }]`; `settings [{ key: "quietMinutes", title: "Quiet after (minutes)", type: "integer", default: 3, minimum: 1, maximum: 60 }, { key: "cliPath", title: "Orca CLI path (optional)", type: "string", default: "" }]`; `capabilities [agent:read, workspace:read, workspace:write, settings:own]`. Any later access change needs a new approval, so add nothing beyond this list.

Loop (design "Update loop"): open both readers once; every 2 s, re-read a database only when its `changed()` is true; the watcher reports grown transcripts, which go through `JsonlTail.read` and `applyEntry` (a `reset` rebuilds from `emptySummary()`); rescan `subagents/` of live sessions on each tick; recompute `buildSnapshot` every tick (pure and cheap, and Quiet minutes advance with time). Post `river.changed` only when the snapshot JSON without `at` differs, and at most once per second. Finished agents' files are read once and dropped from the watch list. The worker starts in hidden mode (it runs whenever the plugin is enabled, panel open or not) until the panel reports visible. `river.visible` with `false` calls `watcher.pause()` (hidden mode, design); on `true`, `resume()` and catch up from offsets. While hidden, an agent's `lastOutputAt` is the newer of its summary value and `watcher.mtime(path)`. `river.pickRun` sets `pickedRunId`, which `workspace.changed` clears. `deactivate` closes readers and the watcher.

- [ ] **Step 1: Write `orca-plugin.json` and `src/worker.ts`.**

- [ ] **Step 2: Validate the manifest**

Run: `orca plugin validate <dir> --json`
Expected: exit 0 or 3 (approval needed); no `plugin_invalid`.

- [ ] **Step 3: Load it** **[author]**

Run: `orca plugin dev load <dir> --json`, then the printed command with `--approve <fingerprint>`.
Expected: loaded, worker running, no errors in `orca plugin logs <key>`; note `<key>` from `orca plugin list --json`.

- [ ] **Step 4: Check the snapshot against the real data**

Run: `orca plugin dev request <dir> river.snapshot --json` with a live run going.
Expected: `run.agents` matches `orca orchestration run-show --id <runId> --json` for that run (same workers, follow-ups folded); statuses match what Orca's own sidebar shows; tokens non-zero for agents with transcripts.

- [ ] **Step 5: Commit**

```bash
git add orca-plugin.json src/worker.ts
git commit -m "feat: wire sources into the worker and publish snapshots"
```

---

### Task 13: Status bar item

**Files:**
- Modify: `src/domain/runs.ts`, `src/worker.ts`
- Test: none (trivial text; verified by shot)

**Interfaces:**
- Consumes: `Snapshot` (Task 2), worker loop (Task 12).
- Produces: `statusBarItem(s: Snapshot): { visible: boolean; text?: string; tone?: 'neutral' | 'warning' | 'danger' }` in `runs.ts`.

Text over all live runs: `2 need you · 5 working` (`1 needs you` for one), dropping a zero part (`5 working`); hidden when no run is live; tone `warning` while anything needs the user. Schema error: `river ?`, tone `danger`. The worker calls `statusBar.update({ id: 'river', ...item })` only when the item changed, and keeps doing so while the panel is hidden. The `agentRiver.open` command runs `runCli(cli, ['plugin', 'open', <key>, '--panel', 'river'])`, learning its own key the way spike check (j) recorded.

- [ ] **Step 1: Implement** `statusBarItem` and the update in the worker loop.
- [ ] **Step 2: Verify**

Run: `orca plugin shot <dir> --status-bar --json`, then read the PNG it names (under `<dir>/.orca/shots/`).
Expected: the item reads like `1 needs you · 2 working` during a live run; pressing it shows the panel.

- [ ] **Step 3: Commit**

```bash
git add src/domain/runs.ts src/worker.ts
git commit -m "feat: show live run counts in the status bar"
```

---

### Task 14: Panel shell

**Files:**
- Create: `panel/index.html`, `panel/app.js`, `panel/style.css`, `panel/format.js`, `panel/icons.js`, `panel/flow.js` (placeholder export), `panel/flow.css` (empty), `panel/timeline.js` (placeholder export), `panel/timeline.css` (empty), `panel/vendor/preact-htm.js`, `panel/vendor/LICENSE-preact`, `panel/vendor/LICENSE-htm`, `panel/fonts/Geist-Variable.woff2`, `panel/fonts/GeistMono-Variable.woff2`, `panel/fonts/OFL.txt`, `dev/preview.html`, `dev/fixtures/flow.json`, `dev/fixtures/two-runs.json`, `dev/fixtures/empty.json`, `dev/fixtures/schema-error.json`

**Interfaces:**
- Consumes: `Snapshot`, bridge names (Task 2).
- Produces: `App` in `app.js`; tab slots that render `Flow({ snap, now, act })` from `./flow.js` and `Timeline({ snap, now, act })` from `./timeline.js`, where `act(req: ActionRequest): Promise<ActionResult>` shows a toast with the result; `fmtK`, `clock`, `STATUS` (word and colour per `StatusKey`) in `format.js`; lucide paths in `icons.js` copied from the mockup's `icons()`.

Vendored libraries: fetch the `htm` package tarball with `npm pack htm@<latest 3.x>` into a scratch dir, copy `preact/standalone.module.js` to `panel/vendor/preact-htm.js`, put the version in a first-line comment, copy both licences. Verify: `node -e "import('/abs/panel/vendor/preact-htm.js').then(m => console.log(['html','render','useState','useEffect','useRef','useMemo'].every(k => k in m)))"` prints `true`. Fonts: `npm pack geist@<latest>`, list the tarball, copy the variable woff2 files for Geist and Geist Mono and the OFL licence. Task 19 lists both package versions in the README.

Shell (mockup `RunsDropdown.dc.html`, sidebar 320 to 420 px, designed at 380): tabs Flow and Timeline (chosen tab kept in `localStorage`, every access in try/catch); header with run title as a dropdown button listing `snap.runs` (dot, objective, `n needs you` or `working`, tokens), elapsed clock; a saffron button `<Other run> needs you` under the title when another run has `waitingCount > 0`, opening the list; tokens total, rate `/min`, `≈ $x est.`; model split line. Picking a run calls `river.pickRun`. States: loading, empty (`No live runs. Start a coordinator and its workers appear here.`), error banner from `snap.error` (Task 18 fills the copy). Bridge: `river.snapshot` on load, `orca.plugin.on('river.changed')`, `river.visible` on `visibilitychange` (if spike (i) passed). Clocks tick locally every second; the panel never polls. CSS tokens and keyframes copied from the mockup `<style>` block, including the reduced-motion block and the `.played` rule. `@font-face` for both fonts from `./fonts/`.

`dev/preview.html` loads `../panel/app.js` with a fake `window.orca` whose `plugin.request` answers from `dev/fixtures/<name>.json` (`?fixture=flow`). `flow.json` mirrors the mockup's synthetic run (same names, statuses and token counts) so geometry and visuals can be compared with the mockup.

- [ ] **Step 1: Vendor Preact + htm and the fonts, and verify the exports** (command above).
- [ ] **Step 2: Write the shell and the preview harness.**
- [ ] **Step 3: Verify in Orca's embedded browser**

Run: `python3 -m http.server 8765 -d <dir>` (background), open `http://localhost:8765/dev/preview.html?fixture=two-runs` in Orca's embedded browser (orca-cli skill), read the page text and console.
Expected: no console errors; header reads `Order export to CSV`, the other run's needs-you button, tokens, model split; `?fixture=empty` shows the empty state.

- [ ] **Step 4: Commit**

```bash
git add panel dev
git commit -m "feat(panel): add shell, run dropdown header and preview harness"
```

---

### Task 15: River geometry

**Files:**
- Create: `panel/river.js`
- Test: `panel/river.test.js`

**Interfaces:**
- Consumes: `AgentView` shape (Task 2).
- Produces:

```js
export function rowX(depth)                 // 66 for depth 0 and 1, then +30 per level, capped at depth 4
export function layoutFlow(agents, { collapseDone, focusId, filter }) // -> { rows: [{ id, top, ly, x, compact }], bands: [{ id, d, len, width, delay, flowing, durationS }], lake: { x, y, w }, height }
export function layoutTimeline(agents, { start, now, trackWidth }) // -> { lanes: [{ id, queue, run, wait, runLen }], ticks: [{ x, label }], nowX }
```

Constants from the mockup's `flowVals`: row heights full 72 (depth 0 and 1) or 68 (deeper), compact 32, needs-you card adds 80, first row at y 6, height = last bottom + 10; `boxLeft = rowX - 10`, `mouth = boxLeft - 2`; band width `max(2, tokensK * 0.05)` where tokensK counts the agent plus its descendants; worker strands start at x 46 going left with 1.5 px gaps, radius 8, from the coordinator's `ly`; child stems start at the parent's `rowX + 9` going left, radius 7, from the parent's `ly + 12`; strand path is the mockup's `strand()` and length its `strandLen()`; delays 150 + 80k (workers) and 520 + 100k (children); `durationS = 2.4 / rate`, `flowing` only when Working. Compact when `collapseDone`, status `done`, not focused and filter is not `done`. Every number `layoutFlow` and `layoutTimeline` return is rounded to one decimal, so tests compare exact values. Scaling: if a worker bundle with gaps exceeds 42 px (x 4 to 46), scale all its widths and gaps by one factor to fit, flooring widths at 1 px; a child bundle stays within `[boxLeft(parent) + 1, rowX(parent) + 9]` the same way. Timeline: mockup's `timelineVals` (label column 120, lanes 28 px, gap 2, `xOf` clamped to `[start, now]`); tick step is the smallest of 1, 2, 5, 10, 15, 30, 60, 120 minutes giving at most 5 ticks.

- [ ] **Step 1: Write the failing tests**

```js
test('mockup run reproduces the mockup geometry', () => {           // collapseDone true, same 9 agents and tokens
  assert.deepEqual(out.rows.map(r => r.top), [6, 78, 150, 182, 250, 402, 474, 542, 574])
  assert.equal(out.height, 656)
  assert.equal(band('api').d, 'M39.8 21.0 L39.8 85.0 Q39.8 93.0 47.8 93.0 L54 93.0')
  assert.equal(band('seed').d, 'M73.6 429.0 L73.6 482.0 Q73.6 489.0 80.6 489.0 L84 489.0')
  assert.deepEqual([out.lake.x, out.lake.y, out.lake.w], [6, 18, 48])
})
test('24 workers with 2M tokens each stay inside x >= 4, every width >= 1')
test('8 subagents under one worker stay right of the worker box')
test('depth 3 worker sits at x 126 and hangs from its parent stem')
test('a needs-you row is 80 px taller; a focused done row is not compact')
test('only Working bands flow; duration is 2.4 / rate')
test('timeline: queue segment only with queuedMs, wait segment only for Needs you, at most 5 ticks')
```

- [ ] **Step 2: Run them to verify they fail**

Run: `node --test panel/river.test.js`
Expected: FAIL.

- [ ] **Step 3: Implement** `panel/river.js` (pure, no DOM).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test panel/river.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add panel/river.js panel/river.test.js
git commit -m "feat(panel): compute river and timeline geometry"
```

---

### Task 16: Flow tab

**Files:**
- Modify: `panel/flow.js`, `panel/flow.css`; add `dev/fixtures/*.json` as needed

**Interfaces:**
- Consumes: `layoutFlow` (Task 15), `fmtK`, `clock`, `STATUS`, icons, `act` (Task 14), `Snapshot` (Task 2).
- Produces: `export function Flow({ snap, now, act })`.

Per the mockup's Flow view: status filter chips (`needs, working, quiet, blocked, done, failed` with counts), scope line (`Branch: <name> · Status: <word>` or `Select an agent to focus its branch`), `Show all`, `Collapse done` toggle (on by default) with the done count; the river SVG (bands keyed by agent id so CSS `d` transitions run, lake) under absolutely positioned rows. Row: status icon (Orca's), name, status word right-aligned (`Quiet 7m` for Quiet), step line, meta line `kind · model · tokens[ · rate k/min]` and the clock (`took`, `ran`, `waiting`, or running time), `no transcript` in the meta line when `transcript` is false. Clicking a row head focuses its branch. Quick actions on hover, focus-within or the focused row, chosen as in the mockup's `actionsFor`, with Stop for live workers only. Stop asks for confirmation inline first. Read output opens an inline monospace block under the row with the returned text. Needs-you card per `ask.kind` (design action table): `permission` shows `Open chat` (primary) and `Deny…` with a reason field; `question` shows `Open chat`; `gate` shows the question and one button per option; `idle` shows an inline reply field and `Send`. When `snap.sendSupported` is false, Retry, Merge, Reply, Deny and gate buttons become `Copy and open chat`: the click handler copies the prepared text with `document.execCommand('copy')` synchronously inside the click, then calls `openChat`. When `snap.cliFound` is false, CLI actions are disabled with the tooltip `Set the Orca CLI path in Agent River settings`.

- [ ] **Step 1: Implement** `Flow`.
- [ ] **Step 2: Verify in the preview** (Task 14 Step 3 server)

Open `dev/preview.html?fixture=flow` in Orca's embedded browser; read the page text and console; take one screenshot.
Expected: no console errors; rows, words and meta lines match `Flow.dc.html`; the `ui-export-button` card shows `Open chat` and `Deny…`; collapse and filter change the layout with transitions.

- [ ] **Step 3: Commit**

```bash
git add panel/flow.js panel/flow.css dev/fixtures
git commit -m "feat(panel): add the Flow tab with quick actions"
```

---

### Task 17: Timeline tab

**Files:**
- Modify: `panel/timeline.js`, `panel/timeline.css`

**Interfaces:**
- Consumes: `layoutTimeline` (Task 15), format helpers (Task 14).
- Produces: `export function Timeline({ snap, now, act })`.

Per the mockup's Timeline view: legend (queued, running with colour as status, waiting for you), minute ticks, `now` line, one lane per agent (label indented 12 px per depth, queue dots, run bar in status colour with the current when Working, dashed saffron wait segment), and a detail section for the selected lane: name, status word, `kind · model`, and facts `Sent by`, `Queued before start`, `Running for` / `Ran for` / `Ran, then waiting`, `Tokens`, `Cache hit`, `Spawned`.

- [ ] **Step 1: Implement** `Timeline`.
- [ ] **Step 2: Verify in the preview**

Open `dev/preview.html?fixture=flow`, switch to Timeline; read text and console; one screenshot.
Expected: no console errors; lanes and detail match `Flow.dc.html`'s Timeline.

- [ ] **Step 3: Commit**

```bash
git add panel/timeline.js panel/timeline.css
git commit -m "feat(panel): add the Timeline tab"
```

---

### Task 18: Errors end to end

**Files:**
- Modify: `src/worker.ts`, `panel/app.js`, `panel/style.css`, `dev/fixtures/schema-error.json`

**Interfaces:**
- Consumes: `SnapshotError` (Task 2), readers (Tasks 7, 8), `statusBarItem` (Task 13).

- Schema check fails: the worker never throws from `activate`; it posts a snapshot with `error`, fills `orcaVersion` from `process.env.ORCA_APP_VERSION` when present, sets the status bar to `river ?`, and retries opening the database every 30 s. The panel banner reads `Orca <version> changed <table>; tree unavailable.` and lists the missing columns.
- `unreadable`: banner `Cannot read <db>: <message>`.
- CLI not found: as in Task 16 (disabled with tooltip).
- Missing transcript: `no transcript` in the meta line (Task 16); tree and status still work.
- Every action shows a toast with `message` on success or the CLI's error text on failure.

- [ ] **Step 1: Implement.**
- [ ] **Step 2: Verify**

Open `dev/preview.html?fixture=schema-error`. Expected: the banner names the table, columns and version. Then `orca plugin dev request <dir> river.action --data '{"action":"stop","runId":"x","agentId":"d:none"}' --json`. Expected: `{ ok: false, error: ... }` with readable text, no crash in `orca plugin logs <key>`.

- [ ] **Step 3: Commit**

```bash
git add src/worker.ts panel dev/fixtures/schema-error.json
git commit -m "feat: report schema, CLI and action errors in the panel"
```

---

### Task 19: README and docs

**Files:**
- Modify: `README.md`, `PRODUCT.md`, `docs/brief.md`, `docs/superpowers/specs/2026-11-27-agent-river-v1-design.md`

- `README.md`: status (v1), what it shows, install (`orca plugin install <path or owner/repo>`) and dev loop (`orca plugin dev watch <dir>`), the settings (`quietMinutes`, `cliPath`), what it reads (two databases read-only, transcripts under `~/.claude/projects`) and what it never touches, quick actions and their CLI routes, tests (`npm test`), third-party code (Preact, htm: MIT; Geist: OFL; ideas from orca-subagent-graph: MIT).
- `PRODUCT.md`: the platform line says "TSX components panel"; change it to an html panel with a trusted worker.
- `docs/brief.md`: the open questions answered by the spike and v1 point to the design's findings section.
- Design doc: copy this plan's "Choices where the design was open" into "Left to the builder", as decided.

- [ ] **Step 1: Edit the docs.**
- [ ] **Step 2: Check prose**: `grep -n '—' README.md PRODUCT.md docs/brief.md docs/superpowers/specs/2026-11-27-agent-river-v1-design.md` returns nothing new.
- [ ] **Step 3: Commit**

```bash
git add README.md PRODUCT.md docs
git commit -m "docs: describe v1 install, data sources and settings"
```

---

### Task 20: Final visual and live check

**Files:** none, unless a fix is needed (commit fixes with their own `fix:` commits).

- [ ] **Step 1: Stage a real run** **[author]**: a coordinator chat that dispatches two workers, one of which starts its own worker (nested), one worker that spawns a subagent, and one permission prompt. Nested workers do not exist in the author's current data, so this is the only live check of that path; if it cannot be staged, say so in the final report.
- [ ] **Step 2: Panel shot**

Run: `orca plugin shot <dir> --panel river --width 380 --json`, then read the PNG it names.
Expected: `errors` empty, `settled` true; compare with `Flow.dc.html`: status words and icons, saffron card for the permission prompt, nested worker indented with its stem, bands flowing only for Working agents.

- [ ] **Step 3: Timeline shot**: switch to Timeline in the panel once (the tab is remembered), shoot again with `--out <dir>/.orca/shots/river-timeline.png`. `plugin shot` cannot drive an html panel, so the open run dropdown is checked by eye in Orca or with `orca plugin dev inspect <key>`.
- [ ] **Step 4: Status bar shot**: `orca plugin shot <dir> --status-bar --json`.
- [ ] **Step 5: Cost check**: with the run live and the panel open, find the worker with `pgrep -af worker.ts` (the line naming `<dir>`), then `ps -o %cpu= -p <pid>` every 5 s for a minute. Expected: average under 2 %. Hide the panel and confirm it drops.
- [ ] **Step 6: Exercise each quick action once** on the staged run and confirm the toast text and the effect in Orca.
