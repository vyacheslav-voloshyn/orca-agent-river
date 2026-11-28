import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildTree } from './tree.ts'
import type { TreeNode } from './tree.ts'
import type { DispatchRow, RunRow, SubagentMeta } from './types.ts'

const T0 = Date.UTC(2026, 10, 27, 10)
const run: RunRow = { id: 'r1', objective: 'CSV export', coordinatorOrcaSessionId: 'sC', coordinatorHandle: null, createdAt: T0, updatedAt: T0 }

function d(id: string, minute: number, over: Partial<DispatchRow> = {}): DispatchRow {
  return {
    id, runId: 'r1', taskId: 't-' + id,
    assigneeOrcaSessionId: 's-' + id, creatorOrcaSessionId: 'sC',
    creatorDispatchId: null, followUpOfDispatchId: null, retryOfDispatchId: null,
    status: 'dispatched', createdAt: T0 + minute * 60_000, dispatchedAt: T0 + minute * 60_000, completedAt: null,
    ...over
  }
}

type Sub = { meta: SubagentMeta; claudeSessionId: string; spawned: string[] }
function sub(agentId: string, toolUseId: string, spawnDepth: number, spawned: string[] = []): Sub {
  return { meta: { agentId, agentType: 'general-purpose', description: agentId, toolUseId, spawnDepth, finished: false }, claudeSessionId: 'claude-x', spawned }
}
const noSubs = () => []

const shape = (nodes: TreeNode[]) => nodes.map((n) => [n.id, n.parentId, n.depth])

test('workers without a creator hang under the coordinator at depth 1', () => {
  const nodes = buildTree(run, [d('A', 1), d('B', 2)], noSubs)
  assert.deepEqual(shape(nodes), [['c:r1', null, 0], ['d:A', 'c:r1', 1], ['d:B', 'c:r1', 1]])
  assert.equal(nodes[0].kind, 'coordinator')
  assert.equal(nodes[0].orcaSessionId, 'sC')
  assert.deepEqual(nodes[0].dispatches, [])
  assert.equal(nodes[1].kind, 'worker')
  assert.equal(nodes[1].orcaSessionId, 's-A')
})

test('creator_dispatch_id nests a worker under its creator at depth 2', () => {
  const nodes = buildTree(run, [d('A', 1), d('B', 2, { creatorDispatchId: 'A', creatorOrcaSessionId: 's-A' })], noSubs)
  assert.deepEqual(shape(nodes), [['c:r1', null, 0], ['d:A', 'c:r1', 1], ['d:B', 'd:A', 2]])
})

test('a creator outside the run, or a creator cycle, falls back to the coordinator', () => {
  const nodes = buildTree(run, [
    d('A', 1, { creatorDispatchId: 'elsewhere' }),
    d('B', 2, { creatorDispatchId: 'C' }),
    d('C', 3, { creatorDispatchId: 'B' })
  ], noSubs)
  assert.deepEqual(shape(nodes), [['c:r1', null, 0], ['d:A', 'c:r1', 1], ['d:B', 'c:r1', 1], ['d:C', 'd:B', 2]])
})

test('follow-ups A <- B <- C fold into one node d:A holding three dispatches', () => {
  const nodes = buildTree(run, [
    d('C', 3, { followUpOfDispatchId: 'B', assigneeOrcaSessionId: 's-A' }),
    d('A', 1),
    d('B', 2, { followUpOfDispatchId: 'A', assigneeOrcaSessionId: 's-A' })
  ], noSubs)
  assert.deepEqual(shape(nodes), [['c:r1', null, 0], ['d:A', 'c:r1', 1]])
  assert.deepEqual(nodes[1].dispatches.map((x) => x.id), ['A', 'B', 'C'])
  assert.equal(nodes[1].superseded, false)
})

test('a creator that is itself a follow-up resolves to the root node', () => {
  const nodes = buildTree(run, [
    d('A', 1),
    d('B', 2, { followUpOfDispatchId: 'A', assigneeOrcaSessionId: 's-A' }),
    d('W', 3, { creatorDispatchId: 'B', creatorOrcaSessionId: 's-A' })
  ], noSubs)
  assert.deepEqual(shape(nodes), [['c:r1', null, 0], ['d:A', 'c:r1', 1], ['d:W', 'd:A', 2]])
})

test('a row whose creator is its own assignee is not a nesting parent', () => {
  const nodes = buildTree(run, [
    d('A', 1),
    d('S', 2, { creatorDispatchId: 'A', creatorOrcaSessionId: 's-A', assigneeOrcaSessionId: 's-A' }),
    d('W', 3, { creatorDispatchId: 'S', creatorOrcaSessionId: 's-A' }),
    d('X', 4, { creatorOrcaSessionId: 's-none', assigneeOrcaSessionId: 's-none' })
  ], noSubs)
  assert.deepEqual(shape(nodes), [['c:r1', null, 0], ['d:A', 'c:r1', 1], ['d:W', 'd:A', 2]])
  assert.deepEqual(nodes[1].dispatches.map((x) => x.id), ['A'])
  assert.equal(nodes[1].superseded, false)
})

