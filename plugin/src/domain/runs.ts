import type {
  AgentView, DispatchRow, OrcaState, RunRow, RunSummary, RunView, Snapshot, SnapshotError, StatusKey, TranscriptSummary, Usage, World
} from './types.ts'
import { buildActivity } from './activity.ts'
import { deriveStatus, gateAsk } from './status.ts'
import type { StatusInput, StatusResult } from './status.ts'
import { ADHOC_ACTIONS, adhocRuns, holdsSubagents, runSessions, SUBAGENT_TAIL_MIN, subagentRuns } from './adhoc.ts'
import type { AdhocRun } from './adhoc.ts'
import { buildSessionTree, buildTree } from './tree.ts'
import type { TreeNode } from './tree.ts'
import { ACTIVITY_WINDOW_MS } from './time.ts'
import { rateKPerMin } from './transcript.ts'
import { costUsd, shownTokens, sumUsage, totalShown } from './usage.ts'

export type SnapshotOptions = { quietMin: number; subagentTailMin: number; cliFound: boolean; sendSupported: boolean; error: SnapshotError | null }

const MODEL_ORDER = ['Opus', 'Sonnet', 'Haiku']

const taskOpen = (status: string) => status !== 'completed' && status !== 'failed'
const dispatchActive = (d: DispatchRow) => d.status === 'pending' || d.status === 'dispatched'
const ended = (s: StatusKey) => s === 'done' || s === 'failed'

// Recent transcript activity keeps a run live even when its coordinator chat has no tab row
// (spike check h). Open work counts only while the coordinator chat is open, so a run whose
// coordinator id is null (none recorded, or a stale generation) is live from activity alone and an
// abandoned run with a stuck dispatch ages out.
export function isLive(world: World, run: RunRow, now: number): boolean {
  const last = lastActivity(world, runSessionIds(world, run))
  if (last !== null && now - last <= ACTIVITY_WINDOW_MS) return true
  const id = run.coordinatorOrcaSessionId
  if (id === null || world.sessions.get(id)?.open !== true) return false
  return world.tasks.some((t) => t.runId === run.id && taskOpen(t.status)) ||
    world.dispatches.some((d) => d.runId === run.id && dispatchActive(d))
}

// When an Orca session's transcript was last written, for a session whose transcript the world
// does not hold yet; null when unknown.
export type LastWrite = (orcaSessionId: string) => number | null

// Every member of an ad-hoc run has its chat open, so an open chat alone is no sign of work: the
// run is live while a member is busy in Orca, wrote its transcript within the activity window, or
// holds a subagent (subagentHolds).
export function isAdhocLive(world: World, adhoc: AdhocRun, now: number, tailMs: number, lastWrite: LastWrite = () => null): boolean {
  const ids = adhoc.members.map((m) => m.orcaSessionId)
  if (ids.some((id) => holdsSubagents(world, id, now, tailMs))) return true
  const busy = ids.some((id) => {
    const state = newestState(world, world.sessions.get(id)?.claudeSessionIds ?? [])?.state
    return state !== undefined && state !== 'done'
  })
  if (busy) return true
  const recent = (at: number | null) => at !== null && now - at <= ACTIVITY_WINDOW_MS
  return recent(lastActivity(world, ids)) || ids.some((id) => recent(lastWrite(id)))
}

// A live run with the row it is built on: an orchestration run's own row, or for an ad-hoc run a
// stand-in row (see adhocRow).
export type LiveRun = { row: RunRow; adhoc: AdhocRun | null }

export type LiveOptions = { subagentTailMin?: number; lastWrite?: LastWrite }

// Orchestration runs, then lineage ad-hoc runs, then chats that are ad-hoc runs through their
// subagents alone. A session that a live run or any lineage run holds is not made a subagent run, so
// a lineage member's subagents keep its lineage run live instead.
export function liveRuns(world: World, now: number, opts: LiveOptions = {}): LiveRun[] {
  const tailMs = (opts.subagentTailMin ?? SUBAGENT_TAIL_MIN) * 60_000
  const live = world.runs.filter((r) => isLive(world, r, now))
  const liveIds = new Set(live.map((r) => r.id))
  const lineage = adhocRuns(world, liveIds)
  const taken = runSessions(world, liveIds)
  for (const a of lineage) for (const m of a.members) taken.add(m.orcaSessionId)
  return [
    ...live.map((row) => ({ row, adhoc: null })),
    ...[...lineage.filter((a) => isAdhocLive(world, a, now, tailMs, opts.lastWrite)), ...subagentRuns(world, taken, now, tailMs)]
      .map((a) => ({ row: adhocRow(world, a, now), adhoc: a }))
  ]
}

