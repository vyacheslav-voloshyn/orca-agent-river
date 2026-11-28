import type { AgentKind, ApprovalRow, Ask, DispatchStatus, GateRow, OrcaState, StatusKey } from './types.ts'

export type StatusInput = {
  kind: AgentKind
  dispatchStatus: DispatchStatus | null
  superseded: boolean                   // earlier of two dispatches sharing one session (Task 5)
  subagentFinished: boolean | null; subagentErrored: boolean
  orca: OrcaState | null                // mainAgent state for the session
  approval: ApprovalRow | null; gate: GateRow | null; openQuestion: boolean
  gateResolvable: boolean               // the run has a coordinator handle to resolve its gates with
  ask: string | null                    // open AskUserQuestion text from the transcript
  liveChildWorkers: string[]            // worker: its live child workers; session: its live child sessions; coordinator: every live worker in the run
  runDone: boolean                      // coordinator: every task terminal and no active dispatch
  runHasOpenTasks: boolean
  startedAt: number | null; lastOutputAt: number | null
  liveSubagents: { name: string; lastOutputAt: number | null }[] // finished subagents are left out
  step: string | null; now: number; quietMin: number
}

export type StatusResult = { status: StatusKey; step: string; ask: Ask | null; quietMin: number | null }

const MINUTE = 60_000

// Rules from the design's status table, first match wins: Failed, Done, Needs you, Blocked, Quiet,
// Working. A pending gate on the task of a worker whose dispatch ended comes first: Orca refuses
// `gate-create` while the task's worker is active, so such a gate always follows a stop, failure or
// finish, and ranked below Failed and Done it would be shown nowhere.
export function deriveStatus(i: StatusInput): StatusResult {
  const step = i.step ?? ''
  const plain = (status: StatusKey): StatusResult => ({ status, step, ask: null, quietMin: null })

  const ended = i.dispatchStatus === 'failed' || i.dispatchStatus === 'circuit_broken' || i.dispatchStatus === 'completed'
  if (ended && i.gate?.status === 'pending' && !i.superseded) {
    const ask = gateAsk(i.gate, i.gateResolvable)
    return { status: 'needs', step: ask.text, ask, quietMin: null }
  }
  if (i.dispatchStatus === 'failed' || i.dispatchStatus === 'circuit_broken' || i.subagentErrored) return plain('failed')
  if (i.dispatchStatus === 'completed' || i.subagentFinished === true || i.superseded) return plain('done')
  if (i.kind === 'coordinator' && i.runDone) return plain('done')

  const ask = needsYou(i)
  if (ask) return { status: 'needs', step: ask.text, ask, quietMin: null }

  const idle = i.orca?.state === 'done'
  if (i.openQuestion) return blocked("Waiting for its coordinator's answer")
  if (idle && i.kind !== 'subagent' && i.liveChildWorkers.length > 0) {
    const n = i.liveChildWorkers.length
    const noun = i.kind === 'session' ? 'session' : 'worker'
    return blocked(n === 1 ? `Waiting for its ${noun} ${i.liveChildWorkers[0]}` : `Waiting for ${n} ${noun}s`)
  }
  // An ad-hoc session has no dispatch to complete; an idle chat with nothing live below it is done.
  if (idle && i.kind === 'session' && i.liveSubagents.length === 0) return plain('done')

  const writer = newestWriter(i.liveSubagents)
  const own = i.lastOutputAt
  const last = writer && (own === null || writer.lastOutputAt > own) ? writer.lastOutputAt : own ?? i.startedAt
  if (last !== null && i.now - last >= i.quietMin * MINUTE) {
    return { status: 'quiet', step: i.step ? `No output since ${i.step}` : 'No output yet', ask: null, quietMin: Math.floor((i.now - last) / MINUTE) }
  }
  // "Still" means the own transcript alone would be Quiet; a live subagent's output keeps the session Working.
  const ownStill = own === null || i.now - own >= i.quietMin * MINUTE
  if (writer && ownStill) return { status: 'working', step: `Waiting for subagent ${writer.name}`, ask: null, quietMin: null }
  return plain('working')
}

function needsYou(i: StatusInput): Ask | null {
  if (i.orca?.state === 'blocked') {
    const a = i.approval
    const text = a ? (a.detail ? `${a.title}: ${a.detail}` : a.title) : 'Asks for permission'
    return { kind: 'permission', text, approvalId: a?.approvalId ?? null }
  }
  if (i.orca?.state === 'waiting') return { kind: 'question', text: i.ask ?? i.step ?? 'Asks a question' }
  if (i.gate?.status === 'pending') return gateAsk(i.gate, i.gateResolvable)
  if (i.kind === 'coordinator' && i.orca?.state === 'done' && i.liveChildWorkers.length === 0 && i.runHasOpenTasks) {
    return { kind: 'idle', text: i.step ?? 'Waiting for your reply' }
  }
  return null
}

export function gateAsk(gate: GateRow, resolvable: boolean): Ask {
  return { kind: 'gate', gateId: gate.id, text: gate.question, options: gate.options, resolvable }
}

function blocked(step: string): StatusResult {
  return { status: 'blocked', step, ask: null, quietMin: null }
}

function newestWriter(subs: StatusInput['liveSubagents']): { name: string; lastOutputAt: number } | null {
  let best: { name: string; lastOutputAt: number } | null = null
  for (const s of subs) if (s.lastOutputAt !== null && (!best || s.lastOutputAt > best.lastOutputAt)) best = { name: s.name, lastOutputAt: s.lastOutputAt }
  return best
}
