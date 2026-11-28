import type { AgentKind, DispatchRow, RunRow, SubagentMeta } from './types.ts'

export type TreeNode = {
  id: string; kind: AgentKind; parentId: string | null; depth: number
  dispatches: DispatchRow[]           // root first, follow-ups and retries after, oldest to newest; [] for coordinator and subagents
  // A superseded node gives its session to the later node and carries null, so the session's
  // transcripts and subagents are joined once.
  orcaSessionId: string | null
  // Chats of earlier attempts that a retry replaced. They add to the node's usage only: the latest
  // attempt's chat alone gives its step, model, state and subagents.
  earlierSessionIds: string[]
  subagent: { meta: SubagentMeta; claudeSessionId: string } | null
  superseded: boolean
}

type SubagentEntry = { meta: SubagentMeta; claudeSessionId: string; spawned: string[] }

const MAX_WALK = 64

const byStart = (a: DispatchRow, b: DispatchRow) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

// Returns the run's nodes in depth-first pre-order, siblings by start time.
export function buildTree(
  run: RunRow,
  dispatches: DispatchRow[],
  subagentsOf: (orcaSessionId: string) => SubagentEntry[]
): TreeNode[] {
  const rows = [...dispatches].sort(byStart)
  const byId = new Map(rows.map((r) => [r.id, r]))
  const rootOf = (id: string): string => {
    let cur = id
    for (let i = 0; i < MAX_WALK; i++) {
      const r = byId.get(cur)
      // Orca lets a retry name only its task's latest settled attempt, so the chain stays linear.
      const prev = [r?.followUpOfDispatchId, r?.retryOfDispatchId].find((p) => p && byId.has(p))
      if (!prev) return cur
      cur = prev
    }
    return cur
  }
  // Orca's schema: a creator equal to the assignee is a self-dispatch, which adds no nesting depth.
  const isSelf = (r: DispatchRow) => r.creatorOrcaSessionId !== null && r.creatorOrcaSessionId === r.assigneeOrcaSessionId
  const ignored = (r: DispatchRow) => isSelf(r) || isSelf(byId.get(rootOf(r.id))!)

  const coordinator: TreeNode = {
    id: `c:${run.id}`, kind: 'coordinator', parentId: null, depth: 0, dispatches: [],
    orcaSessionId: run.coordinatorOrcaSessionId, earlierSessionIds: [], subagent: null, superseded: false
  }
  const nodes = new Map<string, TreeNode>([[coordinator.id, coordinator]])
  const workers: TreeNode[] = [] // in start order
  for (const r of rows) {
    if (ignored(r)) continue
    const id = `d:${rootOf(r.id)}`
    let node = nodes.get(id)
    if (!node) {
      node = { id, kind: 'worker', parentId: null, depth: 0, dispatches: [], orcaSessionId: null, earlierSessionIds: [], subagent: null, superseded: false }
      nodes.set(id, node)
      workers.push(node)
    }
    node.dispatches.push(r)
    const s = r.assigneeOrcaSessionId
    if (s && node.orcaSessionId && s !== node.orcaSessionId && !node.earlierSessionIds.includes(node.orcaSessionId)) {
      node.earlierSessionIds.push(node.orcaSessionId)
    }
    node.orcaSessionId = s ?? node.orcaSessionId
  }

  // Two unrelated dispatches on one session: the later one is the node, the earlier ones are shown done.
  const holder = new Map<string, TreeNode>()
  if (coordinator.orcaSessionId) holder.set(coordinator.orcaSessionId, coordinator)
  for (const node of workers) {
    const s = node.orcaSessionId
    if (!s) continue
    const earlier = holder.get(s)
    if (earlier && earlier.kind === 'worker') {
      earlier.superseded = true
      earlier.orcaSessionId = null
    }
    if (earlier?.kind !== 'coordinator') holder.set(s, node)
  }
  // A chat some node holds is counted there, so no node also counts it as an earlier attempt: a
  // retry can come back to an earlier chat, and a later dispatch can take one over.
  for (const node of workers) node.earlierSessionIds = node.earlierSessionIds.filter((s) => !holder.has(s))

  const nodeOf = (dispatchId: string): TreeNode | undefined => {
    const r = byId.get(dispatchId)
    if (!r) return undefined
    if (ignored(r)) return r.assigneeOrcaSessionId ? holder.get(r.assigneeOrcaSessionId) : undefined
    return nodes.get(`d:${rootOf(r.id)}`)
  }

  const parent = new Map<string, string>()
  for (const node of workers) {
    const creator = node.dispatches[0].creatorDispatchId
    const p = creator ? nodeOf(creator) : undefined
    parent.set(node.id, p && p !== node ? p.id : coordinator.id)
  }

  return attach(coordinator, workers, parent, subagentsOf)
}

