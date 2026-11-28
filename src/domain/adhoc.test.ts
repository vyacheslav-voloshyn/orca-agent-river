import { test } from 'node:test'
import assert from 'node:assert/strict'
import { adhocRuns } from './adhoc.ts'
import type { DispatchRow, RunRow, SessionInfo, World, WorktreeRow } from './types.ts'

const T0 = Date.UTC(2026, 10, 28, 10)

function wt(name: string, parent: string | null, over: Partial<WorktreeRow> = {}): WorktreeRow {
  return { id: 'r::/w/' + name, name, parentId: parent ? 'r::/w/' + parent : null, orchestrationRunId: null, createdBy: null, ...over }
}

function chat(id: string, worktree: string | null, minute: number, over: Partial<SessionInfo> = {}): [string, SessionInfo] {
  const workspaceId = worktree ? 'r::/w/' + worktree : null
  return [id, { orcaSessionId: id, claudeSessionIds: ['c-' + id], workspaceId, path: null, open: true, title: 'Chat ' + id, createdAt: T0 + minute * 60_000, ...over }]
}

function run(id: string, coordinator: string): RunRow {
  return { id, objective: id, coordinatorOrcaSessionId: coordinator, coordinatorHandle: null, createdAt: T0, updatedAt: T0 }
}

function dispatch(id: string, runId: string, assignee: string): DispatchRow {
  return {
    id, runId, taskId: 't-' + id, assigneeOrcaSessionId: assignee, creatorOrcaSessionId: null, creatorDispatchId: null,
    followUpOfDispatchId: null, retryOfDispatchId: null, status: 'dispatched', createdAt: T0, dispatchedAt: T0, completedAt: null
  }
}

type W = Pick<World, 'runs' | 'dispatches' | 'sessions' | 'worktrees'>
function world(worktrees: WorktreeRow[], sessions: [string, SessionInfo][], over: Partial<W> = {}): W {
  return { runs: [], dispatches: [], worktrees, sessions: new Map(sessions), ...over }
}

const allLive = (w: W) => new Set(w.runs.map((r) => r.id))
const shape = (w: W, live = allLive(w)) => adhocRuns(w, live).map((r) => ({ id: r.id, title: r.title, members: r.members.map((m) => [m.orcaSessionId, m.parentOrcaSessionId]) }))

// The author's chain on 2026-11-28: brainstorm-v1 -> agent-river-v1 (run coordinator e449 and an
// unrelated chat e161) -> ar11-* (the run's workers).
test("a run coordinator's worktree keeps its unrelated chat; the run's workers are cut", () => {
  const w = world(
    [
      wt('brainstorm-v1', null), wt('agent-river-v1', 'brainstorm-v1'),
      wt('ar11-theme', 'agent-river-v1', { orchestrationRunId: 'run_ce', createdBy: 'e449' }),
      wt('ar11-adhoc', 'agent-river-v1', { orchestrationRunId: 'run_ce', createdBy: 'e449' })
    ],
    [chat('30dc', 'brainstorm-v1', 0), chat('e449', 'agent-river-v1', 10), chat('e161', 'agent-river-v1', 5), chat('f05b', 'ar11-theme', 20), chat('8e8e', 'ar11-adhoc', 21)],
    { runs: [run('run_ce', 'e449')], dispatches: [dispatch('d1', 'run_ce', 'f05b'), dispatch('d2', 'run_ce', '8e8e')] }
  )
  assert.deepEqual(shape(w), [{ id: 'adhoc:r::/w/brainstorm-v1', title: 'brainstorm-v1', members: [['30dc', null], ['e161', '30dc']] }])
})

test('a worktree holding a run assignee is cut even without orchestration lineage, and its children start their own tree', () => {
  const w = world(
    [wt('top', null), wt('worker', 'top'), wt('child', 'worker'), wt('grandchild', 'child')],
    [chat('a', 'top', 0), chat('b', 'worker', 1), chat('c', 'child', 2), chat('d', 'grandchild', 3)],
    { runs: [run('r1', 'x')], dispatches: [dispatch('d1', 'r1', 'b')] }
  )
  assert.deepEqual(shape(w), [{ id: 'adhoc:r::/w/child', title: 'child', members: [['c', null], ['d', 'c']] }])
})

test('a worktree without members in between is skipped; nesting follows lineage', () => {
  const w = world(
    [wt('a', null), wt('empty', 'a'), wt('b', 'empty'), wt('c', 'b'), wt('d', 'a')],
    [chat('sa', 'a', 0), chat('sb', 'b', 2), chat('sc', 'c', 3), chat('sd', 'd', 1)]
  )
  assert.deepEqual(shape(w), [{ id: 'adhoc:r::/w/a', title: 'a', members: [['sa', null], ['sd', 'sa'], ['sb', 'sa'], ['sc', 'sb']] }])
})

