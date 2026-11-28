export type AgentKind = 'coordinator' | 'worker' | 'session' | 'subagent' // session: a chat in an ad-hoc run
export type StatusKey = 'needs' | 'working' | 'quiet' | 'blocked' | 'done' | 'failed'
export type DispatchStatus = 'pending' | 'dispatched' | 'completed' | 'failed' | 'circuit_broken'
export type TaskStatus = 'pending' | 'ready' | 'dispatched' | 'completed' | 'failed' | 'blocked'
export type OrcaState = { state: 'working' | 'blocked' | 'waiting' | 'done'; since: number }

// Rows as the sources hand them to the domain. Times are epoch ms.
// A workspaceId is Orca's id as agent-session-domain.db and agent.status.changed carry it, not
// workspace.list's `identity:wt2:local:<uuid>`: `<repoId>::<path>` for a worktree (the form
// `file open-changed --worktree id:` takes), `folder:<uuid>` for a folder workspace (no path, no diff).
export type RunRow = {
  id: string; objective: string; coordinatorOrcaSessionId: string | null
  coordinatorHandle: string | null // runs.coordinator_handle: a terminal coordinator's handle, null for a chat; `--from` for gate-resolve and deny
  createdAt: number; updatedAt: number
}
export type TaskRow = { id: string; runId: string; parentId: string | null; title: string | null; status: TaskStatus; createdAt: number; completedAt: number | null }
export type DispatchRow = {
  id: string; runId: string; taskId: string
  assigneeOrcaSessionId: string | null; creatorOrcaSessionId: string | null
  creatorDispatchId: string | null; followUpOfDispatchId: string | null; retryOfDispatchId: string | null
  status: DispatchStatus; createdAt: number; dispatchedAt: number | null; completedAt: number | null
}
export type GateRow = {
  id: string; runId: string; taskId: string; question: string; options: string[]; status: 'pending' | 'resolved' | 'timeout'
  createdAt: number | null; resolvedAt: number | null // null when the table lacks the column
}
export type QuestionRow = { messageId: string; runId: string; dispatchId: string; status: 'pending' | 'answered' | 'closed' }
export type ApprovalRow = { approvalId: string; dispatchId: string; title: string; detail: string | null }
export type SessionInfo = {
  orcaSessionId: string; claudeSessionIds: string[]; workspaceId: string | null; path: string | null; open: boolean // workspaceId: see the note above RunRow
  title: string | null; createdAt: number | null // the chat's conversation name and when Orca created it
}
// A Git worktree from `orca worktree list`, with its lineage parent. `createdBy` is the Orca session
// id that `lineage.createdByTerminalHandle` names as `orca_session_id:<id>`, else null.
export type WorktreeRow = { id: string; name: string; parentId: string | null; orchestrationRunId: string | null; createdBy: string | null }
export type SubagentMeta = {
  agentId: string; agentType: string; description: string; toolUseId: string; spawnDepth: number; finished: boolean
  lastWriteAt: number | null // mtime of the subagent's transcript, null when it has none yet
}

export type ModelUsage = { input: number; output: number; cacheRead: number; cacheCreation: number }
export type Usage = Record<string, ModelUsage> // key: model family ('Opus', 'Sonnet', 'Haiku', 'Fable' or the raw id)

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
  subagents: Map<string, SubagentMeta[]>             // by parent Claude session id; every open chat and run session
  orcaStates: Map<string, OrcaState>                 // by Claude session id
  worktrees: WorktreeRow[]                           // empty without a CLI
  focusedWorkspaceId: string | null                 // see the note above RunRow
  pickedRunId: string | null
}

// Snapshot posted to the panel.
export type Ask =
  | { kind: 'permission'; text: string; approvalId: string | null }
  | { kind: 'question'; text: string }
  | { kind: 'gate'; gateId: string; text: string; options: string[]; resolvable: boolean } // resolvable: the run has a coordinator handle for gate-resolve --from; else Open chat
  | { kind: 'idle'; text: string }
export type AgentView = {
  id: string                       // `c:<runId>` | `d:<rootDispatchId>` | `o:<orcaSessionId>` (ad-hoc) | `s:<agentId>`
  kind: AgentKind; name: string; parentId: string | null; depth: number
  model: string | null; status: StatusKey; quietMin: number | null; step: string; ask: Ask | null
  startedAt: number | null; endedAt: number | null; queuedMs: number | null; waitingSince: number | null
  tokens: number; cacheRead: number; cacheHitPct: number | null; costUsd: number | null; rateKPerMin: number
  transcript: boolean
  dispatchId: string | null        // latest dispatch of the folded node; actions target it
  workspaceId: string | null; orcaSessionId: string | null  // workspaceId: see the note above RunRow
  lastOutputAt: number | null      // newest transcript line; the panel asks for the steps again when it moves
}
export type RunView = {
  id: string; objective: string; createdAt: number; waitingCount: number
  adhoc: boolean                   // not an orchestration run: worktree lineage (`adhoc:<worktreeId>`) or a chat's subagents (`adhoc:session:<orcaSessionId>`)
  allowedActions: ActionName[] | null // the only actions the worker takes on this run's agents; null: every action
  tokens: number; costUsd: number | null; rateKPerMin: number
  byModel: { model: string; tokens: number }[]
  agents: AgentView[]              // depth-first pre-order; siblings: workers by dispatch time, then subagents
  activity: ActivityEvent[]        // newest first, at most 10
}
// name: the worker or agent, or the gate's question. agentId: the node the event belongs to, if any.
export type ActivityEvent = {
  at: number; kind: 'dispatched' | 'done' | 'failed' | 'needs' | 'gateOpened' | 'gateResolved' | 'quiet'
  name: string; agentId: string | null
}
// One line of the dock's step list. error: a failed tool result's first line.
export type Step = { at: number; kind: 'tool' | 'text' | 'error'; text: string }
export type RunSummary = { id: string; objective: string; adhoc: boolean; waitingCount: number; workingCount: number; tokens: number }
export type SnapshotError =
  | { kind: 'schema'; db: string; missing: string[]; orcaVersion: string | null }
  | { kind: 'unreadable'; db: string; message: string }
export type Snapshot = {
  at: number; run: RunView | null; runs: RunSummary[]
  error: SnapshotError | null; cliFound: boolean; sendSupported: boolean
}

// Panel <-> worker bridge.
// plugin.request names: 'river.snapshot' (null) -> Snapshot; 'river.pickRun' ({ runId }) -> Snapshot;
// 'river.action' (ActionRequest) -> ActionResult;
// 'river.agentSteps' ({ runId, agentId }) -> { steps: Step[] }: the agent's last steps from the end of
// its own transcript only, read in windows of 64, 128, then 256 KiB until 8 steps are found, then
// up to 1 MiB when none is; empty without a transcript or for an unknown agent.
// panels.post name: 'river.changed', payload Snapshot.
export type ActionName = 'openChat' | 'openWorktree' | 'readOutput' | 'stop' | 'retry' | 'merge' | 'reviewDiff' | 'reply' | 'deny' | 'resolveGate'
export type ActionRequest = { action: ActionName; runId: string; agentId: string; text?: string; option?: string; gateId?: string }
export type ActionResult = { ok: true; message: string; output?: string } | { ok: false; error: string }
