import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildActivity } from './activity.ts'
import type { AgentView, DispatchRow, GateRow } from './types.ts'

const T0 = Date.UTC(2026, 10, 28, 10)
const MIN = 60_000

function agent(id: string, over: Partial<AgentView> = {}): AgentView {
  return {
    id, kind: 'worker', name: id, parentId: 'c:run', depth: 1, model: null, status: 'working', quietMin: null, step: '', ask: null,
    startedAt: null, endedAt: null, queuedMs: null, waitingSince: null, tokens: 0, cacheRead: 0, cacheHitPct: null, costUsd: null,
    rateKPerMin: 0, transcript: true, dispatchId: null, workspaceId: null, orcaSessionId: null, lastOutputAt: null, ...over
  }
}

function dispatch(id: string, over: Partial<DispatchRow> = {}): DispatchRow {
  return {
    id, runId: 'run', taskId: 'task_' + id, assigneeOrcaSessionId: null, creatorOrcaSessionId: null, creatorDispatchId: null,
    followUpOfDispatchId: null, retryOfDispatchId: null, status: 'dispatched', createdAt: T0, dispatchedAt: null, completedAt: null, ...over
  }
}

function gate(id: string, over: Partial<GateRow> = {}): GateRow {
  return { id, runId: 'run', taskId: 'task_x', question: 'Ship it?', options: [], status: 'pending', createdAt: null, resolvedAt: null, ...over }
}

const coordinator = agent('c:run', { kind: 'coordinator', name: 'Coordinator', parentId: null, depth: 0 })

test('dispatches give dispatched, done and failed events named after their node, newest first; a dispatch without a node gives none', () => {
  const feed = buildActivity({
    dispatches: [
      dispatch('ctx_a', { createdAt: T0, dispatchedAt: T0 + MIN, status: 'completed', completedAt: T0 + 5 * MIN }),
      dispatch('ctx_b', { createdAt: T0 + 2 * MIN, status: 'circuit_broken', completedAt: T0 + 3 * MIN }),
      dispatch('ctx_self', { createdAt: T0 + 4 * MIN, status: 'completed', completedAt: T0 + 6 * MIN }),
    ],
    gates: [],
    agents: [coordinator, agent('d:ctx_a', { name: 'api-export' }), agent('d:ctx_b', { name: 'e2e' })],
    agentOfDispatch: new Map([['ctx_a', 'd:ctx_a'], ['ctx_b', 'd:ctx_b']]),
    quietMin: 3,
  })
  assert.deepEqual(feed, [
    { at: T0 + 5 * MIN, kind: 'done', name: 'api-export', agentId: 'd:ctx_a' },
    { at: T0 + 3 * MIN, kind: 'failed', name: 'e2e', agentId: 'd:ctx_b' },
    { at: T0 + 2 * MIN, kind: 'dispatched', name: 'e2e', agentId: 'd:ctx_b' },
    { at: T0 + MIN, kind: 'dispatched', name: 'api-export', agentId: 'd:ctx_a' },
  ])
})

test('a retried worker keeps every attempt, folded into one node', () => {
  const feed = buildActivity({
    dispatches: [
      dispatch('ctx_1', { status: 'failed', createdAt: T0, completedAt: T0 + MIN }),
      dispatch('ctx_2', { status: 'dispatched', createdAt: T0 + 2 * MIN, retryOfDispatchId: 'ctx_1' }),
    ],
    gates: [],
    agents: [coordinator, agent('d:ctx_1', { name: 'e2e' })],
    agentOfDispatch: new Map([['ctx_1', 'd:ctx_1'], ['ctx_2', 'd:ctx_1']]),
    quietMin: 3,
  })
  assert.deepEqual(feed.map((e) => `${e.kind} ${e.name}`), ['dispatched e2e', 'failed e2e', 'dispatched e2e'])
})

test('gates, needs-you and quiet agents add their events; missing times add none', () => {
  const feed = buildActivity({
    dispatches: [dispatch('ctx_ui', { taskId: 'task_ui', createdAt: T0 })],
    gates: [
      gate('g1', { taskId: 'task_ui', createdAt: T0 + MIN, resolvedAt: T0 + 2 * MIN, status: 'resolved', question: 'Use xlsx?' }),
      gate('g2', { taskId: 'task_other', createdAt: T0 + 3 * MIN }),
      gate('g3', { taskId: 'task_other', status: 'resolved' }),
    ],
    agents: [
      coordinator,
      agent('d:ctx_ui', { name: 'ui', status: 'needs', waitingSince: T0 + 4 * MIN }),
      agent('s:quiet', { name: 'search', status: 'quiet', lastOutputAt: T0 + 5 * MIN }),
      agent('s:quiet_no_output', { status: 'quiet' }),
      agent('s:needs_no_time', { status: 'needs' }),
    ],
    agentOfDispatch: new Map([['ctx_ui', 'd:ctx_ui']]),
    quietMin: 3,
  })
  assert.deepEqual(feed, [
    { at: T0 + 8 * MIN, kind: 'quiet', name: 'search', agentId: 's:quiet' },
    { at: T0 + 4 * MIN, kind: 'needs', name: 'ui', agentId: 'd:ctx_ui' },
    { at: T0 + 3 * MIN, kind: 'gateOpened', name: 'Ship it?', agentId: 'c:run' },
    { at: T0 + 2 * MIN, kind: 'gateResolved', name: 'Use xlsx?', agentId: 'd:ctx_ui' },
    { at: T0 + MIN, kind: 'gateOpened', name: 'Use xlsx?', agentId: 'd:ctx_ui' },
    { at: T0, kind: 'dispatched', name: 'ui', agentId: 'd:ctx_ui' },
  ])
})

test('the feed keeps the 10 newest events', () => {
  const dispatches = Array.from({ length: 12 }, (_, i) => dispatch('ctx_' + i, { createdAt: T0 + i * MIN }))
  const agents = [coordinator, ...dispatches.map((d) => agent('d:' + d.id, { name: 'w' + d.id.slice(4) }))]
  const agentOfDispatch = new Map(dispatches.map((d) => [d.id, 'd:' + d.id]))
  const feed = buildActivity({ dispatches, gates: [], agents, agentOfDispatch, quietMin: 3 })
  assert.equal(feed.length, 10)
  assert.equal(feed[0].name, 'w11')
  assert.equal(feed[9].name, 'w2')
})
