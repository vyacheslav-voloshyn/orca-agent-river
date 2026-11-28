import type { ActionName, SessionInfo, SubagentMeta, World, WorktreeRow } from './types.ts'
import { ACTIVITY_WINDOW_MS } from './time.ts'

// Chats started without orchestration are linked only through worktree lineage. A member is an
// open Claude chat that no live run uses as coordinator or assignee, in a worktree that is not cut. A
// worktree is cut when its lineage names a live run or it holds a live run's assignee, so no
// session is shown in a run and an ad-hoc run at once; the coordinator's worktree is kept, and
// only the coordinator session is excluded. A run that is not live is not shown, so its sessions
// and worktrees are free.
// A chat outside both, whose subagents run or finished within the tail, is an ad-hoc run of its own
// (subagentRuns).
export type AdhocMember = { orcaSessionId: string; parentOrcaSessionId: string | null; name: string }
export type AdhocRun = {
  id: string            // `adhoc:<top worktree id>`, or `adhoc:session:<orcaSessionId>` for a subagent run
  title: string
  workspaceId: string | null // the top worktree, or the chat's workspace for a subagent run
  members: AdhocMember[] // depth-first pre-order, the root first
}

// An ad-hoc run is linked only through worktree lineage, so the plugin only opens and reads its chats.
export const ADHOC_ACTIONS: readonly ActionName[] = ['openChat', 'readOutput']

// How long a chat stays an ad-hoc run after its last subagent finished, unless the setting says otherwise.
export const SUBAGENT_TAIL_MIN = 10

const MAX_WALK = 64

const byCreated = (a: SessionInfo, b: SessionInfo) =>
  (a.createdAt ?? Infinity) - (b.createdAt ?? Infinity) || (a.orcaSessionId < b.orcaSessionId ? -1 : a.orcaSessionId > b.orcaSessionId ? 1 : 0)

// The sessions a live run holds: its coordinator and every assignee.
export function runSessions(world: Pick<World, 'runs' | 'dispatches'>, liveRunIds: ReadonlySet<string>): Set<string> {
  const ids = new Set<string>()
  for (const r of world.runs) if (liveRunIds.has(r.id) && r.coordinatorOrcaSessionId) ids.add(r.coordinatorOrcaSessionId)
  for (const d of world.dispatches) if (liveRunIds.has(d.runId) && d.assigneeOrcaSessionId) ids.add(d.assigneeOrcaSessionId)
  return ids
}

// A subagent holds its chat while it runs and for `tailMs` after it finished, its end being its
// transcript's last write. A meta that never says finished (a killed session, an older Claude Code)
// counts as running only while its transcript was written within the activity window.
export function subagentHolds(meta: SubagentMeta, now: number, tailMs: number): boolean {
  if (meta.lastWriteAt === null) return false
  return now - meta.lastWriteAt <= (meta.finished ? tailMs : ACTIVITY_WINDOW_MS)
}

export function holdsSubagents(world: Pick<World, 'sessions' | 'subagents'>, orcaSessionId: string, now: number, tailMs: number): boolean {
  return (world.sessions.get(orcaSessionId)?.claudeSessionIds ?? []).some((cid) =>
    (world.subagents.get(cid) ?? []).some((m) => subagentHolds(m, now, tailMs))
  )
}

// An open Claude chat that `taken` does not hold, with a subagent that holds it, is a run of one
// session: the chat is the root and its subagents nest below it. It needs no worktree or lineage.
export function subagentRuns(
  world: Pick<World, 'sessions' | 'subagents'>,
  taken: ReadonlySet<string>,
  now: number,
  tailMs: number
): AdhocRun[] {
  const out: AdhocRun[] = []
  for (const s of [...world.sessions.values()].sort(byCreated)) {
    if (!s.open || s.claudeSessionIds.length === 0 || taken.has(s.orcaSessionId)) continue
    if (!holdsSubagents(world, s.orcaSessionId, now, tailMs)) continue
    const title = s.title || 'Claude chat'
    out.push({
      id: `adhoc:session:${s.orcaSessionId}`, title, workspaceId: s.workspaceId,
      members: [{ orcaSessionId: s.orcaSessionId, parentOrcaSessionId: null, name: title }]
    })
  }
  return out
}