test('root: the session a child names as its creator, else the oldest; other chats in the top worktree are left out', () => {
  const sessions = [chat('old', 'top', 0), chat('new', 'top', 5), chat('kid', 'child', 6)]
  const named = world([wt('top', null), wt('child', 'top', { createdBy: 'new' })], sessions)
  assert.deepEqual(shape(named)[0].members, [['new', null], ['kid', 'new']])
  const unnamed = world([wt('top', null), wt('child', 'top')], sessions)
  assert.deepEqual(shape(unnamed)[0].members, [['old', null], ['kid', 'old']])
})

test('every chat in a branch worktree is a branch; children nest under its head', () => {
  const w = world(
    [wt('top', null), wt('mid', 'top'), wt('leaf', 'mid', { createdBy: 'm2' })],
    [chat('t', 'top', 0), chat('m1', 'mid', 1), chat('m2', 'mid', 2), chat('l', 'leaf', 3)]
  )
  assert.deepEqual(shape(w)[0].members, [['t', null], ['m1', 't'], ['m2', 't'], ['l', 'm2']])
})

test('no ad-hoc run without a member below the top', () => {
  const closed = world([wt('top', null), wt('child', 'top')], [chat('t', 'top', 0), chat('k', 'child', 1, { open: false })])
  assert.deepEqual(adhocRuns(closed, allLive(closed)), [])
  const folder = world([wt('top', null)], [chat('t', 'top', 0), chat('f', null, 1, { workspaceId: 'folder:af43' })])
  assert.deepEqual(adhocRuns(folder, allLive(folder)), [])
  const unlisted = world([wt('top', null)], [chat('t', 'top', 0), chat('g', 'gone', 1)])
  assert.deepEqual(adhocRuns(unlisted, allLive(unlisted)), [])
})

test('a run coordinator is never a member, even outside a cut worktree', () => {
  const w = world([wt('top', null), wt('child', 'top')], [chat('t', 'top', 0), chat('k', 'child', 1)], { runs: [run('r1', 'k')] })
  assert.deepEqual(adhocRuns(w, allLive(w)), [])
})

test('title falls back to the root chat when the worktree has no name', () => {
  const w = world([wt('top', null, { name: '' }), wt('child', 'top')], [chat('t', 'top', 0), chat('k', 'child', 1)])
  const [r] = adhocRuns(w, allLive(w))
  assert.equal(r.title, 'Chat t')
  assert.equal(r.members[0].name, 'Chat t')
  assert.equal(r.members[1].name, 'child')
})

test('a lineage cycle does not loop or repeat a member', () => {
  const w = world([wt('a', 'b'), wt('b', 'a'), wt('c', 'a')], [chat('sa', 'a', 0), chat('sb', 'b', 1), chat('sc', 'c', 2)])
  const ids = adhocRuns(w, allLive(w)).flatMap((r) => r.members.map((m) => m.orcaSessionId)).sort()
  assert.deepEqual(ids, ['sa', 'sb', 'sc'])
})

test("a self-dispatch row on the coordinator does not cut the coordinator's worktree", () => {
  const self = { ...dispatch('d1', 'r1', 'coord'), creatorOrcaSessionId: 'coord' }
  const w = world(
    [wt('top', null), wt('child', 'top')],
    [chat('coord', 'top', 0), chat('t', 'top', 1), chat('k', 'child', 2)],
    { runs: [run('r1', 'coord')], dispatches: [self] }
  )
  assert.deepEqual(shape(w)[0].members, [['t', null], ['k', 't']])
})

test('a run that is not live frees its sessions and worktrees: its coordinator roots an ad-hoc run', () => {
  const w = world(
    [wt('top', null), wt('worker', 'top', { orchestrationRunId: 'old' }), wt('child', 'top')],
    [chat('coord', 'top', 0), chat('wk', 'worker', 1), chat('k', 'child', 2)],
    { runs: [run('old', 'coord')], dispatches: [dispatch('d1', 'old', 'wk')] }
  )
  assert.deepEqual(shape(w, new Set()), [{ id: 'adhoc:r::/w/top', title: 'top', members: [['coord', null], ['wk', 'coord'], ['k', 'coord']] }])
  assert.deepEqual(shape(w), [])
})

test('a chat without a Claude session id is no member, and not the root its lineage names', () => {
  const w = world(
    [wt('top', null), wt('child', 'top', { createdBy: 'x' }), wt('other', 'top')],
    [chat('x', 'top', 0, { claudeSessionIds: [] }), chat('a', 'top', 1), chat('b', 'child', 2), chat('c', 'other', 3, { claudeSessionIds: [] })]
  )
  assert.deepEqual(shape(w), [{ id: 'adhoc:r::/w/top', title: 'top', members: [['a', null], ['b', 'a']] }])
})