// The Orca sessions whose transcripts the worker reads: every run's coordinator and assignees, as
// a run's liveness comes from its transcripts, and the members of live ad-hoc runs. An ad-hoc run's
// transcripts are not read until it is live, so `lastWrite` and the subagent metas tell it without them.
export function transcriptSessions(world: World, now: number, opts: LiveOptions): Set<string> {
  const ids = new Set<string>()
  for (const r of world.runs) if (r.coordinatorOrcaSessionId) ids.add(r.coordinatorOrcaSessionId)
  for (const d of world.dispatches) if (d.assigneeOrcaSessionId) ids.add(d.assigneeOrcaSessionId)
  for (const { adhoc } of liveRuns(world, now, opts)) for (const m of adhoc?.members ?? []) ids.add(m.orcaSessionId)
  return ids
}

export function buildSnapshot(world: World, now: number, opts: SnapshotOptions): Snapshot {
  const built = liveRuns(world, now, { subagentTailMin: opts.subagentTailMin }).map(({ row, adhoc }) => buildRun(world, row, now, opts.quietMin, adhoc))
  built.sort((a, b) => b.lastActivity - a.lastActivity)
  const focused = world.focusedWorkspaceId
  const waiting = built.filter((b) => b.waitingSince !== null).sort((a, b) => b.waitingSince! - a.waitingSince!)
  const shown =
    built.find((b) => b.view.id === world.pickedRunId) ??
    // A coordinator's worktree can also be an ad-hoc run's top; the orchestration run wins it.
    (focused !== null ? built.find((b) => b.workspaceId === focused && !b.view.adhoc) ?? built.find((b) => b.workspaceId === focused) : undefined) ??
    waiting[0] ??
    built[0]
  const runs: RunSummary[] = [...built]
    .sort((a, b) => Number(b.view.waitingCount > 0) - Number(a.view.waitingCount > 0))
    .map(({ view }) => ({
      id: view.id, objective: view.objective, adhoc: view.adhoc, waitingCount: view.waitingCount,
      workingCount: view.agents.filter((a) => a.status === 'working').length, tokens: view.tokens
    }))
  return { at: now, run: shown?.view ?? null, runs, error: opts.error, cliFound: opts.cliFound, sendSupported: opts.sendSupported }
}

export type StatusBarItem = { visible: boolean; text?: string; tone?: 'neutral' | 'warning' | 'danger' }

// Counts over every live run, not only the shown one. A live run with nobody working or waiting
// still shows, so the item does not vanish while a run is open.
export function statusBarItem(s: Snapshot): StatusBarItem {
  if (s.error) return { visible: true, text: 'river ?', tone: 'danger' }
  if (s.runs.length === 0) return { visible: false }
  const needs = s.runs.reduce((n, r) => n + r.waitingCount, 0)
  const working = s.runs.reduce((n, r) => n + r.workingCount, 0)
  const parts: string[] = []
  if (needs > 0) parts.push(`${needs} ${needs === 1 ? 'needs' : 'need'} you`)
  if (working > 0) parts.push(`${working} working`)
  if (parts.length === 0) parts.push(s.runs.length === 1 ? '1 live run' : `${s.runs.length} live runs`)
  return { visible: true, text: parts.join(' · '), tone: needs > 0 ? 'warning' : 'neutral' }
}

type BuiltRun = { view: RunView; lastActivity: number; waitingSince: number | null; workspaceId: string | null }

// The run row an ad-hoc run is built on: no tasks or dispatches carry its id, and its root session
// stands where a coordinator would, so the focused worktree finds it.
function adhocRow(world: World, a: AdhocRun, now: number): RunRow {
  const root = a.members[0].orcaSessionId
  const createdAt = world.sessions.get(root)?.createdAt ?? now
  return { id: a.id, objective: a.title, coordinatorOrcaSessionId: root, coordinatorHandle: null, createdAt, updatedAt: createdAt }
}