export function adhocRuns(
  world: Pick<World, 'runs' | 'dispatches' | 'sessions' | 'worktrees'>,
  liveRunIds: ReadonlySet<string>
): AdhocRun[] {
  const inRuns = runSessions(world, liveRunIds)
  const cut = new Set(world.worktrees.filter((w) => w.orchestrationRunId !== null && liveRunIds.has(w.orchestrationRunId)).map((w) => w.id))
  for (const d of world.dispatches) {
    if (!liveRunIds.has(d.runId) || !d.assigneeOrcaSessionId) continue
    // A self-dispatch row's assignee is its creator, a coordinator, whose worktree stays.
    if (d.creatorOrcaSessionId === d.assigneeOrcaSessionId) continue
    const ws = world.sessions.get(d.assigneeOrcaSessionId)?.workspaceId
    if (ws) cut.add(ws)
  }

  const worktrees = new Map(world.worktrees.map((w) => [w.id, w]))
  const membersIn = new Map<string, SessionInfo[]>()
  for (const s of world.sessions.values()) {
    const ws = s.workspaceId
    // A chat with no Claude session id (another provider, or not recorded yet) has no transcript and
    // no Orca state to read, so it would hold its parent Blocked for good.
    if (!s.open || s.claudeSessionIds.length === 0 || ws === null || inRuns.has(s.orcaSessionId) || !worktrees.has(ws) || cut.has(ws)) continue
    membersIn.set(ws, [...(membersIn.get(ws) ?? []), s])
  }
  for (const list of membersIn.values()) list.sort(byCreated)

  // The nearest ancestor holding a member; worktrees without members in between are skipped, and
  // the walk stops at a cut worktree or a parent Orca no longer lists.
  const upOf = new Map<string, string | null>()
  for (const id of membersIn.keys()) {
    let cur = worktrees.get(id)!.parentId
    let up: string | null = null
    for (let i = 0; i < MAX_WALK && cur && cur !== id && worktrees.has(cur) && !cut.has(cur); i++) {
      if (membersIn.has(cur)) {
        up = cur
        break
      }
      cur = worktrees.get(cur)!.parentId
    }
    upOf.set(id, up)
  }
  breakCycles(upOf)

  const below = new Map<string, string[]>()
  for (const [id, up] of upOf) if (up) below.set(up, [...(below.get(up) ?? []), id])

  // The session that started the children, when a child's lineage names one, else the oldest.
  const head = (id: string): SessionInfo => {
    const members = membersIn.get(id)!
    for (const w of world.worktrees) {
      if (w.parentId !== id || !w.createdBy) continue
      const named = members.find((s) => s.orcaSessionId === w.createdBy)
      if (named) return named
    }
    return members[0]
  }
  const nameOf = (s: SessionInfo) => worktrees.get(s.workspaceId!)!.name || s.title || s.orcaSessionId

  const out: AdhocRun[] = []
  for (const [top, up] of upOf) {
    if (up !== null || !below.has(top)) continue
    const root = head(top)
    const members: AdhocMember[] = [{ orcaSessionId: root.orcaSessionId, parentOrcaSessionId: null, name: nameOf(root) }]
    const visit = (id: string, parentSession: string) => {
      for (const child of [...(below.get(id) ?? [])].sort((a, b) => byCreated(membersIn.get(a)![0], membersIn.get(b)![0]))) {
        const childHead = head(child).orcaSessionId
        for (const s of membersIn.get(child)!) {
          members.push({ orcaSessionId: s.orcaSessionId, parentOrcaSessionId: parentSession, name: nameOf(s) })
          if (s.orcaSessionId === childHead) visit(child, s.orcaSessionId)
        }
      }
    }
    visit(top, root.orcaSessionId)
    out.push({ id: `adhoc:${top}`, title: worktrees.get(top)!.name || root.title || 'Ad-hoc run', workspaceId: top, members })
  }
  return out
}

// Orca refuses lineage cycles, but a stale listing could still hold one; a worktree on a cycle
// becomes a top so every member is reached once.
function breakCycles(upOf: Map<string, string | null>): void {
  for (const id of upOf.keys()) {
    let cur = upOf.get(id) ?? null
    for (let i = 0; i <= upOf.size && cur; i++) {
      if (cur === id) {
        upOf.set(id, null)
        break
      }
      cur = upOf.get(cur) ?? null
    }
  }
}