test('two unrelated dispatches on one session: the later is the node, the earlier is superseded', () => {
  const subsOf = (s: string) => (s === 's-shared' ? [sub('reviewer', 'tu1', 1)] : [])
  const nodes = buildTree(run, [
    d('A', 1, { assigneeOrcaSessionId: 's-shared', status: 'dispatched' }),
    d('B', 5, { assigneeOrcaSessionId: 's-shared' })
  ], subsOf)
  assert.deepEqual(shape(nodes), [['c:r1', null, 0], ['d:A', 'c:r1', 1], ['d:B', 'c:r1', 1], ['s:reviewer', 'd:B', 2]])
  const [, a, b] = nodes
  assert.equal(a.superseded, true)
  assert.equal(a.orcaSessionId, null)
  assert.equal(b.superseded, false)
  assert.equal(b.orcaSessionId, 's-shared')
})

test('same-second dispatches on one session: the higher id is the later one', () => {
  const nodes = buildTree(run, [
    d('B', 1, { assigneeOrcaSessionId: 's-shared' }),
    d('A', 1, { assigneeOrcaSessionId: 's-shared' })
  ], noSubs)
  assert.deepEqual(nodes.map((n) => [n.id, n.superseded]), [['c:r1', false], ['d:A', true], ['d:B', false]])
})

test('subagents hang under their session node; one spawned by another subagent nests under it', () => {
  const subsOf = (s: string) => {
    if (s === 's-A') return [sub('inner', 'tu2', 2), sub('outer', 'tu1', 1, ['tu2'])]
    if (s === 'sC') return [sub('scout', 'tu9', 1)]
    return []
  }
  const nodes = buildTree(run, [d('A', 1)], subsOf)
  assert.deepEqual(shape(nodes), [
    ['c:r1', null, 0], ['d:A', 'c:r1', 1], ['s:outer', 'd:A', 2], ['s:inner', 's:outer', 3], ['s:scout', 'c:r1', 1]
  ])
  const inner = nodes.find((n) => n.id === 's:inner')!
  assert.equal(inner.kind, 'subagent')
  assert.equal(inner.subagent?.meta.toolUseId, 'tu2')
  assert.equal(inner.subagent?.claudeSessionId, 'claude-x')
  assert.equal(inner.orcaSessionId, null)
  assert.deepEqual(inner.dispatches, [])
})

test('order is depth-first, siblings by start time', () => {
  const nodes = buildTree(run, [
    d('late', 9),
    d('child2', 6, { creatorDispatchId: 'early', creatorOrcaSessionId: 's-early' }),
    d('early', 1),
    d('child1', 4, { creatorDispatchId: 'early', creatorOrcaSessionId: 's-early' })
  ], noSubs)
  assert.deepEqual(nodes.map((n) => n.id), ['c:r1', 'd:early', 'd:child1', 'd:child2', 'd:late'])
})

test('a run without a coordinator session still has its coordinator node', () => {
  const nodes = buildTree({ ...run, coordinatorOrcaSessionId: null }, [d('A', 1, { creatorOrcaSessionId: null })], noSubs)
  assert.deepEqual(shape(nodes), [['c:r1', null, 0], ['d:A', 'c:r1', 1]])
  assert.equal(nodes[0].orcaSessionId, null)
})

test('a retry back on an earlier chat does not list that chat as earlier', () => {
  const nodes = buildTree(run, [
    d('A', 1, { assigneeOrcaSessionId: 's1', status: 'failed' }),
    d('B', 2, { assigneeOrcaSessionId: 's2', status: 'failed', retryOfDispatchId: 'A' }),
    d('C', 3, { assigneeOrcaSessionId: 's1', retryOfDispatchId: 'B' })
  ], noSubs)
  const a = nodes.find((n) => n.id === 'd:A')!
  assert.equal(a.orcaSessionId, 's1')
  assert.deepEqual(a.earlierSessionIds, ['s2'])
})

test('an earlier chat that a later dispatch took over is counted only there', () => {
  const nodes = buildTree(run, [
    d('A', 1, { assigneeOrcaSessionId: 's1', status: 'failed' }),
    d('B', 2, { assigneeOrcaSessionId: 's2', retryOfDispatchId: 'A' }),
    d('X', 3, { assigneeOrcaSessionId: 's1' })
  ], noSubs)
  const a = nodes.find((n) => n.id === 'd:A')!
  const x = nodes.find((n) => n.id === 'd:X')!
  assert.deepEqual([a.orcaSessionId, a.earlierSessionIds], ['s2', []])
  assert.equal(x.orcaSessionId, 's1')
})