function buildRun(world: World, run: RunRow, now: number, quietMin: number, adhoc: AdhocRun | null): BuiltRun {
  const tasks = world.tasks.filter((t) => t.runId === run.id)
  const dispatches = world.dispatches.filter((d) => d.runId === run.id)
  const titleOf = new Map(tasks.map((t) => [t.id, t.title]))
  const claudeIds = (orcaSessionId: string | null) => (orcaSessionId ? world.sessions.get(orcaSessionId)?.claudeSessionIds ?? [] : [])
  const workspaceOf = (orcaSessionId: string | null) => (orcaSessionId ? world.sessions.get(orcaSessionId)?.workspaceId ?? null : null)

  const subagentsOf = (orcaSessionId: string) =>
    claudeIds(orcaSessionId).flatMap((cid) =>
      (world.subagents.get(cid) ?? []).map((meta) => ({
        meta, claudeSessionId: cid, spawned: world.transcripts.get('sub:' + meta.agentId)?.spawnedToolUseIds ?? []
      }))
    )
  const nodes = adhoc ? buildSessionTree(adhoc.members, subagentsOf) : buildTree(run, dispatches, subagentsOf)
  const sessionName = new Map(adhoc?.members.map((m) => [m.orcaSessionId, m.name]) ?? [])
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const children = new Map<string, TreeNode[]>()
  for (const n of nodes) if (n.parentId) children.set(n.parentId, [...(children.get(n.parentId) ?? []), n])
  const kids = (n: TreeNode) => children.get(n.id) ?? []
  const subagentsUnder = (n: TreeNode): TreeNode[] => kids(n).filter((c) => c.kind === 'subagent').flatMap((c) => [c, ...subagentsUnder(c)])

  const runHasOpenTasks = tasks.some((t) => taskOpen(t.status))
  const runDone = tasks.length > 0 && !runHasOpenTasks && !dispatches.some(dispatchActive)
  const pendingGates = world.gates.filter((g) => g.runId === run.id && g.status === 'pending')
  const workerTasks = new Set(nodes.flatMap((n) => (n.kind === 'worker' ? [n.dispatches.at(-1)!.taskId] : [])))
  // A gate on a task no worker node holds would be shown nowhere, so the coordinator carries it.
  const orphanGate = pendingGates.find((g) => !workerTasks.has(g.taskId)) ?? null

  const views = new Map<string, AgentView>()
  const lastOutput = new Map<string, number | null>()
  const usageOf = new Map<string, Usage>()
  // Reverse pre-order visits every descendant before its ancestor, so child statuses are known.
  for (const node of [...nodes].reverse()) {
    const sessionIds = node.kind === 'subagent' ? [] : claudeIds(node.orcaSessionId)
    const keys = node.subagent ? ['sub:' + node.subagent.meta.agentId] : sessionIds
    const t = transcripts(world, keys, now)
    const usage = node.earlierSessionIds.reduce((u, s) => sumUsage(u, transcripts(world, claudeIds(s), now).usage), t.usage)
    const liveWorkers = (node.kind === 'coordinator' ? nodes : kids(node))
      .filter((c) => (c.kind === 'worker' || c.kind === 'session') && !ended(views.get(c.id)!.status))
      .map((c) => views.get(c.id)!.name)
    const liveSubagents = subagentsUnder(node)
      .filter((c) => !ended(views.get(c.id)!.status))
      .map((c) => ({ name: views.get(c.id)!.name, lastOutputAt: lastOutput.get(c.id) ?? null }))

    const first = node.dispatches[0] as DispatchRow | undefined
    const last = node.dispatches.at(-1)
    const dispatchIds = new Set(node.dispatches.map((d) => d.id))
    const orca = node.kind === 'subagent' ? null : newestState(world, sessionIds)
    const sub = node.subagent
    const spawner = sub ? [sub.claudeSessionId, ...(byId.get(node.parentId!)?.subagent ? ['sub:' + byId.get(node.parentId!)!.subagent!.meta.agentId] : [])] : []

    let name: string
    let startedAt: number | null
    if (node.kind === 'coordinator') {
      name = 'Coordinator'
      startedAt = run.createdAt
    } else if (sub) {
      name = sub.meta.description || sub.meta.agentType
      startedAt = t.newest?.firstAt ?? null
    } else if (node.kind === 'session') {
      name = sessionName.get(node.orcaSessionId!)!
      startedAt = world.sessions.get(node.orcaSessionId!)?.createdAt ?? t.newest?.firstAt ?? null
    } else {
      name = titleOf.get(first!.taskId) ?? first!.id
      startedAt = first!.dispatchedAt ?? first!.createdAt
    }

    const input: StatusInput = {
      kind: node.kind,
      dispatchStatus: last?.status ?? null,
      superseded: node.superseded,
      subagentFinished: sub ? sub.meta.finished : null,
      subagentErrored: sub !== null && spawner.some((k) => world.transcripts.get(k)?.erroredToolUseIds.includes(sub.meta.toolUseId)),
      orca,
      approval: world.approvals.find((a) => dispatchIds.has(a.dispatchId)) ?? null,
      gate: last ? pendingGates.find((g) => g.taskId === last.taskId) ?? null : node.kind === 'coordinator' ? orphanGate : null,
      gateResolvable: run.coordinatorHandle !== null,
      openQuestion: world.questions.some((q) => dispatchIds.has(q.dispatchId) && q.status === 'pending'),
      ask: t.newest?.ask?.text ?? null,
      liveChildWorkers: liveWorkers,
      runDone, runHasOpenTasks,
      startedAt, lastOutputAt: t.newest?.lastOutputAt ?? null,
      liveSubagents,
      step: t.newest?.step ?? null, now, quietMin
    }
    const sessionless = node.kind === 'coordinator' && (run.coordinatorOrcaSessionId === null || (!t.found && orca === null))
    const s = sessionless ? sessionlessCoordinator(input, [...lastOutput.values()]) : deriveStatus(input)

    let endedAt: number | null = null
    if (last) endedAt = last.completedAt
    else if ((sub || node.kind === 'session') && ended(s.status)) endedAt = t.newest?.lastOutputAt ?? null

    let workspaceId: string | null
    if (sub) {
      let owner = byId.get(node.parentId!)!
      while (owner.subagent) owner = byId.get(owner.parentId!)!
      workspaceId = workspaceOf(owner.orcaSessionId)
    } else {
      workspaceId = workspaceOf(last ? last.assigneeOrcaSessionId : node.orcaSessionId)
    }

    lastOutput.set(node.id, t.newest?.lastOutputAt ?? null)
    usageOf.set(node.id, usage)
    views.set(node.id, {
      id: node.id, kind: node.kind, name, parentId: node.parentId, depth: node.depth,
      model: t.newest?.model ?? null, status: s.status, quietMin: s.quietMin, step: s.step, ask: s.ask,
      startedAt, endedAt,
      queuedMs: first && first.dispatchedAt !== null ? first.dispatchedAt - first.createdAt : null,
      waitingSince: s.status === 'needs' ? orca?.since ?? null : null,
      tokens: totalShown(usage), ...cacheOf(usage), costUsd: costUsd(usage),
      rateKPerMin: t.rate,
      transcript: t.found,
      dispatchId: last?.id ?? null,
      workspaceId, orcaSessionId: node.orcaSessionId,
      lastOutputAt: t.newest?.lastOutputAt ?? null
    })
  }

  const agents = nodes.map((n) => views.get(n.id)!)
  let total: Usage = {}
  for (const u of usageOf.values()) total = sumUsage(total, u)
  const rank = (m: string) => (MODEL_ORDER.includes(m) ? MODEL_ORDER.indexOf(m) : MODEL_ORDER.length)
  const byModel = Object.entries(total)
    .map(([model, m]) => ({ model, tokens: shownTokens(m) }))
    .filter((x) => x.tokens > 0)
    .sort((a, b) => rank(a.model) - rank(b.model) || b.tokens - a.tokens)
  const waits = agents.filter((a) => a.status === 'needs')
  const since = waits.map((a) => a.waitingSince).filter((x): x is number => x !== null)

  return {
    view: {
      id: run.id, objective: run.objective, createdAt: run.createdAt, waitingCount: waits.length, adhoc: adhoc !== null,
      allowedActions: adhoc ? [...ADHOC_ACTIONS] : null,
      tokens: totalShown(total), costUsd: costUsd(total),
      rateKPerMin: agents.filter((a) => a.status === 'working').reduce((sum, a) => sum + a.rateKPerMin, 0),
      byModel, agents,
      activity: buildActivity({
        dispatches, gates: world.gates.filter((g) => g.runId === run.id), agents, quietMin,
        agentOfDispatch: new Map(nodes.flatMap((n) => n.dispatches.map((d) => [d.id, n.id] as const)))
      })
    },
    lastActivity: lastActivity(world, adhoc ? adhoc.members.map((m) => m.orcaSessionId) : runSessionIds(world, run)) ?? run.updatedAt,
    waitingSince: since.length ? Math.max(...since) : null,
    workspaceId: workspaceOf(run.coordinatorOrcaSessionId)
  }
}

