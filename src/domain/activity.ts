import type { ActivityEvent, AgentView, DispatchRow, GateRow } from './types.ts'

const LIMIT = 10
const MINUTE = 60_000

export type ActivityInput = {
  dispatches: DispatchRow[]              // the run's
  gates: GateRow[]                       // the run's, any status
  agents: AgentView[]
  agentOfDispatch: Map<string, string>   // dispatch id -> id of the node that folds it
  quietMin: number                       // the setting, so "went quiet" is when the agent crossed it
}

// The run's last events, newest first, from rows the snapshot already has.
export function buildActivity(i: ActivityInput): ActivityEvent[] {
  const byId = new Map(i.agents.map((a) => [a.id, a]))
  const coordinator = i.agents.find((a) => a.depth === 0)?.id ?? null
  const out: ActivityEvent[] = []
  const push = (at: number | null, kind: ActivityEvent['kind'], name: string, agentId: string | null) => {
    if (at !== null) out.push({ at, kind, name, agentId })
  }

  for (const d of i.dispatches) {
    // A dispatch no node folds (a self-dispatch) has no row to name or select, only its raw id.
    const agentId = i.agentOfDispatch.get(d.id)
    if (!agentId) continue
    const name = byId.get(agentId)?.name || d.id
    push(d.dispatchedAt ?? d.createdAt, 'dispatched', name, agentId)
    if (d.status === 'completed') push(d.completedAt, 'done', name, agentId)
    if (d.status === 'failed' || d.status === 'circuit_broken') push(d.completedAt, 'failed', name, agentId)
  }

  // A gate belongs to the worker holding its task, else to the coordinator.
  const holder = new Map<string, string>()
  for (const d of i.dispatches) {
    const agentId = i.agentOfDispatch.get(d.id)
    if (agentId) holder.set(d.taskId, agentId)
  }
  for (const g of i.gates) {
    const agentId = holder.get(g.taskId) ?? coordinator
    push(g.createdAt, 'gateOpened', g.question, agentId)
    if (g.status === 'resolved') push(g.resolvedAt, 'gateResolved', g.question, agentId)
  }

  for (const a of i.agents) {
    if (a.status === 'needs') push(a.waitingSince, 'needs', a.name, a.id)
    if (a.status === 'quiet' && a.lastOutputAt !== null) push(a.lastOutputAt + i.quietMin * MINUTE, 'quiet', a.name, a.id)
  }

  return out.sort((a, b) => b.at - a.at).slice(0, LIMIT)
}