// An ad-hoc run's sessions, `o:<orcaSessionId>`, in depth-first pre-order: the first member is the
// root, every other member names its parent session, and siblings keep the members' order.
export function buildSessionTree(
  members: { orcaSessionId: string; parentOrcaSessionId: string | null }[],
  subagentsOf: (orcaSessionId: string) => SubagentEntry[]
): TreeNode[] {
  const node = (orcaSessionId: string): TreeNode => ({
    id: `o:${orcaSessionId}`, kind: 'session', parentId: null, depth: 0, dispatches: [],
    orcaSessionId, earlierSessionIds: [], subagent: null, superseded: false
  })
  const root = node(members[0].orcaSessionId)
  const sessions = members.slice(1).map((m) => node(m.orcaSessionId))
  const parent = new Map(members.slice(1).map((m) => [`o:${m.orcaSessionId}`, m.parentOrcaSessionId ? `o:${m.parentOrcaSessionId}` : root.id]))
  return attach(root, sessions, parent, subagentsOf)
}

// Hangs each owner's subagents under the node that spawned them, then walks from the root.
// `parent` holds the owners' parents and receives the subagents'.
function attach(
  root: TreeNode,
  owners: TreeNode[],
  parent: Map<string, string>,
  subagentsOf: (orcaSessionId: string) => SubagentEntry[]
): TreeNode[] {
  const subagentNodes: TreeNode[] = []
  const seen = new Set<string>()
  for (const owner of [root, ...owners]) {
    if (!owner.orcaSessionId) continue
    const entries = subagentsOf(owner.orcaSessionId)
      .map((e, i) => ({ e, i }))
      .filter(({ e }) => !seen.has(e.meta.agentId))
      .sort((a, b) => a.e.meta.spawnDepth - b.e.meta.spawnDepth || a.i - b.i)
    const spawner = new Map<string, string>()
    for (const { e } of entries) for (const t of e.spawned) spawner.set(t, `s:${e.meta.agentId}`)
    for (const { e } of entries) {
      seen.add(e.meta.agentId)
      const id = `s:${e.meta.agentId}`
      subagentNodes.push({
        id, kind: 'subagent', parentId: null, depth: 0, dispatches: [], orcaSessionId: null, earlierSessionIds: [],
        subagent: { meta: e.meta, claudeSessionId: e.claudeSessionId }, superseded: false
      })
      const p = spawner.get(e.meta.toolUseId)
      parent.set(id, p && p !== id ? p : owner.id)
    }
  }

  // Sibling order is insertion order: owners as given, then subagents by spawn depth and file order.
  const ordered = [...owners, ...subagentNodes]
  const known = new Set([root.id, ...ordered.map((n) => n.id)])
  for (const node of ordered) if (!known.has(parent.get(node.id)!)) parent.set(node.id, root.id)
  breakCycles(ordered, parent, root.id)
  const children = new Map<string, TreeNode[]>()
  for (const node of ordered) {
    const p = parent.get(node.id)!
    node.parentId = p
    children.set(p, [...(children.get(p) ?? []), node])
  }

  const out: TreeNode[] = []
  const walk = (node: TreeNode, depth: number) => {
    node.depth = depth
    out.push(node)
    for (const c of children.get(node.id) ?? []) walk(c, depth + 1)
  }
  walk(root, 0)
  return out
}

// A node on a parent cycle is cut loose at its earliest member and hung under the root,
// so the pre-order walk from the root reaches every node.
function breakCycles(nodes: TreeNode[], parent: Map<string, string>, rootId: string): void {
  for (const node of nodes) {
    let cur = parent.get(node.id)
    for (let i = 0; i <= nodes.length && cur && cur !== rootId; i++) {
      if (cur === node.id) {
        parent.set(node.id, rootId)
        break
      }
      cur = parent.get(cur)
    }
  }
}