// A coordinator with no session to read (a terminal coordinator, or a null or stale id) has no
// idle signal, so it never needs the user on its own; only a gate it carries does. Its quiet time
// counts from the run's newest output, since it has none of its own.
function sessionlessCoordinator(i: StatusInput, agentOutputs: (number | null)[]): StatusResult {
  if (i.runDone) return { status: 'done', step: '', ask: null, quietMin: null }
  if (i.gate) return { status: 'needs', step: i.gate.question, ask: gateAsk(i.gate, i.gateResolvable), quietMin: null }
  const n = i.liveChildWorkers.length
  if (n > 0) return { status: 'blocked', step: n === 1 ? `Waiting for its worker ${i.liveChildWorkers[0]}` : `Waiting for ${n} workers`, ask: null, quietMin: null }
  const outputs = agentOutputs.filter((x): x is number => x !== null)
  const last = outputs.length ? Math.max(...outputs) : null
  return { status: 'quiet', step: 'No transcript', ask: null, quietMin: last === null ? null : Math.floor((i.now - last) / 60_000) }
}

type Transcripts = {
  found: boolean; newest: TranscriptSummary | null; usage: Usage; rate: number
}

// Several Claude ids per Orca session after /clear: usage adds up, the rest comes from the newest.
function transcripts(world: World, keys: string[], now: number): Transcripts {
  let newest: TranscriptSummary | null = null
  let usage: Usage = {}
  let rate = 0
  let found = false
  for (const k of keys) {
    const s = world.transcripts.get(k)
    if (!s) continue
    found = true
    if (!newest || (s.lastOutputAt ?? -Infinity) >= (newest.lastOutputAt ?? -Infinity)) newest = s
    usage = sumUsage(usage, s.usage)
    rate += rateKPerMin(s, now)
  }
  return { found, newest, usage, rate }
}

function cacheOf(usage: Usage): { cacheRead: number; cacheHitPct: number | null } {
  let cacheRead = 0
  let prompt = 0
  for (const m of Object.values(usage)) {
    cacheRead += m.cacheRead
    prompt += m.input + m.cacheRead + m.cacheCreation
  }
  return { cacheRead, cacheHitPct: prompt > 0 ? Math.round((cacheRead / prompt) * 100) : null }
}

// A cleared transcript's Claude id can keep an old state; the newest one is the session's.
function newestState(world: World, claudeIds: string[]): OrcaState | null {
  let best: OrcaState | null = null
  for (const id of claudeIds) {
    const s = world.orcaStates.get(id)
    if (s && (!best || s.since >= best.since)) best = s
  }
  return best
}

function runSessionIds(world: World, run: RunRow): Set<string> {
  const orcaIds = new Set<string>()
  if (run.coordinatorOrcaSessionId) orcaIds.add(run.coordinatorOrcaSessionId)
  for (const d of world.dispatches) if (d.runId === run.id && d.assigneeOrcaSessionId) orcaIds.add(d.assigneeOrcaSessionId)
  return orcaIds
}

function lastActivity(world: World, orcaIds: Iterable<string>): number | null {
  let last: number | null = null
  const see = (key: string) => {
    const at = world.transcripts.get(key)?.lastOutputAt ?? null
    if (at !== null && (last === null || at > last)) last = at
  }
  for (const id of orcaIds) {
    for (const cid of world.sessions.get(id)?.claudeSessionIds ?? []) {
      see(cid)
      for (const m of world.subagents.get(cid) ?? []) see('sub:' + m.agentId)
    }
  }
  return last
}
